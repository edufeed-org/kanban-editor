import { describe, it, expect, vi, afterEach } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { publishSnapshot } from './publish';

const publishOrQueue = vi.fn();
vi.mock('$lib/stores/syncManager.svelte.js', () => ({ getSyncManager: () => ({ publishOrQueue }) }));

describe('publishSnapshot', () => {
	afterEach(() => vi.useRealTimers());

	it('gives each snapshot of a board its own d tag', async () => {
		vi.useFakeTimers();
		publishOrQueue.mockReset();
		const board = new Board({ id: 'b1', name: 'B', author: 'a'.repeat(64) });

		vi.setSystemTime(1_700_000_000_000);
		await publishSnapshot(board, 'one');
		vi.setSystemTime(1_700_000_005_000);
		await publishSnapshot(board, 'two');

		const ds = publishOrQueue.mock.calls.map(
			(c) => c[0].tags.find((t: string[]) => t[0] === 'd')?.[1]
		);
		expect(ds).toEqual(['b1:1700000000', 'b1:1700000005']);
		expect(ds[0]).toMatch(/^b1:\d+$/);
	});
});
