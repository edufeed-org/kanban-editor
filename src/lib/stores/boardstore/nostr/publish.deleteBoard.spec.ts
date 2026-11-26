// Board delete: a kind 5 for every card at the deleter's own address (they hold a version of each card).
import { describe, it, expect, vi } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { authStore } from '$lib/stores/authStore.svelte.js';
import { deleteBoard } from './publish';

vi.mock('$lib/nostr/pool', () => ({ query: vi.fn(async () => []) }));
const publishOrQueue = vi.fn();
vi.mock('$lib/stores/syncManager.svelte.js', () => ({ getSyncManager: () => ({ publishOrQueue }) }));

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

describe('deleteBoard', () => {
	it("deletes a card authored by someone else at the deleter's address", async () => {
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(ME);
		const board = new Board({ id: 'b1', name: 'B', author: ME, columns: [{ id: 'col', name: 'A', cards: [] }] });
		const card = board.columns[0].addCard({ id: 'c1', heading: 'H', author: OTHER });

		await deleteBoard(board);

		const aTags = publishOrQueue.mock.calls.flatMap(([e]) => e.tags.filter((t: string[]) => t[0] === 'a').map((t: string[]) => t[1]));
		expect(aTags).toContain(`30302:${ME}:${card.id}`);
		expect(aTags).not.toContain(`30302:${OTHER}:${card.id}`);
	});
});
