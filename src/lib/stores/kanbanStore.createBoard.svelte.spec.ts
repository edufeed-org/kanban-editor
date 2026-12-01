import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { authStore } from './authStore.svelte.js';
import { BoardStorage } from './boardstore/storage.js';
import { boardToNostrEvent } from '../utils/nostrEvents.js';

vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({ publishOrQueue: async (e: any) => ({ ...e, id: 'ev' }) })
}));

describe('BoardStore.createBoard: repos option', () => {
	let store: BoardStore;
	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		vi.spyOn(authStore, 'currentUser', 'get').mockReturnValue(null);
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(null);
		store = new BoardStore();
	});
	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('carries the repos into the board event as repo tags', () => {
		const repos = [{ coord: `30617:${'a'.repeat(64)}:kb`, relay: 'wss://r.example' }, { coord: `30617:${'b'.repeat(64)}:x` }];
		const id = store.createBoard('Issues', undefined, { columns: ['Offen'], repos });
		const board = BoardStorage.loadBoard(id)!;
		expect(board.repos).toEqual(repos);
		expect(boardToNostrEvent(board).tags.filter((t) => t[0] === 'repo')).toEqual([
			['repo', repos[0].coord, 'wss://r.example'],
			['repo', repos[1].coord]
		]);
	});

	it('without options the board has no repos', () => {
		const id = store.createBoard('Lernen');
		expect(BoardStorage.loadBoard(id)!.repos).toEqual([]);
	});
});
