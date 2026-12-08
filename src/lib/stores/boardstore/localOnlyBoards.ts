import type { Board } from '../../classes/BoardModel.js';
import { settingsStore } from '../settingsStore.svelte.js';
import { BoardStorage } from './storage.js';

// Not "kanban-"-prefixed: BoardStorage.loadBoardIds would take it for a board
const KEY = 'local-only-boards-v1';

/**
 * Before private relays were removed, a 'private' board on an instance without a private
 * relay never left the device. Boards that never reached a relay (no eventId) are listed
 * once, at the first start after the upgrade, and stay local until their owner saves a
 * publish status. Boards created later are not listed.
 */
export function snapshotLocalOnlyBoards(): void {
	if (typeof localStorage === 'undefined' || localStorage.getItem(KEY) !== null) return;
	const ids = BoardStorage.loadBoardIds().filter((id) => {
		const board = BoardStorage.loadBoard(id);
		return board && board.publishState !== 'published' && !board.eventId;
	});
	localStorage.setItem(KEY, JSON.stringify(ids));
}

function read(): string[] {
	if (typeof localStorage === 'undefined') return [];
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '[]');
	} catch {
		return []; // shortcut: an unreadable list publishes everything, rewrite on error if this ever happens
	}
}

export function isLocalOnly(boardId: string | undefined): boolean {
	return !!boardId && read().includes(boardId);
}

export function clearLocalOnly(boardId: string): void {
	if (isLocalOnly(boardId)) localStorage.setItem(KEY, JSON.stringify(read().filter((id) => id !== boardId)));
}

/** Relays a board's events go to: none while the board is local-only. */
export function relaysFor(board: Pick<Board, 'id'>): string[] {
	return isLocalOnly(board.id) ? [] : settingsStore.settings.relaysPublic;
}
