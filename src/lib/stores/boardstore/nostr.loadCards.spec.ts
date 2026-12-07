// Initial card load: one version per d tag, newest maintainer version wins.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NostrEvent } from 'nostr-tools';
import { query } from '$lib/nostr/pool';
import { Board } from '$lib/classes/BoardModel';
import { foldCardEvents, visibleCardEvents } from '$lib/utils/nostrEvents';
import { NostrIntegration } from './nostr';

const OWNER = 'o'.repeat(64);
const M1 = 'm'.repeat(64);
const STRANGER = 's'.repeat(64);

// the real query() drops unsigned fixtures and dedups per pubkey+d in the event store
vi.mock('$lib/nostr/pool', () => ({ query: vi.fn() }));
vi.mock('./nostr/auth.js', () => ({
	getCurrentPubkeyOrNull: () => OWNER,
	hasCurrentPubkey: () => true
}));

const ev = (p: Partial<NostrEvent> & Pick<NostrEvent, 'pubkey' | 'id' | 'created_at' | 'tags'>): NostrEvent => ({
	kind: 30302,
	content: '',
	sig: 's',
	...p
});

beforeEach(() => {
	vi.restoreAllMocks();
});

describe('foldCardEvents', () => {
	it('keeps the newest version per d', () => {
		const old = ev({ pubkey: OWNER, id: 'a', created_at: 10, tags: [['d', 'c1'], ['ts', '10000']] });
		const neu = ev({ pubkey: M1, id: 'b', created_at: 20, tags: [['d', 'c1']] }); // no ts -> 20000
		const other = ev({ pubkey: M1, id: 'c', created_at: 5, tags: [['d', 'c2']] });
		expect(foldCardEvents([neu, old, other]).map((e) => e.id).sort()).toEqual(['b', 'c']);
		expect(foldCardEvents([old, neu, other]).map((e) => e.id).sort()).toEqual(['b', 'c']);
	});

	it('breaks ties with the lexicographically larger id', () => {
		const a = ev({ pubkey: OWNER, id: 'a', created_at: 10, tags: [['d', 'c1']] });
		const b = ev({ pubkey: M1, id: 'b', created_at: 10, tags: [['d', 'c1']] });
		expect(foldCardEvents([a, b]).map((e) => e.id)).toEqual(['b']);
		expect(foldCardEvents([b, a]).map((e) => e.id)).toEqual(['b']);
	});
});

describe('visibleCardEvents', () => {
	const card = (id: string, pubkey: string, d: string, created_at: number, extra: string[][] = []) =>
		ev({ id, pubkey, created_at, tags: [['d', d], ...extra] });
	const allowed = (pk: string) => pk === OWNER || pk === M1;

	it('filters authors before the fold, splits archived winners off, keeps only issue trackers', () => {
		const { visible, archived } = visibleCardEvents(
			[
				card('e1', OWNER, 'c1', 10),
				card('e2', M1, 'c1', 20),
				card('e3', STRANGER, 'c1', 30), // newest, but not allowed: must not shadow e2
				card('e4', OWNER, 'c2', 10),
				card('e5', M1, 'c2', 20, [['archived', '1']]),
				card('e6', OWNER, 'c3', 10, [['k', '30023']]),
				card('e7', OWNER, 'c4', 10, [['k', '1621'], ['e', 'f'.repeat(64)]])
			],
			allowed
		);
		expect(visible.map((e) => e.id)).toEqual(['e2', 'e7']);
		expect(archived.map((e) => e.id)).toEqual(['e5']);
	});

	it('treats a Kanbanstr ["binned"] winner as a tombstone', () => {
		const { visible, archived } = visibleCardEvents(
			[card('e1', OWNER, 'c1', 10), card('e2', M1, 'c1', 20, [['binned']])],
			allowed
		);
		expect(visible).toEqual([]);
		expect(archived.map((e) => e.id)).toEqual(['e2']);
	});
});

describe('NostrIntegration.loadCardsForBoard() folding', () => {
	it('newest maintainer version wins, non-maintainer and archived are dropped', async () => {
		const board = new Board({
			id: 'b1',
			name: 'b1',
			author: OWNER,
			maintainers: [M1],
			columns: [{ id: 'col-a', name: 'A', cards: [] }]
		});
		const ref = ['a', `30301:${OWNER}:b1`];
		const card = (id: string, pubkey: string, d: string, title: string, created_at: number, extra: string[][] = []) =>
			ev({ id, pubkey, created_at, tags: [['d', d], ref, ['title', title], ['s', 'A'], ...extra] });
		const events = [
			card('e1', OWNER, 'c1', 'old', 10),
			card('e2', M1, 'c1', 'new', 20),
			card('e3', STRANGER, 'c1', 'evil', 30),
			card('e4', M1, 'c2', 'gone', 20, [['archived', '1']])
		];
		vi.mocked(query).mockResolvedValue(events);
		const n = new NostrIntegration();
		(n as any).ready = true;

		const loaded: any[] = [];
		await n.loadCardsForBoard(board, (c) => (loaded.push(c), true));

		expect(loaded.map((c) => [c.id, c.archived])).toEqual([['c1', false], ['c2', true]]);
		expect(loaded[0].heading).toBe('new');
	});

	it("a maintainer's newer archived version hides the owner's live card", async () => {
		const board = new Board({ id: 'b1', name: 'b1', author: OWNER, maintainers: [M1], columns: [{ id: 'col-a', name: 'A', cards: [] }] });
		const tags = (extra: string[][] = []) => [['d', 'c1'], ['a', `30301:${OWNER}:b1`], ['title', 'T'], ['s', 'A'], ...extra];
		vi.mocked(query).mockResolvedValue([
			ev({ id: 'e1', pubkey: OWNER, created_at: 10, tags: tags() }),
			ev({ id: 'e2', pubkey: M1, created_at: 20, tags: tags([['archived', '1']]) })
		]);
		const n = new NostrIntegration();
		(n as any).ready = true;

		const onCardLoaded = vi.fn<(c: any) => boolean>(() => false);
		await n.loadCardsForBoard(board, onCardLoaded);

		// only the tombstone reaches the store, which removes an older local copy
		expect(onCardLoaded).toHaveBeenCalledTimes(1);
		expect(onCardLoaded.mock.calls[0][0]).toMatchObject({ id: 'c1', archived: true, eventId: 'e2' });
	});

	it("the owner's foreign-client edit (no ts, no own version on the relay) inherits from the local card", async () => {
		const board = new Board({ id: 'b1', name: 'b1', author: OWNER, columns: [{ id: 'col-a', name: 'A', cards: [
			{ id: 'c1', heading: 'old', color: 'red', author: 'orig', publishState: 'published' }
		] }] });
		vi.mocked(query).mockResolvedValue([
			ev({ id: 'e1', pubkey: OWNER, created_at: 10, tags: [['d', 'c1'], ['a', `30301:${OWNER}:b1`], ['title', 'new'], ['s', 'A']] })
		]);
		const n = new NostrIntegration();
		(n as any).ready = true;
		const onCardLoaded = vi.fn<(c: any) => boolean>(() => false);
		await n.loadCardsForBoard(board, onCardLoaded);
		expect(onCardLoaded.mock.calls[0][0]).toMatchObject({ heading: 'new', color: 'red', author: 'orig', publishState: 'published' });
	});

	describe('legacy card ids', () => {
		const board = () => new Board({ id: 'b1', name: 'b1', author: OWNER, maintainers: [M1], columns: [{ id: 'col-a', name: 'A', cards: [] }] });
		const legacy = (id: string, d: string, extra: string[][] = []) =>
			ev({ id, pubkey: OWNER, created_at: 10, content: 'body', tags: [['d', d], ['a', `30301:${OWNER}:b1`], ['title', d], ['s', 'A'], ['col_label', 'A'], ...extra] });
		const load = async (events: NostrEvent[], accept: (c: any) => boolean) => {
			vi.mocked(query).mockResolvedValue(events);
			const n = new NostrIntegration();
			(n as any).ready = true;
			return n.loadCardsForBoard(board(), accept);
		};

		it('archived and tracker winners that are legacy-shaped do not count', async () => {
			const r = await load([legacy('e1', 'c1', [['archived', '1']]), legacy('e2', 'c2', [['k', '30023']])], () => true);
			expect(r).toEqual({ legacyCardIds: [] });
		});

		it('only counts legacy winners the callback accepted', async () => {
			expect(await load([legacy('e1', 'c1')], () => false)).toEqual({ legacyCardIds: [] });
			expect(await load([legacy('e1', 'c1'), legacy('e2', 'c2'), ev({ id: 'e3', pubkey: OWNER, created_at: 10, tags: [['d', 'c3'], ['a', `30301:${OWNER}:b1`], ['s', 'A']] })], () => true)).toEqual({ legacyCardIds: ['c1', 'c2'] });
		});
	});
});


describe('card deletion timestamps are scoped and capped', () => {
	const boardX = () => new Board({ id: 'bx', name: 'X', author: OWNER, maintainers: [M1], columns: [{ id: 'col-a', name: 'A', cards: [] }] });
	const boardY = new Board({ id: 'by', name: 'Y', author: STRANGER, columns: [{ id: 'col-a', name: 'A', cards: [] }] });
	const cardOn = (boardId: string, owner: string, id: string, pubkey: string, ts: number, extra: string[][] = []) =>
		ev({ id, pubkey, created_at: Math.floor(ts / 1000), tags: [['d', 'c1'], ['a', `30301:${owner}:${boardId}`], ['s', 'A'], ['ts', String(ts)], ...extra] });
	const live = async (n: NostrIntegration, event: NostrEvent, board: Board) => {
		const store = { upsertCardFromNostr: vi.fn(), deleteCardFromNostr: vi.fn() };
		const { handleCardEvent } = await import('./nostr/handlers/card');
		await handleCardEvent(
			{ processedEvents: new Set(), cardDeletionTimestamps: (n as any).cardDeletionTimestamps, syncManager: { isMyEvent: () => false, clearMyEvent: () => {} } },
			event,
			board,
			store
		);
		return store.upsertCardFromNostr;
	};
	const loadTombstone = async (ts: number) => {
		vi.mocked(query).mockResolvedValue([cardOn('bx', OWNER, 't1', M1, ts, [['archived', '1']])]);
		const n = new NostrIntegration();
		(n as any).ready = true;
		await n.loadCardsForBoard(boardX(), () => false);
		return n;
	};

	it('a tombstone loaded on board X does not drop a later live event for the same card id on board Y', async () => {
		const n = await loadTombstone(Date.now() + 365 * 86_400_000);
		const upsert = await live(n, cardOn('by', STRANGER, 'y1', STRANGER, Date.now()), boardY);
		expect(upsert).toHaveBeenCalledTimes(1);
	});

	it('a tombstone one year ahead is stored at most 5 min ahead; a later legitimate update applies', async () => {
		vi.useFakeTimers();
		try {
			const n = await loadTombstone(Date.now() + 365 * 86_400_000);
			const stored = Math.max(...(n as any).cardDeletionTimestamps.values());
			expect(stored).toBeLessThanOrEqual(Date.now() + 5 * 60_000);

			vi.advanceTimersByTime(6 * 60_000);
			const upsert = await live(n, cardOn('bx', OWNER, 'x2', OWNER, Date.now()), boardX());
			expect(upsert).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('relay requests', () => {
	const integration = () => {
		const n = new NostrIntegration();
		(n as any).ready = true;
		return n;
	};

	it('own boards are requested without a time window (an old board must load on a new device)', async () => {
		vi.mocked(query).mockResolvedValue([]);
		await integration().loadBoardsFromNostr(new Board({ id: 'b', name: 'b' }), () => {});
		expect(query).toHaveBeenCalledWith({ kinds: [30301], authors: [OWNER] }, { requireRelay: true });
	});

	it('cards are paged back with until when the relay caps the reply', async () => {
		const board = new Board({ id: 'b1', name: 'b1', author: OWNER, columns: [{ id: 'col-a', name: 'A', cards: [] }] });
		const card = (i: number) =>
			ev({ id: `e${i}`, pubkey: OWNER, created_at: 1000 + i, tags: [['d', `c${i}`], ['a', `30301:${OWNER}:b1`], ['title', `t${i}`], ['s', 'A']] });
		const all = Array.from({ length: 150 }, (_, i) => card(i));
		// a relay that returns at most the 100 newest events at or before `until`
		vi.mocked(query).mockImplementation(async (f: any) =>
			all.filter((e) => f.until === undefined || e.created_at <= f.until).sort((a, b) => b.created_at - a.created_at).slice(0, 100)
		);
		const loaded: any[] = [];
		await integration().loadCardsForBoard(board, (c) => (loaded.push(c), true));
		expect(loaded).toHaveLength(150);
	});
});
