import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { loadIssue } from '$lib/nostr/gitIssues';
import { BoardStore } from './kanbanStore.svelte';
import { authStore } from './authStore.svelte.js';
import { BoardStorage } from './boardstore/storage.js';

vi.mock('$lib/nostr/gitIssues', () => ({ loadIssue: vi.fn() }));
const publishOrQueue = vi.fn(async (e: any) => ({ ...e, id: 'ev' }));
vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({ publishOrQueue })
}));

const EID = 'a'.repeat(64);
const issue = (over: object = {}) => ({
	issue: { id: EID, pubkey: 'p', subject: 'New', body: 'Body', labels: ['bug'], repo: '30617:p:kb', createdAt: 1, status: 'closed', ...over },
	repo: { coord: '30617:p:kb', name: 'Kanban', relays: [], trusted: [] }
});

describe('BoardStore: tracker cards', () => {
	let store: BoardStore;
	let colId: string;
	const card = () => (store as any).board.findCardAndColumn('t1').card;

	beforeAll(async () => {
		await import('./kanbanStore.svelte');
	});

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		vi.spyOn(authStore, 'currentUser', 'get').mockReturnValue(null);
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(null);
		store = new BoardStore();
		colId = (store as any).board.columns[0].id;
		(store as any).board.findColumn(colId).addCard({
			id: 't1', heading: 'Old', content: 'old', labels: ['x'], updatedAt: '2020-01-01T00:00:00.000Z',
			tracked: { kind: 1621, eventId: EID }
		});
		publishOrQueue.mockClear();
		vi.mocked(loadIssue).mockReset();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('loads a k=1621 card event into its column and skips a k=1 one', async () => {
		const board = (store as any).board;
		vi.spyOn((store as any).nostrIntegration, 'loadCardsForBoard').mockImplementation(async (_b: any, cb: any) => {
			cb({ id: 'l1', heading: 'Issue', columnId: colId, isTracker: true, tracked: { kind: 1621, eventId: EID } });
			cb({ id: 'l2', heading: 'Other', columnId: colId, isTracker: true });
			return { legacyCardIds: [] };
		});
		vi.mocked(loadIssue).mockResolvedValue(null);
		await (store as any).loadCardsFromNostr(board);
		expect(board.findCardAndColumn('l1')?.card.tracked?.eventId).toBe(EID);
		expect(board.findCardAndColumn('l2')).toBeNull();
	});

	it('refreshTrackedCards copies the issue locally without publishing or touching updatedAt', async () => {
		const save = vi.spyOn(BoardStorage, 'saveBoard');
		vi.mocked(loadIssue).mockResolvedValue(issue() as any);
		await store.refreshTrackedCards();
		expect(card()).toMatchObject({ heading: 'New', content: 'Body', labels: ['bug'], updatedAt: '2020-01-01T00:00:00.000Z' });
		expect(card().tracked).toMatchObject({ status: 'closed', repoName: 'Kanban', repo: '30617:p:kb', unreachable: false });
		expect(store.uiData[0].items.find((i: any) => i.id === 't1')?.tracked?.status).toBe('closed');
		const saved = save.mock.calls.at(-1)![0] as any;
		expect(saved.findCardAndColumn('t1').card.tracked.status).toBe('closed');
		expect(publishOrQueue).not.toHaveBeenCalled();
	});

	it('marks the card unreachable when the issue is missing or loading rejects', async () => {
		vi.mocked(loadIssue).mockResolvedValueOnce(null);
		await store.refreshTrackedCards();
		expect(card().heading).toBe('Old');
		expect(card().tracked.unreachable).toBe(true);
		vi.mocked(loadIssue).mockRejectedValueOnce(new Error('boom'));
		await expect(store.refreshTrackedCards()).resolves.toBeUndefined();
		expect(card().tracked.unreachable).toBe(true);
	});

	it('editCard ignores heading, content and labels of a tracked card but applies color', () => {
		store.editCard('t1', { heading: 'x', content: 'y', labels: ['z'], color: 'c' });
		expect(card()).toMatchObject({ heading: 'Old', content: 'old', labels: ['x'], color: 'c' });
	});

	it('an equal-time card event keeps the local issue copy', () => {
		(store as any).board.findCardAndColumn('t1').card.tracked = { kind: 1621, eventId: EID, status: 'open', repoName: 'Kanban', unreachable: true };
		store.upsertCardFromNostr({
			id: 't1', heading: 'Untitled', columnId: colId, updatedAt: '2021-01-01T00:00:00.000Z',
			tracked: { kind: 1621, eventId: EID, relay: 'wss://r' }
		} as any);
		expect(card()).toMatchObject({ heading: 'Old', content: 'old', labels: ['x'] });
		expect(card().tracked).toMatchObject({ status: 'open', repoName: 'Kanban', unreachable: true, relay: 'wss://r' });
	});

	it('refreshTrackedCards(cardId) loads only that card', async () => {
		(store as any).board.findColumn(colId).addCard({ id: 't2', heading: 'Two', tracked: { kind: 1621, eventId: 'b'.repeat(64) } });
		vi.mocked(loadIssue).mockResolvedValue(null);
		await store.refreshTrackedCards('t2');
		expect(loadIssue).toHaveBeenCalledTimes(1);
		expect(loadIssue).toHaveBeenCalledWith('b'.repeat(64), []);
	});

	it('editCard returns early when the guard strips every field', () => {
		store.editCard('t1', { heading: 'x' });
		expect(card().updatedAt).toBe('2020-01-01T00:00:00.000Z');
		expect(publishOrQueue).not.toHaveBeenCalled();
	});
});
