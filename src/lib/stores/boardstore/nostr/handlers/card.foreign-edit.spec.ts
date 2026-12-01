import { describe, expect, it, vi } from 'vitest';
import { handleCardEvent } from './card';

const ctx = () => ({
	processedEvents: new Set<string>(),
	cardDeletionTimestamps: new Map<string, number>(),
	syncManager: { isMyEvent: () => false, clearMyEvent: () => {} },
});
const board = (card: object) => ({
	id: 'board-1', author: 'owner', isMaintainer: () => true,
	findColumnByStatus: () => ({ id: 'col-1' }),
	findCardAndColumn: vi.fn(() => ({ card, column: { id: 'col-1' } })),
});
const evt = (tags: string[][]) => ({
	id: 'e2', kind: 30302, pubkey: 'maint', created_at: 2000, content: '',
	tags: [['d', 'card-1'], ['a', '30301:owner:board-1'], ['title', 'Edited'], ['s', 'To Do'], ...tags],
});
const local = { id: 'card-1', updatedAt: new Date(1_000_000).toISOString(), color: 'red', image: 'http://i', author: 'orig', publishState: 'published' };

describe('handleCardEvent foreign edit', () => {
	it('keeps local colour, image, author and state when the foreign version lacks them', async () => {
		const store = { upsertCardFromNostr: vi.fn(), upsertCardToBackgroundBoard: vi.fn() };
		await handleCardEvent(ctx(), evt([]), board(local) as any, store);
		expect(store.upsertCardFromNostr.mock.calls[0][0]).toMatchObject({
			heading: 'Edited', color: 'red', image: 'http://i', author: 'orig', publishState: 'published',
		});
	});
	it('an own version (ts) with cleared colour clears it', async () => {
		const store = { upsertCardFromNostr: vi.fn(), upsertCardToBackgroundBoard: vi.fn() };
		await handleCardEvent(ctx(), evt([['ts', '2000000']]), board(local) as any, store);
		expect(store.upsertCardFromNostr.mock.calls[0][0].color).toBeUndefined();
	});
	it('inherits from the stored card of a background board', async () => {
		const { BoardStorage } = await import('../../storage');
		const other = { findCardAndColumn: () => ({ card: local }), isMaintainer: () => true, author: 'owner', markAsChanged() {} };
		vi.spyOn(BoardStorage, 'loadBoard').mockReturnValue(other as any);
		vi.spyOn(BoardStorage, 'saveBoard').mockImplementation(() => {});
		const store = { upsertCardFromNostr: vi.fn(), upsertCardToBackgroundBoard: vi.fn() };
		const active = { ...board(local), id: 'active', findCardAndColumn: () => null };
		await handleCardEvent(ctx(), evt([]), active as any, store);
		expect(store.upsertCardToBackgroundBoard.mock.calls[0][1]).toMatchObject({
			color: 'red', image: 'http://i', author: 'orig', publishState: 'published',
		});
	});
	it('lets a git issue tracker card (k=1621 + e) through and refreshes it; other kinds stay out', async () => {
		const store = { upsertCardFromNostr: vi.fn(), upsertCardToBackgroundBoard: vi.fn(), refreshTrackedCards: vi.fn() };
		await handleCardEvent(ctx(), evt([['k', '1621'], ['e', 'a'.repeat(64)]]), board(local) as any, store);
		expect(store.upsertCardFromNostr.mock.calls[0][0].tracked).toMatchObject({ kind: 1621, eventId: 'a'.repeat(64) });
		expect(store.refreshTrackedCards).toHaveBeenCalled();
		const other = { upsertCardFromNostr: vi.fn(), upsertCardToBackgroundBoard: vi.fn(), refreshTrackedCards: vi.fn() };
		await handleCardEvent(ctx(), evt([['k', '1'], ['e', 'a'.repeat(64)]]), board(local) as any, other);
		expect(other.upsertCardFromNostr).not.toHaveBeenCalled();
	});
});
