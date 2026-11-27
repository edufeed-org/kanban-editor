import type { EventTemplate } from 'nostr-tools';

// Relays keep one event per address and compare created_at in whole seconds: two publishes of one
// address in one second would make the relay drop the second. So per address: created_at > last,
// created_at <= now. A request in the same second waits for the next one; requests during the wait
// collapse into that one publish, built from the state at that moment.
const lastSec = new Map<string, number>();
const pending = new Map<
	string,
	{ build: () => EventTemplate | null; send: (e: EventTemplate) => Promise<unknown>; done: Promise<unknown>; cancel: () => void }
>();

const nowSec = () => Math.floor(Date.now() / 1000);

// A deferred publish is mirrored synchronously to localStorage so a reload/close inside the wait cannot lose it:
// the next start republishes it (NostrIntegration.recoverPendingPublishes). `after` is the created_at already
// used for that address, so the republish after a quick reload still gets a strictly greater one.
const PENDING_KEY = 'nostr-pending-publishes-v1';
type PendingRecord = { template: EventTemplate; after: number };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// localStorage is untrusted input: anything that is not a plain object counts as empty
function readRecords(): Record<string, unknown> {
	try {
		const r: unknown = JSON.parse(globalThis.localStorage?.getItem(PENDING_KEY) ?? '{}');
		return isObject(r) ? r : {};
	} catch {
		return {};
	}
}

/** Structure only (address kind, template shape, string tags, numeric after); what may be signed is checked on recovery. */
function isPendingRecord(address: string, r: unknown): r is PendingRecord {
	const t = isObject(r) ? r.template : undefined;
	return isObject(r) && isObject(t) && /^3030[12]:[^:]+:[^:]+$/.test(address) && Number.isFinite(r.after) &&
		typeof t.kind === 'number' && typeof t.content === 'string' && Number.isFinite(t.created_at) &&
		Array.isArray(t.tags) && t.tags.every((tag) => Array.isArray(tag) && tag.every((v) => typeof v === 'string'));
}

function writeRecord(address: string, record: PendingRecord | null): void {
	try {
		const records = readRecords();
		if (record) records[address] = record;
		else if (!(address in records)) return;
		else delete records[address];
		if (Object.keys(records).length) globalThis.localStorage?.setItem(PENDING_KEY, JSON.stringify(records));
		else globalThis.localStorage?.removeItem(PENDING_KEY);
	} catch {
		// storage unavailable or full: the in-memory timer still publishes
	}
}

function recordRequest(address: string, build: () => EventTemplate | null): void {
	if (!address.split(':')[1]) return; // no signer: nothing would be published anyway
	try {
		const template = build();
		if (template) writeRecord(address, { template, after: lastSec.get(address) ?? 0 });
	} catch {
		// the deferred build reports the error when it runs
	}
}

/** Deferred publishes a previous page of this browser never handed to the publish path, for one pubkey. */
export function pendingPublishes(pubkey: string): ({ address: string } & PendingRecord)[] {
	const mine = Object.entries(readRecords()).filter(([address]) => address.split(':')[1] === pubkey);
	// a malformed record is dropped, not retried on every start
	for (const [address, r] of mine) if (!isPendingRecord(address, r)) writeRecord(address, null);
	return mine
		.filter((e): e is [string, PendingRecord] => isPendingRecord(e[0], e[1]))
		// capped at now: a future stamp (clock moved back, planted record) would block the start and beat the relay check
		.map(([address, r]) => ({ address, template: r.template, after: Math.min(r.after, nowSec()) }));
}

/** Forgets the stored record of an address without publishing it. */
export function dropPendingPublish(address: string): void {
	writeRecord(address, null);
}

/** Record a created_at already on the relay for one of our addresses (capped at now: never wait on a future stamp). */
export function seenCreatedAt(address: string, createdAt: number): void {
	const sec = Math.min(createdAt, nowSec());
	if (sec > (lastSec.get(address) ?? 0)) lastSec.set(address, sec);
}

/** The last created_at we published or saw for one of our addresses (undefined: none this page). */
export function lastPublishStamp(address: string): number | undefined {
	return lastSec.get(address);
}

function fire<T>(address: string, build: () => EventTemplate | null, send: (e: EventTemplate) => Promise<T>): Promise<T | undefined> {
	const event = build();
	writeRecord(address, null); // handed to the publish path (or nothing left to publish)
	if (!event) return Promise.resolve(undefined);
	const now = nowSec();
	event.created_at = Math.max(Math.min(event.created_at, now), (lastSec.get(address) ?? 0) + 1);
	lastSec.set(address, event.created_at);
	return send(event);
}

/**
 * Publishes `build()` via `send` now, or defers it to the next second when this address was already
 * stamped this second. Callers of a collapsed request get the result of the one publish that ran.
 */
export function publishOncePerSecond<T>(
	address: string,
	build: () => EventTemplate | null,
	send: (e: EventTemplate) => Promise<T>
): Promise<T | undefined> {
	const queued = pending.get(address);
	if (queued) {
		queued.build = build;
		queued.send = send;
		recordRequest(address, build);
		return queued.done as Promise<T | undefined>;
	}
	const last = lastSec.get(address) ?? 0;
	if (last < nowSec()) return fire(address, build, send);

	recordRequest(address, build);
	const entry = { build, send } as NonNullable<ReturnType<typeof pending.get>>;
	entry.done = new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			pending.delete(address);
			try {
				fire(address, entry.build, entry.send as typeof send).then(resolve, reject);
			} catch (e) {
				reject(e);
			}
		}, (last + 1) * 1000 - Date.now());
		entry.cancel = () => { clearTimeout(timer); resolve(undefined); };
	});
	pending.set(address, entry);
	return entry.done as Promise<T | undefined>;
}

/** Drops the deferred publish of an address (its callers resolve with undefined), e.g. before that address is deleted. */
export function cancelPending(address: string): void {
	pending.get(address)?.cancel();
	pending.delete(address);
	writeRecord(address, null);
}
