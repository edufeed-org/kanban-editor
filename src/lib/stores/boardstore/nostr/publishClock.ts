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

/** Record a created_at already on the relay for one of our addresses (capped at now: never wait on a future stamp). */
export function seenCreatedAt(address: string, createdAt: number): void {
	const sec = Math.min(createdAt, nowSec());
	if (sec > (lastSec.get(address) ?? 0)) lastSec.set(address, sec);
}

function fire<T>(address: string, build: () => EventTemplate | null, send: (e: EventTemplate) => Promise<T>): Promise<T | undefined> {
	const event = build();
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
		return queued.done as Promise<T | undefined>;
	}
	const last = lastSec.get(address) ?? 0;
	if (last < nowSec()) return fire(address, build, send);

	// shortcut: a publish deferred by <1s is lost if the tab closes in that window; the state is still in localStorage and goes out with the next publish of that address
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
}
