// Owner migration: a legacy board and its cards are republished in NIP-100 v2 on the owner's load.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { NostrEvent } from 'nostr-tools';
import { query } from '$lib/nostr/pool';
import { BoardStore } from './kanbanStore.svelte';
import { BoardStorage } from './boardstore/storage';
import { NostrIntegration } from './boardstore/nostr';
import { authStore } from './authStore.svelte';
import { Board } from '$lib/classes/BoardModel';
import { settingsStore } from './settingsStore.svelte';
import { tombstoneCard } from './boardstore/deletedCards';

const sm = vi.hoisted(() => ({ published: [] as any[], signer: '' }));

vi.mock('$lib/nostr/pool', async (orig) => ({ ...(await orig<any>()), query: vi.fn(async () => []) }));
vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({
		publishOrQueue: async (e: any) => {
			const signed = { ...e, pubkey: sm.signer, id: `v2-${sm.published.length}`, sig: 's' };
			sm.published.push(signed);
			return signed;
		}
	})
}));

// Storage whose keys are enumerable (BoardStorage.loadBoardIds() scans Object.keys(localStorage))
function createEnumerableStorage(): Storage {
	const target: Record<string, string> = {};
	const methods: any = {
		getItem: (k: string) => (Object.prototype.hasOwnProperty.call(target, k) ? target[k] : null),
		setItem: (k: string, v: string) => {
			target[k] = String(v);
		},
		removeItem: (k: string) => {
			delete target[k];
		},
		clear: () => Object.keys(target).forEach((k) => delete target[k]),
		key: (i: number) => Object.keys(target)[i] ?? null
	};
	return new Proxy(target, {
		get: (t, p: string) => (p in methods ? methods[p] : p === 'length' ? Object.keys(t).length : t[p])
	}) as unknown as Storage;
}

const OWNER = 'a'.repeat(64);
const M1 = 'b'.repeat(64);
const BOARD = 'board-mig';
const REF = `30301:${OWNER}:${BOARD}`;
const now = Math.floor(Date.now() / 1000);

const legacyBoardEvent: NostrEvent = {
	kind: 30301,
	pubkey: OWNER,
	id: 'legacy-board',
	sig: 's',
	created_at: now - 100,
	content: 'old description',
	tags: [['d', BOARD], ['title', 'Mig'], ['col', 'col-1', 'Todo', '0', ''], ['p', OWNER], ['p', M1]]
};

const legacyCard = (id: string, d: string, pubkey: string, created_at: number): NostrEvent => ({
	kind: 30302,
	pubkey,
	id,
	sig: 's',
	created_at,
	content: 'legacy body',
	tags: [['d', d], ['a', REF], ['title', d], ['s', 'col-1'], ['col_label', 'Todo'], ['rank', '0'], ['ts', String(created_at * 1000)]]
});

// the owner's c1, and a maintainer's c2 (newest version of c2 is the maintainer's legacy one)
const legacyCards = [
	legacyCard('l1', 'c1', OWNER, now - 90),
	legacyCard('l2', 'c2', OWNER, now - 95),
	legacyCard('l3', 'c2', M1, now - 80)
];

// v2 shapes: empty content, no self p tag, no col_label
const v2BoardEvent: NostrEvent = {
	...legacyBoardEvent,
	id: 'v2-board',
	content: '',
	tags: legacyBoardEvent.tags.filter((t) => !(t[0] === 'p' && t[1] === OWNER))
};
const v2Card = (id: string, d: string, created_at: number): NostrEvent => {
	const e = legacyCard(id, d, OWNER, created_at);
	return { ...e, content: '', tags: e.tags.filter((t) => t[0] !== 'col_label') };
};

function mockRelay(events: NostrEvent[]) {
	vi.mocked(query).mockImplementation(async (f: any) => events.filter((e) => f.kinds?.includes(e.kind)));
}

describe('BoardStore owner migration to NIP-100 v2', () => {
	let store: BoardStore;
	let nostr: NostrIntegration;
	const relaysPrivate = settingsStore.settings.relaysPrivate;

	function loginAs(pubkey: string) {
		sm.signer = pubkey;
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(pubkey);
		vi.spyOn(authStore, 'getPubkeySafe').mockReturnValue(pubkey);
	}

	function openLocalBoard() {
		const board = new Board({ id: BOARD, name: 'Mig', author: OWNER, maintainers: [M1], columns: [{ id: 'col-1', name: 'Todo', cards: [] }] });
		BoardStorage.saveBoard(board);
		(store as any).board = board;
		(store as any)._columnOrder = ['col-1'];
		(store as any).boardIds = BoardStorage.loadBoardIds();
	}

	/** Runs a load and waits for the card load plus every publish it started. */
	async function settle(load: () => unknown) {
		const cardLoad = vi.spyOn(store as any, 'loadCardsFromNostr');
		const batch = vi.spyOn(store, 'publishCardsBatch');
		const board = vi.spyOn(nostr, 'publishBoard');
		await load();
		await Promise.all(cardLoad.mock.results.map((r) => r.value));
		await Promise.all([...batch.mock.results, ...board.mock.results].map((r) => r.value));
		return { batch, board };
	}

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		const storage = createEnumerableStorage();
		vi.stubGlobal('window', { localStorage: storage });
		vi.stubGlobal('localStorage', storage);
		sm.published = [];
		// the board is private: migration needs a private relay to publish to
		settingsStore.settings.relaysPrivate = ['wss://private.test'];
		loginAs(OWNER);
		store = new BoardStore();
		nostr = new NostrIntegration();
		nostr.ready = true;
		(store as any).nostrIntegration = nostr;
		vi.spyOn(store, 'subscribeToNostrUpdates').mockImplementation(() => {});
		vi.spyOn(store, 'loadBoardFollowers').mockResolvedValue();
		openLocalBoard();
	});

	afterEach(() => {
		settingsStore.settings.relaysPrivate = relaysPrivate;
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('owner: legacy board is republished once in v2, then a second load publishes nothing', async () => {
		mockRelay([legacyBoardEvent, ...legacyCards]);

		const first = await settle(() => store.loadBoardsFromNostr());

		expect(first.board).toHaveBeenCalledTimes(1);
		expect(first.batch).toHaveBeenCalledTimes(1);
		expect([...first.batch.mock.calls[0][0]].sort()).toEqual(['c1', 'c2']);
		const v2 = [...sm.published];
		expect(v2.map((e) => e.kind).sort()).toEqual([30301, 30302, 30302]);
		expect(v2.find((e) => e.kind === 30301).content).toBe('');
		// every v2 card beats the legacy versions it replaces, including the maintainer's
		for (const e of v2.filter((e) => e.kind === 30302)) {
			expect(Number(e.tags.find((t: string[]) => t[0] === 'ts')[1])).toBeGreaterThan((now - 80) * 1000);
		}

		// the relay now holds the v2 events plus the stale legacy versions
		mockRelay([...v2, ...legacyCards]);
		sm.published = [];
		const second = await settle(() => store.loadBoardsFromNostr());

		expect((store as any).board.columns[0].cards.map((c: any) => c.id).sort()).toEqual(['c1', 'c2']);
		expect(second.board).not.toHaveBeenCalled();
		expect(second.batch).not.toHaveBeenCalled();
		expect(sm.published).toEqual([]);
	});

	it('owner: legacy cards alone trigger migration when the board event was not fetched', async () => {
		mockRelay(legacyCards);

		const { board, batch } = await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

		// the board event was not seen as legacy, so only the cards are republished
		expect(board).not.toHaveBeenCalled();
		expect([...batch.mock.calls[0][0]].sort()).toEqual(['c1', 'c2']);
	});

	it('owner: v2 board with one legacy card republishes only that card', async () => {
		mockRelay([v2BoardEvent, v2Card('v1', 'c1', now - 90), legacyCard('l2', 'c2', OWNER, now - 95)]);

		const { board, batch } = await settle(() => store.loadBoardsFromNostr());

		const c1 = (store as any).board.columns[0].cards.find((c: any) => c.id === 'c1');
		expect(c1.updatedAt).toBe(new Date((now - 90) * 1000).toISOString());
		expect(board).not.toHaveBeenCalled();
		expect(batch).toHaveBeenCalledTimes(1);
		expect(batch.mock.calls[0][0]).toEqual(['c2']);
		expect(sm.published.map((e) => e.tags.find((t: string[]) => t[0] === 'd')[1])).toEqual(['c2']);
	});

	describe('legacy column resolution by col_label', () => {
		beforeEach(() => {
			(store as any).board.addColumn({ id: 'col-2', name: 'Doing' });
			BoardStorage.saveBoard((store as any).board);
		});
		const withS = (e: NostrEvent, s: string, colLabel: string): NostrEvent => ({
			...e,
			tags: e.tags.map((t) => (t[0] === 's' ? ['s', s] : t[0] === 'col_label' ? ['col_label', colLabel] : t))
		});
		const columnOf = (id: string) => (store as any).board.findCardAndColumn(id)?.column.name;

		it("a legacy card whose s misses is placed by col_label and migrated with that column's name", async () => {
			mockRelay([withS(legacyCard('l1', 'c1', OWNER, now - 90), 'gone-id', 'Doing')]);

			const { batch } = await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

			expect(columnOf('c1')).toBe('Doing');
			expect(batch.mock.calls[0][0]).toEqual(['c1']);
			const e = sm.published.find((x) => x.kind === 30302);
			expect(e.tags.find((t: string[]) => t[0] === 's')[1]).toBe('Doing');
		});

		it('a legacy card whose s and col_label both miss is shown in the first column and not republished', async () => {
			mockRelay([withS(legacyCard('l1', 'c1', OWNER, now - 90), 'gone-id', 'Gone')]);

			const { batch } = await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

			expect(columnOf('c1')).toBe('Todo');
			expect(batch).not.toHaveBeenCalled();
			expect(sm.published).toEqual([]);
		});
	});

	it('a loaded card whose column cannot be resolved keeps its local column', async () => {
		const colB = (store as any).board.addColumn({ id: 'col-b', name: 'B' });
		const local = colB.addCard({ id: 'c1', heading: 'old' });
		local.updatedAt = new Date((now - 60) * 1000).toISOString();
		BoardStorage.saveBoard((store as any).board);
		const remote = v2Card('v1', 'c1', now - 30);
		mockRelay([{ ...remote, tags: remote.tags.map((t) => (t[0] === 's' ? ['s', 'Unknown'] : t[0] === 'title' ? ['title', 'new'] : t)) }]);

		await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

		const found = (store as any).board.findCardAndColumn('c1');
		expect(found.column.id).toBe('col-b');
		expect(found.card.heading).toBe('new');
	});

	it('owner: legacy board with v2 cards republishes only the board event', async () => {
		mockRelay([legacyBoardEvent, v2Card('v1', 'c1', now - 90)]);

		const { board, batch } = await settle(() => store.loadBoardsFromNostr());

		expect(board).toHaveBeenCalledTimes(1);
		expect(batch).not.toHaveBeenCalled();
		expect(sm.published.map((e) => e.kind)).toEqual([30301]);
	});

	it('maintainer: a legacy board is not migrated', async () => {
		loginAs(M1);
		mockRelay([legacyBoardEvent, ...legacyCards]);

		const { board, batch } = await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

		expect((store as any).board.columns[0].cards.map((c: any) => c.id).sort()).toEqual(['c1', 'c2']);
		expect(board).not.toHaveBeenCalled();
		expect(batch).not.toHaveBeenCalled();
		expect(sm.published).toEqual([]);
	});

	it('board switched away before the card load finished: nothing is migrated', async () => {
		mockRelay(legacyCards);
		const other = new Board({ id: 'other', name: 'Other', author: OWNER, columns: [] });

		const { board, batch } = await settle(() => {
			const p = store.loadBoard(BOARD, { skipLastAccessed: true });
			(store as any).board = other;
			return p;
		});

		expect(board).not.toHaveBeenCalled();
		expect(batch).not.toHaveBeenCalled();
	});

	it('a legacy winner that is tombstoned locally does not trigger migration', async () => {
		tombstoneCard(BOARD, 'c3');
		mockRelay([v2BoardEvent, v2Card('v1', 'c1', now - 90), legacyCard('l9', 'c3', OWNER, now - 50)]);

		const first = await settle(() => store.loadBoardsFromNostr());
		const c1 = (store as any).board.columns[0].cards.find((c: any) => c.id === 'c1');
		expect(c1).toBeDefined();
		const before = c1.updatedAt;

		const second = await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

		expect((store as any).board.columns[0].cards.map((c: any) => c.id)).toEqual(['c1']);
		for (const s of [first, second]) {
			expect(s.board).not.toHaveBeenCalled();
			expect(s.batch).not.toHaveBeenCalled();
		}
		expect((store as any).board.columns[0].cards[0].updatedAt).toBe(before);
		expect(sm.published).toEqual([]);
	});

	describe('card load applies tombstones to existing local cards', () => {
		const tombstone = (id: string, created_at: number): NostrEvent => {
			const e = v2Card(id, 'c1', created_at);
			return { ...e, pubkey: M1, tags: [...e.tags, ['archived', '1']] };
		};
		function withLocalC1(updatedAtSec: number) {
			const card = (store as any).board.columns[0].addCard({ id: 'c1', heading: 'c1' });
			card.updatedAt = new Date(updatedAtSec * 1000).toISOString();
			BoardStorage.saveBoard((store as any).board);
		}
		const ids = () => (store as any).board.columns.flatMap((c: any) => c.cards.map((x: any) => x.id));

		it("a maintainer's tombstone newer than the local card removes it", async () => {
			withLocalC1(now - 60);
			mockRelay([v2BoardEvent, v2Card('v1', 'c1', now - 90), tombstone('t1', now - 50)]);

			await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

			expect(ids()).toEqual([]);
			expect(BoardStorage.loadBoard(BOARD)?.findCardAndColumn('c1')).toBeNull();
			expect(sm.published).toEqual([]);
		});

		it('a tombstone older than the local card leaves it', async () => {
			withLocalC1(now - 60);
			mockRelay([v2BoardEvent, v2Card('v1', 'c1', now - 90), tombstone('t1', now - 70)]);

			await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));

			expect(ids()).toEqual(['c1']);
		});

		it('a background board loses the card the same way', () => {
			withLocalC1(now - 60);
			(store as any).board = new Board({ id: 'other', name: 'Other', author: OWNER, columns: [{ id: 'x', name: 'X', cards: [] }] });
			(store as any).boardIds = [BOARD, 'other'];

			store.upsertCardToBackgroundBoard(BOARD, { id: 'c1', heading: 'c1', archived: true, updatedAt: new Date((now - 50) * 1000).toISOString(), eventId: 't1' } as any);

			expect(BoardStorage.loadBoard(BOARD)?.findCardAndColumn('c1')).toBeNull();
		});
	});

	it('a legacy board with no target relays: no publish, card updatedAt unchanged', async () => {
		const mode = settingsStore.settings.privatePublishingMode;
		settingsStore.settings.privatePublishingMode = 'local-only';
		try {
			mockRelay([v2Card('v1', 'c1', now - 90)]);
			await settle(() => store.loadBoard(BOARD, { skipLastAccessed: true }));
			const before = (store as any).board.columns[0].cards[0].updatedAt;

			mockRelay([legacyBoardEvent, ...legacyCards]);
			const { board, batch } = await settle(() => store.loadBoardsFromNostr());

			expect(board).not.toHaveBeenCalled();
			expect(batch).not.toHaveBeenCalled();
			expect(sm.published).toEqual([]);
			const c1 = (store as any).board.columns[0].cards.find((c: any) => c.id === 'c1');
			expect(c1.updatedAt).not.toBe(undefined);
			// c1's legacy version (now - 90) equals the loaded v2 one, so only a migration bump would change it
			expect(c1.updatedAt).toBe(before);
		} finally {
			settingsStore.settings.privatePublishingMode = mode;
		}
	});
});
