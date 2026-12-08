import { RelayPool, type Relay } from 'applesauce-relay';
import { EMPTY, catchError, lastValueFrom, toArray } from 'rxjs';
import { matchFilters, type EventTemplate, type Filter, type NostrEvent } from 'nostr-tools';
import { getReplaceableIdentifier, isReplaceable, normalizeRelayUrl } from 'applesauce-core/helpers';
import { eventStore } from './store';
import { currentSigner, sign } from './signer.svelte';
import { unsealAll } from './sealed';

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

/**
 * Pass to every pool call so NIP-42 AUTH uses the signer current at that moment.
 * Only configured relays get AUTH: a hint relay from a pasted naddr must not learn the pubkey or trigger signer prompts.
 */
export const authOpts = () => ({
	onAuthRequired: async ({ relay }: { relay: Relay }): Promise<void> => {
		if (!isDefaultRelay(relay.url))
			throw new Error(`AUTH abgelehnt: ${relay.url} ist kein konfiguriertes Relay`);
		const signer = currentSigner();
		if (!signer) throw new Error('Nicht angemeldet');
		await relay.authenticate(signer);
	}
});

/**
 * `requireRelay`: throw instead of resolving [] when no relay is configured or the request failed before any
 * event arrived, for callers that must tell "the relay has none" from "the relay was not reached".
 */
export async function query(
	filters: Filter | Filter[],
	opts: { relays?: string[]; timeoutMs?: number; requireRelay?: boolean } = {}
): Promise<NostrEvent[]> {
	const { relays: urls = relays, timeoutMs = RELAY_TIMEOUT_MS, requireRelay = false } = opts;
	if (!urls.length) {
		if (requireRelay) throw new Error('Kein Relay konfiguriert');
		return [];
	}
	let failure: unknown;
	const events = await lastValueFrom(
		pool
			.request(urls, filters, { ...authOpts(), timeout: timeoutMs })
			.pipe(
				// before toArray: events received so far survive a timeout or relay failure
				catchError((err) => {
					console.warn('[nostr/query]', err);
					failure = err ?? new Error('Relay-Anfrage fehlgeschlagen');
					return EMPTY;
				}),
				toArray()
			),
		{ defaultValue: [] as NostrEvent[] }
	);
	if (requireRelay && failure && !events.length) throw failure;
	// a relay may return validly signed events the request did not ask for (e.g. a foreign kind 5)
	const wanted = Array.isArray(filters) ? filters : [filters];
	// ask the store only after all are added: a later event may supersede or delete an earlier one
	const added = events.filter((e) => matchFilters(wanted, e) && eventStore.add(e));
	const held = new Map<string, NostrEvent>();
	for (const e of added) {
		const now = isReplaceable(e.kind)
			? eventStore.getReplaceable(e.kind, e.pubkey, getReplaceableIdentifier(e))
			: (eventStore.getEvent(e.id) ?? (e.kind === 5 ? e : undefined)); // the store applies kind 5 but keeps none
		if (now) held.set(now.id, now);
	}
	return unsealAll([...held.values()]); // encrypted boards: decrypted copies, the store keeps the signed originals
}

export async function publish(
	event: NostrEvent | EventTemplate,
	urls: string[] = relays
): Promise<{ event: NostrEvent; acceptedBy: string[] }> {
	const signed = 'sig' in event ? event : await sign(event);
	const results = await pool.publish(urls, signed, { ...authOpts(), timeout: RELAY_TIMEOUT_MS });
	const acceptedBy = results.filter((r) => r.ok).map((r) => r.from);
	if (!acceptedBy.length)
		throw new Error(
			`Kein Relay hat das Ereignis angenommen: ${results.map((r) => r.message || r.from).join('; ')}`
		);
	eventStore.add(signed);
	return { event: signed, acceptedBy };
}
