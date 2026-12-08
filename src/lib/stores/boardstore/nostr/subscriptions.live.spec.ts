import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import { finalizeEvent, generateSecretKey, getPublicKey, type NostrEvent } from 'nostr-tools';

const relay = vi.hoisted(() => ({ stream: null as any, subscription: null as any }));
vi.mock('$lib/nostr/pool', async () => {
	const { Subject } = await import('rxjs');
	const { vi } = await import('vitest');
	relay.stream = new Subject();
	relay.subscription = vi.fn(() => relay.stream);
	return {
		pool: { subscription: relay.subscription },
		defaultRelays: () => ['wss://relay.test'],
		outboxRelays: async (_f: unknown, base: string[]) => [...base, 'wss://outbox.org/'],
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
	it('subscribes on the defaults at once, then on the outbox relays, each event handled once', async () => {
		relay.subscription.mockClear();
		const onEvent = vi.fn();
		const sub = liveEvents({ kinds: [30302], authors: [pk] }, onEvent);
		expect(relay.subscription.mock.calls[0][0]).toEqual(['wss://relay.test']);
		await new Promise((r) => setTimeout(r, 0));
		expect(relay.subscription.mock.calls[1][0]).toEqual(['wss://outbox.org/']);
		const ev = card('twice', now, 'x');
		(relay.stream as Subject<NostrEvent>).next(ev); // both mocked REQs share the stream: the same event arrives twice
		await new Promise((r) => setTimeout(r, 0));
		expect(onEvent).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it('opens no outbox REQ when closed before the relay lookup resolved', async () => {
		relay.subscription.mockClear();
		liveEvents({ kinds: [30302], authors: [pk] }, () => {}).unsubscribe();
		await new Promise((r) => setTimeout(r, 0));
		expect(relay.subscription).toHaveBeenCalledTimes(1);
	});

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
