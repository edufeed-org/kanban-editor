import { describe, expect, it, vi, beforeEach } from 'vitest';

import { handleDeletionEvent, type DeletionEventHandlerContext } from './deletion';

vi.mock('../../storage.js', () => {
	return {
		BoardStorage: {
			loadBoard: vi.fn(),
			deleteBoard: vi.fn(),
			saveBoard: vi.fn(),
		},
	};
});

vi.mock('../deletionEventsCache.js', () => {
	return {
		saveProcessedDeletions: vi.fn((set: Set<string>) => set),
	};
});

vi.mock('../commentCache.js', () => ({ saveCommentsToStorage: vi.fn() }));
vi.mock('../../../authStore.svelte.js', () => ({ authStore: { getPubkey: vi.fn(() => 'pubkey-target') } }));

import { saveProcessedDeletions } from '../deletionEventsCache.js';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { BoardStorage } from '../../storage.js';

function createCtx(): DeletionEventHandlerContext {
	return {
		processedEvents: new Set<string>(),
		processedDeletionEvents: new Set<string>(),
		cardDeletionTimestamps: new Map<string, number>(),
		boardDeletionTimestamps: new Map<string, number>(),
	};
}

function createBoardStoreMock(overrides?: {
	boardId?: string;
	findCardResult?: { card?: any; column?: any } | null;
}) {
	const boardId = overrides?.boardId ?? 'board-1';
	const card = overrides?.findCardResult?.card ?? { id: 'card-1', author: 'pubkey-target' };
	const column = overrides?.findCardResult?.column ?? { id: 'col-1' };

	return {
		data: {
			id: boardId,
			findCardAndColumn: vi.fn(() => overrides?.findCardResult ?? ({ card, column } as any)),
		},
		refreshBoardList: vi.fn(),
		switchToAnotherBoardAfterDeletion: vi.fn(),
		deleteCardFromNostr: vi.fn(),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe('handleDeletionEvent (Kind 5) authorization + safety', () => {
	it('skips board deletion when deletion pubkey != a-tag pubkey', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock();

		const deletionEvent = {
			id: 'del-1',
			kind: 5,
			pubkey: 'pubkey-attacker',
			created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30301:pubkey-target:board-123']],
		};

		await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

		expect((BoardStorage as any).loadBoard).not.toHaveBeenCalled();
		expect((BoardStorage as any).deleteBoard).not.toHaveBeenCalled();
		expect(boardStore.refreshBoardList).not.toHaveBeenCalled();
		expect(saveProcessedDeletions).not.toHaveBeenCalled();
	});

	it('skips board deletion when local board author mismatches a-tag author', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock({ boardId: 'board-123' });

		(BoardStorage as any).loadBoard.mockReturnValue({ id: 'board-123', author: 'pubkey-different' });

		const deletionEvent = {
			id: 'del-2',
			kind: 5,
			pubkey: 'pubkey-target',
			created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30301:pubkey-target:board-123']],
		};

		await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

		expect((BoardStorage as any).deleteBoard).not.toHaveBeenCalled();
		expect(boardStore.refreshBoardList).not.toHaveBeenCalled();
		expect(saveProcessedDeletions).not.toHaveBeenCalled();
	});

	it('deletes local board when pubkey matches and author matches', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock({ boardId: 'board-123' });

		(BoardStorage as any).loadBoard.mockReturnValue({ id: 'board-123', author: 'pubkey-target' });

		const deletionEvent = {
			id: 'del-3',
			kind: 5,
			pubkey: 'pubkey-target',
			created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30301:pubkey-target:board-123']],
		};

		await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

		expect((BoardStorage as any).deleteBoard).toHaveBeenCalledWith('board-123');
		expect(boardStore.refreshBoardList).toHaveBeenCalled();
		expect(saveProcessedDeletions).toHaveBeenCalledTimes(1);
	});

	it('skips card deletion when deletion pubkey != a-tag pubkey', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock({
			findCardResult: { card: { id: 'card-123', author: 'pubkey-target' }, column: { id: 'col-1' } },
		});

		const deletionEvent = {
			id: 'del-4',
			kind: 5,
			pubkey: 'pubkey-attacker',
			created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30302:pubkey-target:card-123']],
		};

		await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

		expect(boardStore.deleteCardFromNostr).not.toHaveBeenCalled();
		expect(saveProcessedDeletions).not.toHaveBeenCalled();
	});

	it('skips card deletion when card.author mismatches a-tag author', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock({
			findCardResult: { card: { id: 'card-123', author: 'pubkey-different' }, column: { id: 'col-1' } },
		});

		const deletionEvent = {
			id: 'del-5',
			kind: 5,
			pubkey: 'pubkey-target',
			created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30302:pubkey-target:card-123']],
		};

		await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

		expect(boardStore.deleteCardFromNostr).not.toHaveBeenCalled();
		expect(saveProcessedDeletions).not.toHaveBeenCalled();
	});

		it('persists deletion id when board is not local but deletion timestamp is tracked (anti-resurrection)', async () => {
			const ctx = createCtx();
			const boardStore = createBoardStoreMock({ boardId: 'board-999' });

			(BoardStorage as any).loadBoard.mockReturnValue(null);

			const deletionEvent = {
				id: 'del-6',
				kind: 5,
				pubkey: 'pubkey-target',
				created_at: Math.floor(Date.now() / 1000),
				tags: [['a', '30301:pubkey-target:board-999']],
			};

			await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

			// Tombstone should be applied even if board isn't in localStorage
			expect((BoardStorage as any).deleteBoard).toHaveBeenCalledWith('board-999');
			expect(saveProcessedDeletions).toHaveBeenCalledTimes(1);
		});

	it('does not tombstone an unknown board for a deletion signed by someone else', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock({ boardId: 'board-1' });
		(BoardStorage as any).loadBoard.mockReturnValue(null);

		await handleDeletionEvent(ctx as any, {
			id: 'del-stranger', kind: 5, pubkey: 'pubkey-stranger', created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30301:pubkey-stranger:board-victim']],
		} as any, boardStore as any);

		expect((BoardStorage as any).deleteBoard).not.toHaveBeenCalled();
	});

	it('keeps a card that was edited after the deletion (NIP-09 removes one signer\'s version)', async () => {
		const ctx = createCtx();
		const boardStore = createBoardStoreMock({
			findCardResult: { card: { id: 'card-123', author: 'pubkey-target', updatedAt: new Date().toISOString() }, column: { id: 'col-1' } },
		});
		const deletionEvent = {
			id: 'del-old',
			kind: 5,
			pubkey: 'pubkey-target',
			created_at: Math.floor(Date.now() / 1000) - 3600,
			tags: [['a', '30302:pubkey-target:card-123']],
		};

		await handleDeletionEvent(ctx as any, deletionEvent as any, boardStore as any);

		expect(boardStore.deleteCardFromNostr).not.toHaveBeenCalled();
	});

	it('does not mark a card deletion processed when the card is on another board, so a replay applies it', async () => {
		const ctx = createCtx();
		const deletionEvent = {
			id: 'del-7',
			kind: 5,
			pubkey: 'pubkey-target',
			created_at: Math.floor(Date.now() / 1000),
			tags: [['a', '30302:pubkey-target:card-1']],
		};
		const otherBoard = createBoardStoreMock();
		otherBoard.data.findCardAndColumn = vi.fn(() => null as any);

		await handleDeletionEvent(ctx as any, deletionEvent as any, otherBoard as any);
		expect(ctx.processedEvents.has('del-7')).toBe(false);

		const boardWithCard = createBoardStoreMock();
		await handleDeletionEvent(ctx as any, deletionEvent as any, boardWithCard as any);
		expect(boardWithCard.deleteCardFromNostr).toHaveBeenCalledWith('card-1');
		expect(ctx.processedEvents.has('del-7')).toBe(true);
	});

	it('removes a comment referenced by e tag only when signed by the comment author', async () => {
		const comments = [
			{ id: 'c1', eventId: 'ev-1', author: 'alice', text: 'a' },
			{ id: 'c2', eventId: 'ev-2', author: 'bob', text: 'b' },
		];
		const card = { id: 'card-1', comments };
		const boardStore: any = {
			data: { id: 'board-1', columns: [{ id: 'col-1', cards: [card] }] },
			applyRemoteChange: vi.fn(),
		};
		const del = (id: string, pubkey: string, eventId: string) => ({
			id,
			kind: 5,
			pubkey,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['e', eventId]],
		});

		// bob may not delete alice's comment
		await handleDeletionEvent(createCtx() as any, del('del-8', 'bob', 'ev-1') as any, boardStore);
		expect(card.comments).toHaveLength(2);

		await handleDeletionEvent(createCtx() as any, del('del-9', 'alice', 'ev-1') as any, boardStore);
		expect(card.comments.map((c: any) => c.id)).toEqual(['c2']);
		expect(boardStore.applyRemoteChange).toHaveBeenCalled();
		expect(saveProcessedDeletions).toHaveBeenCalledTimes(1);
	});
});
