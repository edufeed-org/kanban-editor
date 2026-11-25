import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { BoardRole } from '../types/sharing.js';

describe('BoardStore.applyColumnOrderPatchFromNostr() - column meta patches', () => {
	let store: BoardStore;

	beforeEach(() => {
		// Minimaler SSR/Config Guard: verhindert noisy fetch Fehler aus optionalen Init-Pfaden
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));

		localStorage.clear();
		store = new BoardStore();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('applies name patch without order', () => {
		const boardId = store.getCurrentBoardId();
		const board = (store as any).board;
		const col = board.columns[0];

		const ok = store.applyColumnOrderPatchFromNostr({
			boardId,
			columnOrder: [],
			columnUpdates: [{ id: col.id, namePresent: true, colorPresent: false, name: 'Renamed' }],
			eventTimeMs: 1000,
		});

		expect(ok).toBe(true);
		expect(col.name).toBe('Renamed');
	});

	it('no-ops when patch has no effective changes but advances LWW timestamp', () => {
		const boardId = store.getCurrentBoardId();
		const board = (store as any).board;
		const col = board.columns[0];

		store.applyColumnOrderPatchFromNostr({
			boardId,
			columnOrder: [],
			columnUpdates: [{ id: col.id, namePresent: true, colorPresent: false, name: 'Renamed' }],
			eventTimeMs: 1000,
		});

		const ok2 = store.applyColumnOrderPatchFromNostr({
			boardId,
			columnOrder: [],
			columnUpdates: [{ id: col.id, namePresent: true, colorPresent: false, name: 'Renamed' }],
			eventTimeMs: 2000,
		});

		expect(ok2).toBe(false);
		expect((store as any).lastColumnOrderPatchAtMs).toBe(2000);
	});
});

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

	it('owner rename republishes every card in the column', () => {
		const col = board.columns[0];
		col.addCard({ heading: 'a' });
		col.addCard({ heading: 'b' });
		const batch = vi.spyOn(store, 'publishCardsBatch').mockResolvedValue(undefined);

		store.updateColumn(col.id, { name: 'New' });

		expect(batch).toHaveBeenCalledWith(col.cards.map((c: any) => c.id));
	});

	it('queues a live card with an unknown column and places it once the column arrives', () => {
		store.upsertCardFromNostr({ id: 'late-card', heading: 'L', columnId: 'Later' } as any);
		expect(board.findCardAndColumn('late-card')).toBeNull();

		store.applyColumnOrderPatchFromNostr({
			boardId: store.getCurrentBoardId(),
			columnOrder: [],
			columnUpdates: [{ id: 'col-later', namePresent: true, colorPresent: false, name: 'Later' }],
			eventTimeMs: 1000,
		});

		expect(board.findCardAndColumn('late-card')?.column.id).toBe('col-later');
	});
});
