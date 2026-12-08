import { describe, it, expect } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { BoardOperations } from './operations';

const OWNER = 'a'.repeat(64);
const STRANGER = 'b'.repeat(64);

describe('upsertBoardFromNostr: only the owner changes the open board', () => {
	it("a board event by someone else with the same d changes nothing (editors, key, name)", () => {
		const board = new Board({ id: 'board-1', name: 'Mein Board', author: OWNER, maintainers: ['c'.repeat(64)], publishState: 'encrypted', keyId: 'd'.repeat(64) });
		BoardOperations.upsertBoardFromNostr(board, {
			id: 'board-1',
			name: 'Gekapert',
			author: STRANGER,
			maintainers: [STRANGER],
			keyId: 'e'.repeat(64),
			columns: []
		} as any);
		expect(board.name).toBe('Mein Board');
		expect(board.maintainers).toEqual(['c'.repeat(64)]);
		expect(board.keyId).toBe('d'.repeat(64));
	});

	it("the owner's own update still applies, including a new board key", () => {
		const board = new Board({ id: 'board-1', name: 'Mein Board', author: OWNER, publishState: 'encrypted', keyId: 'd'.repeat(64) });
		BoardOperations.upsertBoardFromNostr(board, { id: 'board-1', name: 'Umbenannt', author: OWNER, maintainers: [], keyId: 'e'.repeat(64), columns: [] } as any);
		expect(board.name).toBe('Umbenannt');
		expect(board.keyId).toBe('e'.repeat(64));
	});
});
