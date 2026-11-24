import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { finalizeEvent, generateSecretKey, getPublicKey, type NostrEvent } from 'nostr-tools';

const relay = vi.hoisted(() => ({ stream: null as any }));
vi.mock('$lib/nostr/pool', async () => {
	const { Subject } = await import('rxjs');
	relay.stream = new Subject();
	return {
		pool: { subscription: () => relay.stream },
		defaultRelays: () => ['wss://relay.test'],
		authOpts: () => ({}),
		query: async () => []
	};
});

import { eventStore } from '$lib/nostr/store';
import { liveEvents } from './subscriptions.js';

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const now = Math.floor(Date.now() / 1000);
const card = (d: string, created_at: number, content: string) =>
	finalizeEvent({ kind: 30302, created_at, tags: [['d', d]], content }, sk);

/** Sends an event through the live stream and lets the handler's microtask run */
async function deliver(event: NostrEvent, onEvent: (e: NostrEvent) => void) {
	const sub = liveEvents({ kinds: [30302], authors: [pk] }, onEvent);
	(relay.stream as Subject<NostrEvent>).next(event);
	await new Promise((r) => setTimeout(r, 0));
	sub.unsubscribe();
}

describe('liveEvents', () => {
	it('passes a fresh verified event to the handler', async () => {
		const onEvent = vi.fn();
		await deliver(card('fresh', now, 'x'), onEvent);
		expect(onEvent).toHaveBeenCalledTimes(1);
	});

	it('drops a superseded replaceable event', async () => {
		eventStore.add(card('superseded', now, 'newer'));
		const onEvent = vi.fn();
		await deliver(card('superseded', now - 100, 'older'), onEvent);
		expect(onEvent).not.toHaveBeenCalled();
	});

	it('drops an event with a forged signature even if its address is deleted', async () => {
		eventStore.add(
			finalizeEvent({ kind: 5, created_at: now, tags: [['a', `30302:${pk}:gone`]], content: '' }, sk)
		);
		// via JSON, like relay input: a spread would copy nostr-tools' cached verified flag
		const forged = { ...JSON.parse(JSON.stringify(card('gone', now - 100, 'x'))), sig: 'f'.repeat(128) };
		const onEvent = vi.fn();
		await deliver(forged, onEvent);
		expect(onEvent).not.toHaveBeenCalled();
	});
});
