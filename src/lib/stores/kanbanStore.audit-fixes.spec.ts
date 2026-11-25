import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { BoardStorage } from './boardstore/storage';
import { tombstoneBoard, isBoardTombstoned } from './boardstore/deletedBoards';
import { authStore } from './authStore.svelte';
import { Board } from '$lib/classes/BoardModel';
import { pasteHandler } from '$lib/paste/PasteHandler';

vi.mock('$lib/nostr/pool', async (orig) => ({ ...(await orig<any>()), query: vi.fn(async () => []) }));

// Storage whose keys are enumerable (BoardStorage.loadBoardIds() scans Object.keys(localStorage))
function createEnumerableStorage(): Storage {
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
	const target: Record<string, string> = {};
	return new Proxy(target, {
		get: (t, p: string) => (p in methods ? methods[p] : p === 'length' ? Object.keys(t).length : t[p])
	}) as unknown as Storage;
}

const OWNER = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function makeBoard(id: string, author: string, maintainers: string[] = []) {
	return new Board({
		id,
		name: `Board ${id}`,
		author,
		maintainers,
		columns: [
			{ id: `${id}-col-1`, name: 'Todo', cards: [{ id: `${id}-card-1`, heading: 'Keep me' }] },
			{ id: `${id}-col-2`, name: 'Done', cards: [] }
		]
	});
}

describe('BoardStore audit fixes (2026-11)', () => {
	let store: BoardStore;
	let nostr: { publishBoard: any; publishCard: any; deleteBoard: any; deleteComment: any };

	function openBoard(board: Board) {
		BoardStorage.saveBoard(board);
		(store as any).board = board;
		(store as any)._columnOrder = board.columns.map((c) => c.id);
		(store as any).boardIds = BoardStorage.loadBoardIds();
	}

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		vi.stubGlobal('window', {});
		vi.stubGlobal('localStorage', createEnumerableStorage());
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(OWNER);
		store = new BoardStore();
		nostr = {
			publishBoard: vi.fn(async () => 'event-id'),
			publishCard: vi.fn(async () => {}),
			deleteBoard: vi.fn(),
			deleteComment: vi.fn(async () => {})
		};
		(store as any).nostrIntegration = nostr;
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('#1 board event for a stored, NOT open board keeps its cards', () => {
		openBoard(makeBoard('board-open-1', OWNER));
		BoardStorage.saveBoard(makeBoard('board-bg-1', OWNER));
		(store as any).boardIds = BoardStorage.loadBoardIds();

		store.upsertBoardFromNostr({
			id: 'board-bg-1',
			name: 'Renamed remotely',
			author: OWNER,
			columns: [
				{ id: 'board-bg-1-col-1', name: 'Todo (renamed)' },
				{ id: 'board-bg-1-col-2', name: 'Done' }
			]
		} as any);

		const stored = BoardStorage.loadBoard('board-bg-1')!;
		expect(stored.name).toBe('Renamed remotely');
		expect(stored.columns[0].name).toBe('Todo (renamed)');
		expect(stored.findCardAndColumn('board-bg-1-card-1')?.column.id).toBe('board-bg-1-col-1');
		// open board untouched
		expect((store as any).board.id).toBe('board-open-1');
	});

	it('#2 re-importing a deleted board clears its tombstone and persists it', () => {
		const board = makeBoard('board-deleted-1', OWNER);
		tombstoneBoard(board.id);

		store.saveImportedBoard(board);

		expect(isBoardTombstoned(board.id)).toBe(false);
		expect(BoardStorage.loadBoard(board.id)?.name).toBe(board.name);
	});

	it('#2 restoring a backup with a deleted board clears its tombstone', () => {
		const board = makeBoard('board-deleted-2', OWNER);
		tombstoneBoard(board.id);

		const result = store.restoreAllBoardsFromBackup(
			JSON.stringify({ boards: [board.getContextData(true)] })
		);

		expect(result.success).toBe(true);
		expect(isBoardTombstoned(board.id)).toBe(false);
		expect(BoardStorage.loadBoardIds()).toContain(board.id);
	});

	it('#3 syncBoardState applies immediately and debounces only publishing', () => {
		vi.useFakeTimers();
		const board = makeBoard('board-dnd-1', OWNER);
		board.findColumn('board-dnd-1-col-1')!.addCard({ id: 'board-dnd-1-card-2', heading: 'Two' });
		openBoard(board);

		const ui = store.uiData;
		const moved = [
			{ ...ui[0], items: [ui[0].items[1], ui[0].items[0]] },
			ui[1]
		];
		expect(store.syncBoardState(moved)).toBe(true);

		// applied synchronously
		expect(store.uiData[0].items.map((i) => i.id)).toEqual(['board-dnd-1-card-2', 'board-dnd-1-card-1']);
		expect(nostr.publishCard).not.toHaveBeenCalled();

		vi.advanceTimersByTime(600);
		expect(nostr.publishCard).toHaveBeenCalled();
		// column order unchanged → no board publish
		expect(nostr.publishBoard).not.toHaveBeenCalled();
	});

	it('#4 publishBoardAndGetEventId returns null for non-owners', async () => {
		openBoard(makeBoard('board-foreign-1', OTHER, [OWNER]));
		await expect(store.publishBoardAndGetEventId()).resolves.toBeNull();
		expect(nostr.publishBoard).not.toHaveBeenCalled();
	});

	it('#6 deleteBoard checks the role on the TARGET board (editor of open board cannot delete it, owner of other can)', () => {
		const mine = makeBoard('board-mine-1', OWNER);
		const foreign = makeBoard('board-foreign-2', OTHER, [OWNER]);
		BoardStorage.saveBoard(mine);
		BoardStorage.saveBoard(foreign);

		// Open board is owned by me, target is foreign (I am only editor) → denied
		openBoard(mine);
		expect(store.deleteBoard('board-foreign-2')).toBe(false);
		expect(BoardStorage.loadBoard('board-foreign-2')).not.toBeNull();

		// Open board is foreign (editor only), target is mine → allowed
		openBoard(foreign);
		expect(store.deleteBoard('board-mine-1')).toBe(true);
		expect(BoardStorage.loadBoard('board-mine-1')).toBeNull();
	});

	it('#7 card edits publish only the card, board-level changes publish the board', () => {
		openBoard(makeBoard('board-pub-1', OWNER));

		store.editCard('board-pub-1-card-1', { heading: 'Edited' });
		expect(nostr.publishCard).toHaveBeenCalledTimes(1);
		expect(nostr.publishBoard).not.toHaveBeenCalled();

		store.createColumn('New column');
		expect(nostr.publishBoard).toHaveBeenCalledTimes(1);

		store.updateCurrentBoardMeta({ name: 'Renamed' });
		expect(nostr.publishBoard).toHaveBeenCalledTimes(2);
	});

	it('#5 column paste publishes the new card (not the board) and requires create permission', async () => {
		vi.spyOn(pasteHandler, 'handlePaste').mockResolvedValue({
			success: true,
			type: 'text',
			cardUpdates: { heading: 'Pasted', content: 'body' }
		} as any);

		openBoard(makeBoard('board-paste-1', OWNER));
		const res = await store.handleColumnPaste('board-paste-1-col-1', null);
		expect(res.success).toBe(true);
		expect(nostr.publishCard).toHaveBeenCalledWith(expect.anything(), res.cardId);
		expect(nostr.publishBoard).not.toHaveBeenCalled();

		// Viewer (neither owner nor maintainer) is denied
		openBoard(makeBoard('board-paste-2', OTHER));
		const denied = await store.handleColumnPaste('board-paste-2-col-1', null);
		expect(denied.success).toBe(false);
		expect((store as any).board.findColumn('board-paste-2-col-1').cards).toHaveLength(1);
	});

	it('deleteComment publishes a kind-5 deletion only for own published comments', () => {
		const board = makeBoard('board-c-1', OWNER);
		const card = board.columns[0].cards[0];
		card.comments = [
			{ id: 'c-mine', text: 'mine', author: OWNER, createdAt: new Date().toISOString(), eventId: 'ev-mine' } as any,
			{ id: 'c-other', text: 'other', author: OTHER, createdAt: new Date().toISOString(), eventId: 'ev-other' } as any
		];
		openBoard(board);
		(nostr as any).deleteComment = vi.fn(async () => {});

		store.deleteComment(card.id, 'c-other');
		expect((nostr as any).deleteComment).not.toHaveBeenCalled();

		store.deleteComment(card.id, 'c-mine');
		expect((nostr as any).deleteComment).toHaveBeenCalledTimes(1);
		expect((nostr as any).deleteComment.mock.calls[0][0].eventId).toBe('ev-mine');
	});

	it('deleteCard publishes an archived tombstone with a fresh ts; never a kind 5 for the card', async () => {
		const board = makeBoard('board-del-1', OWNER, [OTHER]);
		board.columns[0].addCard({ id: 'mine', heading: 'Mine', author: OWNER, updatedAt: '2020-01-01T00:00:00.000Z' });
		const foreign = board.columns[0].cards[0];
		foreign.update({ author: OTHER, updatedAt: '2020-01-01T00:00:00.000Z' });
		openBoard(board);
		vi.spyOn(store as any, 'getCurrentUserPubkey').mockReturnValue(OWNER);
		const seen: Array<{ present: boolean; updatedAt?: string }> = [];
		nostr.publishCard.mockImplementation(async (b: Board, id: string) => {
			seen.push({ present: !!b.findCardAndColumn(id), updatedAt: b.findCardAndColumn(id)?.card.updatedAt });
		});

		await store.deleteCard(foreign.id);

		expect(nostr.publishCard).toHaveBeenCalledWith(board, foreign.id, { archived: true });
		expect(seen[0].present).toBe(true);
		expect(Date.parse(seen[0].updatedAt!)).toBeGreaterThan(Date.parse('2020-01-01T00:00:00.000Z'));
		expect(nostr.deleteComment).not.toHaveBeenCalled();
		expect(board.findCardAndColumn(foreign.id)).toBeNull();

		board.columns[0].addCard({ id: 'own', heading: 'Own', author: OWNER });
		board.findCardAndColumn('own')!.card.addComment('hi', OWNER);
		board.findCardAndColumn('own')!.card.comments[0].eventId = 'ev-c';
		await store.deleteCard('own');

		expect(nostr.publishCard).toHaveBeenLastCalledWith(board, 'own', { archived: true });
		// only the tombstone is published for the card (no kind 5); own comments are still deleted
		expect(nostr.publishCard).toHaveBeenCalledTimes(2);
		expect(nostr.deleteComment).toHaveBeenCalledTimes(1);
		expect(board.findCardAndColumn('own')).toBeNull();
	});
});
