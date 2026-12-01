import { describe, expect, it } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { BoardOperations } from '$lib/stores/boardstore/operations';
import { buildDropPayload } from './dropPayload';
import type { CardItem, Column } from './types';

// The store's uiData as Board.svelte receives it (columns_inner)
const storeColumns = (board: Board): Column[] =>
	board.columns.map((c) => ({ id: c.id, name: c.name, items: c.cards.map((k) => ({ id: k.id, name: k.heading })) }));
const items = (...ids: string[]): CardItem[] => ids.map((id) => ({ id, name: id }));
const where = (board: Board, cardId: string) => board.findCardAndColumn(cardId)?.column.id;
const sync = (board: Board, payload: Column[]) =>
	BoardOperations.syncBoardState(board, board.columns.map((c) => c.id), payload, { strategy: 'hard-fail' });

function makeBoard(): Board {
	return new Board({
		name: 'T',
		columns: [
			{ id: 'a', name: 'A', cards: [{ id: 'z', heading: 'Z' }, { id: 'x', heading: 'X' }] },
			{ id: 'b', name: 'B', cards: [{ id: 'y', heading: 'Y' }] },
			{ id: 'c', name: 'C', cards: [] }
		]
	});
}

describe('buildDropPayload', () => {
	it('keeps a card moved store-side in its new column when dropping into a third column', () => {
		const board = makeBoard();
		// moved A → B without a local drag (Inbox menu, remote editor, keyboard)
		board.moveCard('z', 'a', 'b');
		const payload = buildDropPayload(storeColumns(board), 'c', items('x'));
		sync(board, payload);
		expect(where(board, 'z')).toBe('b');
		expect(where(board, 'x')).toBe('c');
	});

	it('does not resurrect or send a card deleted store-side', () => {
		const board = makeBoard();
		board.findColumn('a')!.deleteCard('z');
		const payload = buildDropPayload(storeColumns(board), 'c', items('y'));
		expect(payload.flatMap((c) => c.items.map((i) => i.id))).not.toContain('z');
		expect(() => sync(board, payload)).not.toThrow();
		expect(where(board, 'z')).toBeUndefined();
		expect(where(board, 'y')).toBe('c');
	});

	it('drops ids the store does not know from the dropped items', () => {
		const board = makeBoard();
		board.findColumn('a')!.deleteCard('z');
		const payload = buildDropPayload(storeColumns(board), 'b', items('z', 'y'));
		expect(payload.find((c) => c.id === 'b')!.items.map((i) => i.id)).toEqual(['y']);
	});

	it('moves a card across columns when the target finalize comes first', () => {
		const board = makeBoard();
		sync(board, buildDropPayload(storeColumns(board), 'b', items('x', 'y')));
		expect(where(board, 'x')).toBe('b');
		sync(board, buildDropPayload(storeColumns(board), 'a', items('z')));
		expect(where(board, 'x')).toBe('b');
		expect(board.findColumn('b')!.cards.map((k) => k.id)).toEqual(['x', 'y']);
	});

	it('moves a card across columns when the source finalize comes first', () => {
		const board = makeBoard();
		const first = buildDropPayload(storeColumns(board), 'a', items('z'));
		sync(board, first);
		expect(where(board, 'x')).toBe('a'); // missing from the payload: kept, not lost
		sync(board, buildDropPayload(storeColumns(board), 'b', items('x', 'y')));
		expect(where(board, 'x')).toBe('b');
		expect(board.findColumn('a')!.cards.map((k) => k.id)).toEqual(['z']);
	});

	it('puts a placed Inbox item in the dropped column at the dropped position', () => {
		const board = makeBoard();
		// placeIssue appended the tracker card to B before the sync
		board.findColumn('b')!.addCard({ id: 'v', heading: 'V' });
		sync(board, buildDropPayload(storeColumns(board), 'b', items('v', 'y')));
		expect(board.findColumn('b')!.cards.map((k) => k.id)).toEqual(['v', 'y']);
	});

	it('keeps the store column order and lists every card once', () => {
		const board = makeBoard();
		const payload = buildDropPayload(storeColumns(board), 'c', items('z'));
		expect(payload.map((c) => c.id)).toEqual(['a', 'b', 'c']);
		expect(payload.map((c) => c.items.map((i) => i.id))).toEqual([['x'], ['y'], ['z']]);
	});
});
