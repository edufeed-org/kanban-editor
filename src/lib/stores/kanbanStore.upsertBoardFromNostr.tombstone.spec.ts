import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { tombstoneBoard, isBoardTombstoned } from './boardstore/deletedBoards';
import { query } from '$lib/nostr/pool';

vi.mock('$lib/nostr/pool', async (orig) => ({ ...(await orig<any>()), query: vi.fn(async () => []) }));

describe('BoardStore.upsertBoardFromNostr() tombstone guard', () => {
	let store: BoardStore;

	beforeEach(() => {
		// Mock fetch für config.json Laden
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));

		localStorage.clear();
		store = new BoardStore();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('erstellt kein lokales Board neu, wenn die ID tombstoned ist (anti-resurrection)', () => {
		const resurrectId = 'board-tombstoned-1';

		// Simuliere: Board war in der Liste (stale boardIds), wurde aber gelöscht
		tombstoneBoard(resurrectId);
		(store as any).boardIds = [resurrectId];

		store.upsertBoardFromNostr({
			id: resurrectId,
			name: 'Should Not Resurrect',
			columns: [],
			author: 'pubkey-owner',
		} as any);

		expect(localStorage.getItem(`kanban-${resurrectId}`)).toBeNull();
		expect((store as any).boardIds.includes(resurrectId)).toBe(true);
	});

	describe('revalidateSharedBoardTombstone()', () => {
		const author = 'a'.repeat(64);
		const boardEvent = { kind: 30301, pubkey: author, created_at: 100, tags: [['d', 'board-x']], content: '' };
		const mockRelay = (deletionAt?: number) =>
			vi.mocked(query).mockImplementation(async (f: any) => {
				if (f.kinds[0] === 30301) return [boardEvent] as any;
				if (f.kinds[0] === 5 && deletionAt)
					return [{ kind: 5, pubkey: author, created_at: deletionAt, tags: [['a', `30301:${author}:board-x`]], content: '' }] as any;
				return [];
			});

		beforeEach(() => {
			(store as any).nostrIntegration = { ready: true };
			tombstoneBoard('board-x');
		});

		it('deleted board stays deleted after revalidation (kind 5 newer than board)', async () => {
			mockRelay(200);
			await expect((store as any).revalidateSharedBoardTombstone('board-x', author)).resolves.toBe('still-deleted');
			expect(isBoardTombstoned('board-x')).toBe(true);
		});

		it('stale tombstone is cleared when the board is newer than any deletion', async () => {
			mockRelay();
			await expect((store as any).revalidateSharedBoardTombstone('board-x', author)).resolves.toBe('recovered');
			expect(isBoardTombstoned('board-x')).toBe(false);
		});
	});
});
