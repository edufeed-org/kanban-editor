// Live board subscriptions on the applesauce pool (Task 3 of the NDK → applesauce switch).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Subject, from } from 'rxjs';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { pool, setDefaultRelays } from '$lib/nostr/pool';
import { Board, Card } from '$lib/classes/BoardModel';
import { cardToNostrEvent } from '$lib/utils/nostrEvents';
import { NostrIntegration } from './nostr';
import { liveEvents } from './nostr/subscriptions.js';
import { BoardStorage } from './storage.js';
import { BoardSharingOperations } from './sharing.js';

const sk = generateSecretKey();
const me = getPublicKey(sk);

vi.mock('./nostr/auth.js', () => ({
	getCurrentPubkeyOrNull: () => me,
	hasCurrentPubkey: () => true
}));
vi.mock('$lib/stores/syncManager.svelte.js', () => ({
	getSyncManager: () => ({ isMyEvent: () => false, clearMyEvent: () => {} })
}));

let subjects: Subject<any>[];

beforeEach(() => {
	vi.restoreAllMocks();
	setDefaultRelays(['wss://r']);
	subjects = [];
	const next = () => {
		const s = new Subject<any>();
		subjects.push(s);
		return s;
	};
	vi.spyOn(pool, 'subscription').mockImplementation(() => next() as any);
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
			cardToNostrEvent(card, 'A', 0, `30301:${me}:board-c`),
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
		const event = finalizeEvent(cardToNostrEvent(card, 'A', 0, `30301:${me}:board-d`), sk);
		const idx = vi
			.mocked(pool.subscription)
			.mock.calls.findIndex(([, f]: any) => f?.kinds?.[0] === 30302);
		// JSON round-trip: drop nostr-tools' cached "verified" symbol, as a relay message would
		subjects[idx].next({ ...JSON.parse(JSON.stringify(event)), content: 'tampered' });
		await new Promise((r) => setTimeout(r, 20));
		expect(boardStore.upsertCardFromNostr).not.toHaveBeenCalled();
	});

	it('long-lived subscriptions reconnect forever and resubscribe after CLOSED', () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-g'), {});
		const opts = vi.mocked(pool.subscription).mock.calls.map((c) => c[2] as any);
		expect(opts.length).toBeGreaterThan(0);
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
		const injected = finalizeEvent(cardToNostrEvent(card, 'A', 0, `30301:${me}:other`), sk);
		subjects[0].next(injected);
		await new Promise((r) => setTimeout(r, 20));
		expect(onEvent).not.toHaveBeenCalled();
	});

	it('dispose() stops every live subscription', () => {
		const n = integration();
		n.subscribeToUpdates(makeBoard('board-e'), {});
		n.dispose();
		expect(subjects.every((s) => !s.observed)).toBe(true);
	});

	it('restarts the subscription when the maintainers change', () => {
		const n = integration();
		const board = makeBoard('board-m');
		n.subscribeToUpdates(board, {});
		const first = [...subjects];

		n.subscribeToUpdates(board, {});
		expect(subjects.length).toBe(first.length);

		board.maintainers = ['b'.repeat(64)];
		n.subscribeToUpdates(board, {});
		expect(first.every((s) => !s.observed)).toBe(true);
		expect(subjects.length).toBeGreaterThan(first.length);
	});

	describe('shared-board discovery (30301 #p)', () => {
		const strangerSk = generateSecretKey();
		const stranger = getPublicKey(strangerSk);
		const boardEvent = (d: string, created_at: number) =>
			finalizeEvent(
				{ kind: 30301, created_at, tags: [['d', d], ['title', 'T'], ['p', me]], content: '' },
				strangerSk
			);
		const discoverySubject = () =>
			vi.mocked(pool.subscription).mock.results[
				vi.mocked(pool.subscription).mock.calls.findIndex(([, f]: any) => f?.['#p']?.[0] === me && f?.kinds?.[0] === 30301)
			].value as Subject<any>;
		const store = () => ({ upsertBoardFromNostr: vi.fn(), handleSharedBoardEvent: vi.fn() });
		const now = Math.floor(Date.now() / 1000);

		it('ignores a board event from someone other than the stored author', async () => {
			vi.spyOn(BoardStorage, 'loadBoard').mockReturnValue(makeBoard('board-mine1'));
			const boardStore = store();
			integration().subscribeToUpdates(makeBoard('board-x1'), boardStore);
			discoverySubject().next(boardEvent('board-mine1', now));
			await new Promise((r) => setTimeout(r, 20));
			expect(boardStore.upsertBoardFromNostr).not.toHaveBeenCalled();
			expect(boardStore.handleSharedBoardEvent).not.toHaveBeenCalled();

			// control: an unknown board from the same sender is accepted
			vi.mocked(BoardStorage.loadBoard).mockReturnValue(null);
			discoverySubject().next(boardEvent('board-new1', now));
			await vi.waitFor(() => expect(boardStore.handleSharedBoardEvent).toHaveBeenCalledTimes(1));
		});

		it("applies the owner's event only when newer than the stored board", async () => {
			const stored = new Board({ id: 'board-shared1', name: 's', author: stranger, updatedAt: new Date((now - 50) * 1000).toISOString() });
			vi.spyOn(BoardStorage, 'loadBoard').mockReturnValue(stored);
			const boardStore = store();
			integration().subscribeToUpdates(makeBoard('board-x2'), boardStore);

			discoverySubject().next(boardEvent('board-shared1', now - 100));
			await new Promise((r) => setTimeout(r, 20));
			expect(boardStore.upsertBoardFromNostr).not.toHaveBeenCalled();

			discoverySubject().next(boardEvent('board-shared1', now));
			await vi.waitFor(() => expect(boardStore.upsertBoardFromNostr).toHaveBeenCalledTimes(1));
		});
	});
});

describe('NostrIntegration.loadCardsForBoard()', () => {
	it('skips cards signed by someone who is not owner or maintainer', async () => {
		const n = integration();
		const board = makeBoard('board-load');
		const ref = `30301:${me}:board-load`;
		const mine = finalizeEvent(cardToNostrEvent(new Card({ id: 'card-mine', heading: 'm' }), 'A', 0, ref), sk);
		const foreign = finalizeEvent(
			cardToNostrEvent(new Card({ id: 'card-foreign', heading: 'f' }), 'A', 1, ref),
			generateSecretKey()
		);
		vi.spyOn(pool, 'request').mockReturnValue(from([mine, foreign]) as any);

		const loaded: any[] = [];
		await n.loadCardsForBoard(board, (c) => (loaded.push(c), true));

		expect(loaded.map((c) => c.id)).toEqual(['card-mine']);
	});

	it('a board shared with me keeps its tags and repo links (same parser as the board handler)', async () => {
		const n = integration();
		const boardStore = { upsertBoardFromNostr: vi.fn() };
		n.subscribeToUpdates(makeBoard('board-own'), boardStore);

		const ownerKey = generateSecretKey();
		vi.spyOn(BoardSharingOperations, 'isBoardAccepted').mockReturnValue(true);
		const event = finalizeEvent(
			{
				kind: 30301,
				created_at: Math.floor(Date.now() / 1000),
				content: '',
				tags: [['d', 'shared-x'], ['title', 'Shared'], ['p', me], ['t', 'math'], ['repo', '30617:abc:repo'], ['col', 'c1', 'A', '0']]
			},
			ownerKey
		);
		const idx = vi.mocked(pool.subscription).mock.calls.findIndex(([, f]: any) => f?.kinds?.[0] === 30301 && f['#p']);
		subjects[idx].next(event);
		await vi.waitFor(() => expect(boardStore.upsertBoardFromNostr).toHaveBeenCalled());
		expect(boardStore.upsertBoardFromNostr.mock.calls[0][0]).toMatchObject({
			id: 'shared-x',
			author: event.pubkey,
			maintainers: [me],
			tags: ['math'],
			repos: [{ coord: '30617:abc:repo' }]
		});
	});

	it('a board from an owner the user has not accepted is listed as an invitation, not stored', async () => {
		const n = integration();
		const boardStore = { upsertBoardFromNostr: vi.fn(), handleSharedBoardEvent: vi.fn() };
		n.subscribeToUpdates(makeBoard('board-own'), boardStore);

		vi.spyOn(BoardSharingOperations, 'isBoardAccepted').mockReturnValue(false);
		const event = finalizeEvent(
			{ kind: 30301, created_at: Math.floor(Date.now() / 1000), content: '', tags: [['d', 'spam-x'], ['title', 'Spam'], ['p', me]] },
			generateSecretKey()
		);
		const idx = vi.mocked(pool.subscription).mock.calls.findIndex(([, f]: any) => f?.kinds?.[0] === 30301 && f['#p']);
		subjects[idx].next(event);
		await vi.waitFor(() => expect(boardStore.handleSharedBoardEvent).toHaveBeenCalled());
		expect(boardStore.upsertBoardFromNostr).not.toHaveBeenCalled();
	});
});
