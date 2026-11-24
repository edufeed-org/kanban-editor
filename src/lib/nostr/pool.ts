import { RelayPool, type Relay } from 'applesauce-relay';
import { EMPTY, catchError, lastValueFrom, toArray } from 'rxjs';
import type { EventTemplate, Filter, NostrEvent } from 'nostr-tools';
import { getReplaceableIdentifier, isReplaceable } from 'applesauce-core/helpers';
import { eventStore } from './store';
import { currentSigner, sign } from './signer.svelte';

export const pool = new RelayPool();

let relays: string[] = [];
export const defaultRelays = (): string[] => relays;
/** Replaces the default relays; for addRelay pass the old list plus the new url. */
export const setDefaultRelays = (urls: string[]): void => {
	relays = [...new Set(urls)];
};

/** Pass to every pool call so NIP-42 AUTH uses the signer current at that moment. */
export const authOpts = () => ({
	onAuthRequired: async ({ relay }: { relay: Relay }): Promise<void> => {
		const signer = currentSigner();
		if (!signer) throw new Error('Nicht angemeldet');
		await relay.authenticate(signer);
	}
});

export async function query(
	filters: Filter | Filter[],
	opts: { relays?: string[]; timeoutMs?: number } = {}
): Promise<NostrEvent[]> {
	const { relays: urls = relays, timeoutMs } = opts;
	if (!urls.length) return [];
	const events = await lastValueFrom(
		pool
			.request(urls, filters, { ...authOpts(), ...(timeoutMs ? { timeout: timeoutMs } : {}) })
			.pipe(
				// before toArray: events received so far survive a timeout or relay failure
				catchError((err) => {
					console.warn('[nostr/query]', err);
					return EMPTY;
				}),
				toArray()
			),
		{ defaultValue: [] as NostrEvent[] }
	);
	// ask the store only after all are added: a later event may supersede or delete an earlier one
	const added = events.filter((e) => eventStore.add(e));
	const held = new Map<string, NostrEvent>();
	for (const e of added) {
		const now = isReplaceable(e.kind)
			? eventStore.getReplaceable(e.kind, e.pubkey, getReplaceableIdentifier(e))
			: (eventStore.getEvent(e.id) ?? (e.kind === 5 ? e : undefined)); // the store applies kind 5 but keeps none
		if (now) held.set(now.id, now);
	}
	return [...held.values()];
}

export async function publish(
	event: NostrEvent | EventTemplate,
	urls: string[] = relays
): Promise<{ event: NostrEvent; acceptedBy: string[] }> {
	const signed = 'sig' in event ? event : await sign(event);
	const results = await pool.publish(urls, signed, authOpts());
	const acceptedBy = results.filter((r) => r.ok).map((r) => r.from);
	if (!acceptedBy.length)
		throw new Error(
			`Kein Relay hat das Ereignis angenommen: ${results.map((r) => r.message || r.from).join('; ')}`
		);
	eventStore.add(signed);
	return { event: signed, acceptedBy };
}
