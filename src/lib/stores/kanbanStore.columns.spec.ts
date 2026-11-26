import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { BoardRole } from '../types/sharing.js';
import { Column } from '$lib/classes/BoardModel';

const sm = vi.hoisted(() => ({ published: [] as any[] }));
vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({
		publishOrQueue: async (e: any) => {
			const signed = { ...e, id: `ev-${sm.published.length}` };
			sm.published.push(signed);
			return signed;
		}
	})
}));
const tag = (e: any, name: string) => e.tags.find((t: string[]) => t[0] === name)?.[1];

describe('BoardStore column names (NIP-100: s carries the name)', () => {
	let store: BoardStore;
	let board: any;

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		store = new BoardStore();
		vi.spyOn(store, 'getCurrentUserRole').mockReturnValue(BoardRole.OWNER);
		vi.spyOn(store as any, 'publishBoardAsync').mockResolvedValue(undefined);
		board = (store as any).board;
		board.columns[0].update({ name: 'To Do' });
		board.columns[1].update({ name: 'Doing' });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('createColumn rejects a duplicate name (case-insensitive, trimmed)', () => {
		expect(() => store.createColumn(' to do ', undefined, { publish: false })).toThrow('Column name already exists');
	});

	it('updateColumn rejects another column\'s name but allows its own', () => {
		expect(() => store.updateColumn(board.columns[1].id, { name: 'TO DO' })).toThrow('Column name already exists');
		expect(() => store.updateColumn(board.columns[0].id, { name: 'TO DO' })).not.toThrow();
	});

	it('owner rename republishes every card in the column with a fresh ts and the new name', async () => {
		const col = board.columns[0];
		const old = '2025-01-01T00:00:00.000Z';
		col.addCard({ heading: 'a', updatedAt: old });
		col.addCard({ heading: 'b', updatedAt: old });
		(store as any).nostrIntegration.ready = true;
		sm.published = [];
		const batch = vi.spyOn(store, 'publishCardsBatch');

		store.updateColumn(col.id, { name: 'New' });
		await Promise.all(batch.mock.results.map((r) => r.value));

		expect(batch).toHaveBeenCalledWith(col.cards.map((c: any) => c.id));
		const cards = sm.published.filter((e) => e.kind === 30302);
		expect(cards.map((e) => tag(e, 'd')).sort()).toEqual(col.cards.map((c: any) => c.id).sort());
		for (const e of cards) {
			expect(tag(e, 's')).toBe('New');
			expect(Number(tag(e, 'ts'))).toBeGreaterThan(new Date(old).getTime());
		}
	});

	it('queues a live card with an unknown column and places it once the column arrives', () => {
		store.upsertCardFromNostr({ id: 'late-card', heading: 'L', columnId: 'Later' } as any);
		expect(board.findCardAndColumn('late-card')).toBeNull();

		(store as any).boardIds = [...(store as any).boardIds, board.id];
		store.upsertBoardFromNostr({
			id: board.id,
			name: board.name,
			author: board.author,
			columns: [...board.columns.map((c: any) => ({ id: c.id, name: c.name })), { id: 'col-later', name: 'Later' }],
			updatedAt: Date.now() + 60_000,
		} as any);

		expect(board.findCardAndColumn('late-card')?.column.id).toBe('col-later');
	});

	it('a queued card is only ever placed on the board its event belongs to', () => {
		const later = (b: any) => ({
			id: b.id,
			name: b.name,
			author: b.author,
			columns: [...b.columns.map((c: any) => ({ id: c.id, name: c.name })), { id: `later-${b.id}`, name: 'Later' }],
			updatedAt: Date.now() + 60_000,
		}) as any;
		const xId = board.id;
		(store as any).boardIds = [...(store as any).boardIds, xId];
		(store as any).triggerUpdate({ publish: false });
		store.upsertCardFromNostr({ id: 'late-card', heading: 'L', columnId: 'Later', boardRef: `30301:pk:${xId}` } as any);

		store.createBoard('Y');
		const y = (store as any).board;
		expect(y.id).not.toBe(xId);
		store.upsertBoardFromNostr(later(y));
		expect(y.findCardAndColumn('late-card')).toBeNull();

		// back on X (server env has no localStorage, so loadBoard cannot restore it)
		(store as any).board = board;
		store.upsertBoardFromNostr(later(board));
		expect(board.findCardAndColumn('late-card')?.column.id).toBe(`later-${xId}`);
	});
});

describe('BoardStore column edits are owner-only', () => {
	let store: BoardStore;
	let board: any;
	let publishBoard: any;

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		store = new BoardStore();
		vi.spyOn(store, 'getCurrentUserRole').mockReturnValue(BoardRole.EDITOR);
		publishBoard = vi.spyOn(store as any, 'publishBoardAsync').mockResolvedValue(undefined);
		board = (store as any).board;
		board.id = 'shared-board'; // not the demo board, which allows everything
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('a maintainer cannot create, rename, delete or reorder columns, and nothing is published', () => {
		const before = board.columns.map((c: any) => `${c.id}:${c.name}`);
		const ids = board.columns.map((c: any) => c.id);
		const publishCard = vi.spyOn((store as any).nostrIntegration, 'publishCard').mockResolvedValue(undefined);

		expect(store.createColumn('New')).toBe('');
		store.updateColumn(ids[0], { name: 'Renamed' });
		store.deleteColumn(ids[0]);
		store.reorderColumns([...ids].reverse());

		expect(board.columns.map((c: any) => `${c.id}:${c.name}`)).toEqual(before);
		expect(publishBoard).not.toHaveBeenCalled();
		expect(publishCard).not.toHaveBeenCalled();
	});

	it('a maintainer card move survives a stale/different column order: card moves, order stays, no board event', async () => {
		vi.useFakeTimers();
		const [colA, colB] = board.columns;
		const card = colA.addCard({ heading: 'Move me' });
		const publishCard = vi.spyOn((store as any).nostrIntegration, 'publishCard').mockResolvedValue(undefined);
		const orderBefore = [...(store as any)._columnOrder];

		const ui = (store as any).uiData.map((c: any) => ({ ...c, items: [...c.items] }));
		const a = ui.find((c: any) => c.id === colA.id);
		const b = ui.find((c: any) => c.id === colB.id);
		const moved = a.items.find((i: any) => i.id === card.id);
		a.items = a.items.filter((i: any) => i.id !== card.id);
		b.items = [...b.items, moved];
		ui.reverse();

		expect(store.syncBoardState(ui)).toBe(true);
		await vi.advanceTimersByTimeAsync(700);
		vi.useRealTimers();

		expect(board.findCardAndColumn(card.id)?.column.id).toBe(colB.id);
		expect((store as any)._columnOrder).toEqual(orderBefore);
		expect(board.columns.map((c: any) => c.id)).toEqual(orderBefore);
		expect(publishCard).toHaveBeenCalledWith(board, card.id);
		expect(publishBoard).not.toHaveBeenCalled();
	});
});

describe('BoardStore duplicate column names (pre-v2 boards)', () => {
	let store: BoardStore;
	let board: any;

	function setColumns(names: string[]) {
		board.columns = names.map((name, i) => new Column({ id: `col-${i}`, name, cards: [] }));
		(store as any)._columnOrder = board.columns.map((c: any) => c.id);
	}

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		store = new BoardStore();
		board = (store as any).board;
		board.id = 'dup-board';
		(store as any).nostrIntegration.ready = true;
		sm.published = [];
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('owner publish makes names unique first and republishes the renamed column cards', async () => {
		vi.spyOn(store, 'getCurrentUserRole').mockReturnValue(BoardRole.OWNER);
		const publishBoard = vi.spyOn((store as any).nostrIntegration, 'publishBoard').mockResolvedValue(null);
		setColumns(['A', 'A', 'a ']);
		const old = '2025-01-01T00:00:00.000Z';
		const moved = board.columns[1].addCard({ heading: 'in second A', updatedAt: old });
		board.columns[0].addCard({ heading: 'in first A', updatedAt: old });
		const batch = vi.spyOn(store, 'publishCardsBatch');

		await (store as any).publishBoardAsync();
		await Promise.all(batch.mock.results.map((r) => r.value));

		expect(board.columns.map((c: any) => c.name)).toEqual(['A', 'A 2', 'a 3']);
		expect(publishBoard).toHaveBeenCalledTimes(1);
		const cards = sm.published.filter((e) => e.kind === 30302);
		expect(cards.map((e) => tag(e, 'd'))).toEqual([moved.id]);
		expect(tag(cards[0], 's')).toBe('A 2');
		expect(Number(tag(cards[0], 'ts'))).toBeGreaterThan(new Date(old).getTime());
	});

	it('a maintainer on a board with duplicate names writes the column id to s', async () => {
		vi.spyOn(store, 'getCurrentUserRole').mockReturnValue(BoardRole.EDITOR);
		setColumns(['A', 'A', 'B']);
		const inSecond = board.columns[1].addCard({ heading: 'x' });
		const inB = board.columns[2].addCard({ heading: 'y' });

		await (store as any).nostrIntegration.publishCard(board, inSecond.id);
		await (store as any).nostrIntegration.publishCard(board, inB.id);

		expect(sm.published.map((e) => tag(e, 's'))).toEqual(['col-1', 'B']);
	});

	it('create and rename store trimmed names', () => {
		vi.spyOn(store, 'getCurrentUserRole').mockReturnValue(BoardRole.OWNER);
		vi.spyOn(store as any, 'publishBoardAsync').mockResolvedValue(undefined);
		setColumns(['A']);

		const id = store.createColumn('  New  ', undefined, { publish: false });
		expect(board.findColumn(id).name).toBe('New');
		store.updateColumn(id, { name: ' Renamed ' });
		expect(board.findColumn(id).name).toBe('Renamed');
	});
});
