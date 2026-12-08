import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject, of } from 'rxjs';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';

vi.mock('./authStore.svelte', () => ({
	authStore: {
		isAuthenticated: true,
		getPubkey: () => 'me',
		getDisplayNameForPubkey: (p: string) => p.slice(0, 16)
	}
}));

import { pool, resetRelayLists, setDefaultRelays } from '$lib/nostr/pool';
import { PresenceStore } from './presenceStore.svelte';

const sk = generateSecretKey();
const boardRef = '30301:author:b1';
const peerEvent = () =>
	finalizeEvent(
		{ kind: 20000, created_at: Math.floor(Date.now() / 1000), tags: [['d', 'presence'], ['a', boardRef]], content: '' },
		sk
	);

describe('PresenceStore', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setDefaultRelays(['wss://a']);
		resetRelayLists();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('publishes heartbeat, shows peers, unsubscribes on stop', async () => {
		const feed = new Subject<any>();
		const subscribed = vi.spyOn(pool, 'subscription').mockReturnValue(feed as any);
		vi.spyOn(pool, 'request').mockReturnValue(new Subject() as any);
		vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: true }]);

		const store = new PresenceStore();
		await store.initialize([]);
		// no signer: heartbeat sign() fails and is logged, so stub the signing path
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await store.startTracking('b1', 'author');

		expect(subscribed).toHaveBeenCalledTimes(1);
		expect(feed.observed).toBe(true);

		feed.next(peerEvent());
		await vi.advanceTimersByTimeAsync(0);
		expect(store.userCount).toBe(1);

		store.stopTracking();
		expect(feed.observed).toBe(false);
	});

	it('heartbeat reaches publish with kind 20000 and the board ref', async () => {
		const { setSigner } = await import('$lib/nostr/signer.svelte');
		const { PrivateKeySigner } = await import('applesauce-signers');
		setSigner(PrivateKeySigner.fromKey(sk));
		vi.spyOn(pool, 'subscription').mockReturnValue(new Subject() as any);
		// relay list lookups (kind 10002) find nothing, everything else stays pending
		vi.spyOn(pool, 'request').mockImplementation(
			(_urls: any, filters: any) => ([filters].flat().some((f: any) => f.kinds?.includes(10002)) ? of() : new Subject()) as any
		);
		const pub = vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: true }]);

		const store = new PresenceStore();
		await store.initialize([]);
		await store.startTracking('b1', 'author');
		await vi.advanceTimersByTimeAsync(0);

		const sent = pub.mock.calls[0][1] as any;
		expect(sent.kind).toBe(20000);
		expect(sent.tags).toContainEqual(['a', boardRef]);
		store.stopTracking(true);
		setSigner(null);
	});
});
