import { RelayPool, type Relay } from 'applesauce-relay';
import { EMPTY, catchError, lastValueFrom, toArray } from 'rxjs';
import { matchFilters, type EventTemplate, type Filter, type NostrEvent } from 'nostr-tools';
import { getInboxes, getOutboxes, getReplaceableIdentifier, isReplaceable, normalizeRelayUrl } from 'applesauce-core/helpers';
import { eventStore } from './store';
import { currentSigner, sign } from './signer.svelte';
import { unsealAll } from './sealed';
import { readCache } from './cache';

export const pool = new RelayPool();

/** One silent relay must not stall a query or publish for applesauce's default 30 s (AUTH pauses the clock). */
const RELAY_TIMEOUT_MS = 10_000;

let relays: string[] = [];
export const defaultRelays = (): string[] => relays;
/** Replaces the default relays; for addRelay pass the old list plus the new url. */
export const setDefaultRelays = (urls: string[]): void => {
	relays = [...new Set(urls)];
};

const normalize = (url: string): string | null => {
	try {
		return normalizeRelayUrl(url);
	} catch {
		return null;
	}
};
const isDefaultRelay = (url: string): boolean => {
	const n = normalize(url);
	return !!n && relays.some((r) => normalize(r) === n);
};

const SAFE_HINT = /^(wss:\/\/|ws:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/i;
/** Default relays plus up to 5 safe hint relays (wss://, or ws://localhost for the dev/e2e relay) from untrusted input such as a naddr. */
export function hintRelays(hints: string[] = []): string[] {
	const extra = new Set<string>();
	for (const hint of hints) {
		const n = SAFE_HINT.test(hint) ? normalize(hint) : null;
		if (n && !isDefaultRelay(n)) extra.add(n);
	}
	return [...relays, ...[...extra].slice(0, 5)];
}

type RelayList = { read: string[]; write: string[] };
const NO_RELAYS: RelayList = { read: [], write: [] };
// NIP-65: lists should hold 2-4 relays per direction; more would fan out every request
const PER_USER = 3;
// shortcut: filters with more pubkeys (e.g. big author lists) only route the first 10, raise if feeds grow
const MAX_LOOKUP = 10;
const HEX = /^[0-9a-f]{64}$/;
// shortcut: cached for the session, a relay list changed meanwhile is seen after a reload
const relayLists = new Map<string, Promise<RelayList>>();
// `<relay list id> <relay>` pairs the own kind 10002 was already sent to this session
const spreadTo = new Set<string>();
export const resetRelayLists = (): void => {
	relayLists.clear();
	spreadTo.clear();
};

// shortcut: at most 10 outbox relays per call on top of the defaults, raise if routing misses relays in practice
const MAX_EXTRA = 10;
// relay lists are written by anyone: no ws://, localhost, IP literal, LAN-only or wildcard-DNS names.
// A public name can still resolve to a private address; the browser's Private Network Access check is the backstop.
const LOCAL_HOST = /^(localhost|\[.*\]|[\d.]+|.*\.(local|internal|lan|home|localhost)|(.*\.)?(nip\.io|sslip\.io|localtest\.me))$/i;
const isPublicRelay = (url: string): boolean => {
	try {
		const u = new URL(url);
		return u.protocol === 'wss:' && !LOCAL_HOST.test(u.hostname.replace(/\.+$/, ''));
	} catch {
		return false;
	}
};
const safeRelays = (urls: string[]): string[] =>
	[...new Set(urls.filter(isPublicRelay).map(normalize).filter((u): u is string => !!u))].slice(0, PER_USER);

/** One batched kind 10002 lookup on the default relays for every pubkey not cached yet. */
function lookupRelayLists(pubkeys: string[]): void {
	const fresh = pubkeys.filter((pk) => !relayLists.has(pk));
	if (!fresh.length) return;
	// a failed lookup (offline, no relay configured yet) is not cached: the next call asks again
	const found = query({ kinds: [10002], authors: fresh }, { relays, timeoutMs: 3_000, outbox: false, requireRelay: true }).catch(() => {
		fresh.forEach((pk) => relayLists.delete(pk));
		return [];
	});
	for (const pk of fresh) {
		relayLists.set(
			pk,
			found.then((events) => {
				const list = events.find((e) => e.pubkey === pk);
				return list ? { read: safeRelays(getInboxes(list)), write: safeRelays(getOutboxes(list)) } : NO_RELAYS;
			})
		);
	}
}

/** A user's NIP-65 relays (kind 10002), safe URLs only, at most 3 per direction; empty when none is found. */
export function relayList(pubkey: string): Promise<RelayList> {
	lookupRelayLists([pubkey]);
	return relayLists.get(pubkey)!;
}

const addressPubkey = (address: string): string => address.split(':')[1] ?? '';

/**
 * NIP-65 routing: `base` plus the write relays of the authors and the read relays of the tagged users.
 * Tagged means a `p`/`P` tag or the pubkey of an `a`/`A` address, so a maintainer's card lands where the board owner reads.
 */
export async function outboxRelays(target: Filter | Filter[] | NostrEvent, base: string[] = relays): Promise<string[]> {
	if (!base.length) return base;
	const authors = new Set<string>();
	const tagged = new Set<string>();
	if ('pubkey' in target && 'tags' in target) {
		if (target.kind !== 1059) authors.add(target.pubkey); // a gift wrap's signer is a one-time key
		for (const [name, value] of target.tags) {
			if (name === 'p' || name === 'P') tagged.add(value);
			if (name === 'a' || name === 'A') tagged.add(addressPubkey(value));
		}
	} else {
		for (const f of Array.isArray(target) ? target : [target]) {
			f.authors?.forEach((a) => authors.add(a));
			[...(f['#p'] ?? []), ...(f['#P'] ?? [])].forEach((p) => tagged.add(p));
			[...(f['#a'] ?? []), ...(f['#A'] ?? [])].forEach((a) => tagged.add(addressPubkey(a)));
		}
	}
	const picked = [...new Set([...authors, ...tagged])].filter((pk) => HEX.test(pk)).slice(0, MAX_LOOKUP);
	if (!picked.length) return base;
	lookupRelayLists(picked);
	const lists = await Promise.all(picked.map((pk) => relayLists.get(pk)!));
	const out = [...base];
	const seen = new Set(base.map(normalize));
	picked.forEach((pk, i) => {
		const urls = [...(authors.has(pk) ? lists[i].write : []), ...(tagged.has(pk) ? lists[i].read : [])];
		for (const url of urls.filter((u) => !seen.has(u))) {
			seen.add(url);
			out.push(url);
		}
	});
	return out.slice(0, base.length + MAX_EXTRA);
}

/** NIP-65: lets others find the author's relays where the author's events are, sent once per relay and session. */
function spreadRelayList(pubkey: string, urls: string[]): void {
	const list = eventStore.getReplaceable(10002, pubkey);
	const todo = list ? urls.filter((url) => !spreadTo.has(`${list.id} ${url}`)) : [];
	if (!list || !todo.length) return;
	todo.forEach((url) => spreadTo.add(`${list.id} ${url}`));
	pool.publish(todo, list, { ...authOpts(), timeout: RELAY_TIMEOUT_MS }).catch(() => {});
}

/**
 * Pass to every pool call so NIP-42 AUTH uses the signer current at that moment.
 * Only configured relays and the signer's own NIP-65 relays get AUTH: a hint relay from a pasted naddr or
 * another user's outbox must not learn the pubkey or trigger signer prompts.
 */
export const authOpts = () => ({
	onAuthRequired: async ({ relay }: { relay: Relay }): Promise<void> => {
		const signer = currentSigner();
		const own = async () => {
			const { read, write } = await relayList(await signer!.getPublicKey());
			return [...read, ...write].includes(normalize(relay.url) ?? '');
		};
		if (!isDefaultRelay(relay.url) && !(signer && (await own())))
			throw new Error(`AUTH abgelehnt: ${relay.url} ist kein konfiguriertes Relay`);
		if (!signer) throw new Error('Nicht angemeldet');
		await relay.authenticate(signer);
	}
});

/**
 * `requireRelay`: throw instead of resolving [] when no relay is configured or the request failed before any
 * event arrived, for callers that must tell "the relay has none" from "the relay was not reached".
 * `cache`: 'only' reads the IndexedDB event cache and no relay (instant first paint); 'also' adds cached events to the
 * relay answer (shown when offline; a relay failure then throws only if the cache had none either). Display reads only:
 * the cache holds our own publishes too, so it must never answer "is this on the relay".
 * `paginate`: relays cap one answer (often 500, some fewer), so ask each relay for older pages (`until` = oldest event so far)
 * until a page brings nothing new. For filters that can match more events than a relay returns at once.
 */
export async function query(
	filters: Filter | Filter[],
	opts: { relays?: string[]; timeoutMs?: number; requireRelay?: boolean; outbox?: boolean; cache?: 'only' | 'also'; paginate?: boolean } = {}
): Promise<NostrEvent[]> {
	const { relays: given = relays, timeoutMs = RELAY_TIMEOUT_MS, requireRelay = false, outbox = true, cache, paginate = false } = opts;
	const wanted = Array.isArray(filters) ? filters : [filters];
	const cached = cache ? await readCache(wanted) : [];
	if (cache === 'only') return held(wanted, cached);
	if (!given.length) {
		if (requireRelay && !cached.length) throw new Error('Kein Relay konfiguriert');
		return held(wanted, cached);
	}
	const urls = outbox ? await outboxRelays(filters, given) : given;
	let failure: unknown;
	const request = (to: string[], f: Filter | Filter[]) =>
		lastValueFrom(
			pool
				.request(to, f, { ...authOpts(), timeout: timeoutMs })
				.pipe(
					// before toArray: events received so far survive a timeout or relay failure
					catchError((err) => {
						console.debug('[nostr/query]', err); // routine on flaky relays; callers that need an answer pass requireRelay
						failure = err ?? new Error('Relay-Anfrage fehlgeschlagen');
						return EMPTY;
					}),
					toArray()
				),
			{ defaultValue: [] as NostrEvent[] }
		);
	const fetched = paginate
		? (await Promise.all(urls.map((url) => allPages(url, wanted, request)))).flat()
		: await request(urls, filters);
	const events = [...cached, ...fetched];
	if (requireRelay && failure && !events.length) throw failure;
	return held(wanted, events);
}

const MAX_PAGES = 20;

/** Pages of one relay, newest first; `until` is inclusive, so the boundary second is asked again and deduplicated by id. */
async function allPages(url: string, filters: Filter[], request: (to: string[], f: Filter[]) => Promise<NostrEvent[]>) {
	const seen = new Map<string, NostrEvent>();
	let until: number | undefined;
	for (let i = 0; i < MAX_PAGES; i++) {
		const page = await request([url], until === undefined ? filters : filters.map((f) => ({ ...f, until: Math.min(f.until ?? until!, until!) })));
		const fresh = page.filter((e) => !seen.has(e.id));
		if (!fresh.length) break; // shortcut: a relay that answers a full page of one second only is not paged further; upgrade with a per-relay cap if seen
		for (const e of fresh) seen.set(e.id, e);
		until = Math.min(...page.map((e) => e.created_at));
	}
	return [...seen.values()];
}

/** The store's current version of each event that matches the filters: newest replaceable, deletions applied. */
function held(wanted: Filter[], events: NostrEvent[]): Promise<NostrEvent[]> {
	// a relay may return validly signed events the request did not ask for (e.g. a foreign kind 5)
	// ask the store only after all are added: a later event may supersede or delete an earlier one
	const added = events.filter((e) => matchFilters(wanted, e) && eventStore.add(e));
	const current = new Map<string, NostrEvent>();
	for (const e of added) {
		const now = isReplaceable(e.kind)
			? eventStore.getReplaceable(e.kind, e.pubkey, getReplaceableIdentifier(e))
			: (eventStore.getEvent(e.id) ?? (e.kind === 5 ? e : undefined)); // the store applies kind 5 but keeps none
		if (now) current.set(now.id, now);
	}
	return unsealAll([...current.values()]); // encrypted boards: decrypted copies, the store keeps the signed originals
}

export async function publish(
	event: NostrEvent | EventTemplate,
	urls: string[] = relays
): Promise<{ event: NostrEvent; acceptedBy: string[] }> {
	const signed = 'sig' in event ? event : await sign(event);
	const targets = await outboxRelays(signed, urls);
	const results = await pool.publish(targets, signed, { ...authOpts(), timeout: RELAY_TIMEOUT_MS });
	// only the caller's relays count: an outbox relay comes from someone else's list and could fake an OK
	const requested = new Set(urls.map(normalize));
	const acceptedBy = results.filter((r) => r.ok && requested.has(normalize(r.from))).map((r) => r.from);
	if (!acceptedBy.length)
		throw new Error(
			`Kein Relay hat das Ereignis angenommen: ${results.map((r) => r.message || r.from).join('; ')}`
		);
	eventStore.add(signed);
	spreadRelayList(signed.pubkey, acceptedBy);
	return { event: signed, acceptedBy };
}
