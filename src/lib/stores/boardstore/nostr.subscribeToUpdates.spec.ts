// Live board subscriptions on the applesauce pool (Task 3 of the NDK → applesauce switch).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject } from 'rxjs';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { pool, setDefaultRelays } from '$lib/nostr/pool';
import { Board, Card } from '$lib/classes/BoardModel';
import { cardToNostrEvent } from '$lib/utils/nostrEvents';
import { NostrIntegration } from './nostr';
import { handleColumnOrderPatchEvent } from './nostr/handlers/columnOrderPatch.js';
import { liveEvents } from './nostr/subscriptions.js';

const sk = generateSecretKey();
const me = getPublicKey(sk);

vi.mock('./nostr/auth.js', () => ({
	getCurrentPubkeyOrNull: () => me,
	hasCurrentPubkey: () => true
}));
vi.mock('./nostr/handlers/columnOrderPatch.js', () => ({
	handleColumnOrderPatchEvent: vi.fn(async () => true)
}));
vi.mock('$lib/stores/syncManager.svelte.js', () => ({
	getSyncManager: () => ({ isMyEvent: () => false, clearMyEvent: () => {} })
}));

let subjects: Subject<any>[];
let relaySubjects: Subject<any>[];
let relaySubscriptionOpts: any[];

beforeEach(() => {
	vi.restoreAllMocks();
	setDefaultRelays(['wss://r']);
	vi.mocked(handleColumnOrderPatchEvent).mockClear();
	subjects = [];
	relaySubjects = [];
	relaySubscriptionOpts = [];
	const next = () => {
		const s = new Subject<any>();
		subjects.push(s);
		return s;
	};
	vi.spyOn(pool, 'subscription').mockImplementation(() => next() as any);
	vi.spyOn(pool, 'relay').mockImplementation(
		() =>
			({
				subscription: (_f: any, opts: any) => {
					relaySubscriptionOpts.push(opts);
					const s = next();
					relaySubjects.push(s);
					return s;
				}
			}) as any
	);
});

const makeBoard = (id: string) =>
	new Board({ id, name: id, author: me, columns: [{ id: 'col-a', name: 'A', cards: [] }] });

function integration(): NostrIntegration {
	const n = new NostrIntegration();
	(n as any).ready = true;
	return n;
}

describe('NostrIntegration.subscribeToUpdates()', () => {
	it('board switch unsubscribes previous board subscriptions', () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-a'), {});
		const first = [...subjects];
		expect(first.length).toBeGreaterThan(0);
		expect(first.every((s) => s.observed)).toBe(true);

		n.subscribeToUpdates(makeBoard('board-b'), {});
		expect(first.every((s) => !s.observed)).toBe(true);
		expect(subjects.slice(first.length).every((s) => s.observed)).toBe(true);
	});

	it('a live card event reaches the store', async () => {
		const n = integration();
		const board = makeBoard('board-c');
		const boardStore = { upsertCardFromNostr: vi.fn() };
		n.subscribeToUpdates(board, boardStore);

		const card = new Card({ id: 'card-1', heading: 'Live card' });
		const event = finalizeEvent(
			cardToNostrEvent(card, 'col-a', 'A', 0, `30301:${me}:board-c`),
			sk
		);
		// the card filter is the one with '#a' and kind 30302
		const idx = vi
			.mocked(pool.subscription)
			.mock.calls.findIndex(([, f]: any) => f?.kinds?.[0] === 30302);
		subjects[idx].next(event);
		await vi.waitFor(() => expect(boardStore.upsertCardFromNostr).toHaveBeenCalled());
		expect(boardStore.upsertCardFromNostr.mock.calls[0][0]).toMatchObject({ id: 'card-1', heading: 'Live card' });
	});

	it('drops events with a bad signature', async () => {
		const n = integration();
		const boardStore = { upsertCardFromNostr: vi.fn() };
		n.subscribeToUpdates(makeBoard('board-d'), boardStore);

		const card = new Card({ id: 'card-2', heading: 'Forged' });
		const event = finalizeEvent(cardToNostrEvent(card, 'col-a', 'A', 0, `30301:${me}:board-d`), sk);
		const idx = vi
			.mocked(pool.subscription)
			.mock.calls.findIndex(([, f]: any) => f?.kinds?.[0] === 30302);
		// JSON round-trip: drop nostr-tools' cached "verified" symbol, as a relay message would
		subjects[idx].next({ ...JSON.parse(JSON.stringify(event)), content: 'tampered' });
		await new Promise((r) => setTimeout(r, 20));
		expect(boardStore.upsertCardFromNostr).not.toHaveBeenCalled();
	});

	it('column-order patches: buffers the newest until EOSE, then applies live', async () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-f'), {});
		// inside the filter's 7-day `since` window
		const now = Math.floor(Date.now() / 1000);
		const patch = (offset: number) =>
			finalizeEvent({ kind: 8571, created_at: now - 1000 + offset, tags: [['d', 'board-f']], content: '' }, sk);
		const [relay] = relaySubjects;
		const older = patch(100);
		const newer = patch(200);
		relay.next(newer);
		relay.next(older);
		await new Promise((r) => setTimeout(r, 10));
		expect(handleColumnOrderPatchEvent).not.toHaveBeenCalled();

		relay.next('EOSE');
		await vi.waitFor(() => expect(handleColumnOrderPatchEvent).toHaveBeenCalledTimes(1));
		expect(vi.mocked(handleColumnOrderPatchEvent).mock.calls[0][1]).toBe(newer);

		const live = patch(300);
		relay.next(live);
		await vi.waitFor(() => expect(handleColumnOrderPatchEvent).toHaveBeenCalledTimes(2));
		expect(vi.mocked(handleColumnOrderPatchEvent).mock.calls[1][1]).toBe(live);
	});

	it('long-lived subscriptions reconnect forever and resubscribe after CLOSED', () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-g'), {});
		const opts = [...vi.mocked(pool.subscription).mock.calls.map((c) => c[2] as any), ...relaySubscriptionOpts];
		expect(relaySubscriptionOpts.length).toBeGreaterThan(0);
		for (const o of opts) {
			expect(o.reconnect).toBe(Infinity);
			expect(o.resubscribe).toBeTruthy();
			expect(typeof o.onAuthRequired).toBe('function');
		}
	});

	it('liveEvents drops events that do not match the filter', async () => {
		const onEvent = vi.fn();
		liveEvents({ kinds: [30302], '#a': ['30301:x:wanted'] }, onEvent);
		const card = new Card({ id: 'card-3', heading: 'Injected' });
		const injected = finalizeEvent(cardToNostrEvent(card, 'col-a', 'A', 0, `30301:${me}:other`), sk);
		subjects[0].next(injected);
		await new Promise((r) => setTimeout(r, 20));
		expect(onEvent).not.toHaveBeenCalled();
	});

	it('column-order patches ignore events that do not match the filter', async () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-h'), {});
		const [relay] = relaySubjects;
		relay.next('EOSE');
		relay.next(finalizeEvent({ kind: 8571, created_at: Math.floor(Date.now() / 1000), tags: [['d', 'board-x']], content: '' }, sk));
		await new Promise((r) => setTimeout(r, 20));
		expect(handleColumnOrderPatchEvent).not.toHaveBeenCalled();
	});

	it('dispose() stops every live subscription', () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-e'), {});
		n.dispose();
		expect(subjects.every((s) => !s.observed)).toBe(true);
	});
});
