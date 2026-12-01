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

	it('leaves the issue text and labels of a tracker card out of the snapshot', async () => {
		publishOrQueue.mockReset();
		const board = new Board({ id: 'b1', name: 'B', author: 'a'.repeat(64) });
		const col = board.addColumn({ name: 'To Do' });
		col.addCard({ id: 't', heading: 'Bug', content: 'SECRET BODY', labels: ['third-party'], tracked: { kind: 1621, eventId: 'e'.repeat(64), relay: 'wss://r', repo: '30617:p:kb', repoName: 'K', status: 'closed' } });
		col.addCard({ id: 'n', heading: 'Normal', content: 'own text', labels: ['mine'] });
		await publishSnapshot(board, 'one');
		const cards = JSON.parse(publishOrQueue.mock.calls[0][0].content).columns[0].cards;
		expect(cards[0]).toMatchObject({ heading: 'Bug', content: '', tracked: { kind: 1621, eventId: 'e'.repeat(64), relay: 'wss://r' } });
		expect(cards[0].labels).toBeUndefined();
		expect(Object.keys(cards[0].tracked)).toEqual(['kind', 'eventId', 'relay']);
		expect(cards[1]).toMatchObject({ content: 'own text', labels: ['mine'] });
	});
});
