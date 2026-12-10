import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { loadIssuesById, loadRepo, publishRole } from '$lib/nostr/gitIssues';
import { pasteHandler } from '$lib/paste/PasteHandler.js';
import { BoardOperations } from './boardstore/operations.js';
import { BoardStore } from './kanbanStore.svelte';
import { settingsStore } from './settingsStore.svelte.js';
import { authStore } from './authStore.svelte.js';
import { BoardStorage } from './boardstore/storage.js';
import { isCardTombstoned } from './boardstore/deletedCards.js';
import { ISSUE_BOARD_COLUMNS } from '$lib/classes/BoardModel';
import { trackerCardId } from '$lib/utils/nostrEvents';

vi.mock('$lib/nostr/gitIssues', () => ({ loadIssuesById: vi.fn(), loadRepo: vi.fn(), publishRole: vi.fn(), ISSUE: 1621 }));
const inbox = vi.hoisted(() => ({ repos: [] as any[] }));
vi.mock('./issueInbox.svelte', () => ({ issueInbox: inbox }));
const publishOrQueue = vi.fn(async (e: any) => ({ ...e, id: 'ev' }));
vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({ publishOrQueue })
}));

const EID = 'a'.repeat(64);
const issue = (over: object = {}) => ({
	issue: { id: EID, pubkey: 'p', subject: 'New', body: 'Body', labels: ['bug'], repo: '30617:p:kb', createdAt: 1, status: 'closed', kind: 1621, ...over },
	repo: { coord: '30617:p:kb', name: 'Kanban', relays: [], trusted: [] },
	statusKnown: true
});
const found = (over: object = {}, statusKnown = true) => new Map([[EID, { ...issue(over), statusKnown }]]);
const deferred = <T>() => {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
};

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
		vi.mocked(loadIssuesById).mockReset();
		vi.mocked(loadIssuesById).mockResolvedValue(new Map());
		inbox.repos = [];
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('createBoard takes columns and repos from the options, else the settings columns', () => {
		const repos = [{ coord: '30617:p:kb', relay: 'wss://r' }];
		store.createBoard('Issues', undefined, { columns: ISSUE_BOARD_COLUMNS, repos });
		const issues = (store as any).board;
		expect(issues.columns.map((c: any) => c.name)).toEqual(ISSUE_BOARD_COLUMNS);
		expect(issues.repos).toEqual(repos);
		store.createBoard('Lernen');
		const plain = (store as any).board;
		expect(plain.columns.map((c: any) => c.name)).toEqual(settingsStore.settings.defaultColumns);
		expect(plain.repos).toEqual([]);
	});

	it('loads a k=1621 card event into its column and skips a k=1 one', async () => {
		const board = (store as any).board;
		vi.spyOn((store as any).nostrIntegration, 'loadCardsForBoard').mockImplementation(async (_b: any, cb: any) => {
			cb({ id: 'l1', heading: 'Issue', columnId: colId, isTracker: true, tracked: { kind: 1621, eventId: EID } });
			cb({ id: 'l2', heading: 'Other', columnId: colId, isTracker: true });
			return { legacyCardIds: [] };
		});
		await (store as any).loadCardsFromNostr(board);
		expect(board.findCardAndColumn('l1')?.card.tracked?.eventId).toBe(EID);
		expect(board.findCardAndColumn('l2')).toBeNull();
	});

	it('refreshTrackedCards copies the issue locally without publishing or touching updatedAt', async () => {
		const save = vi.spyOn(BoardStorage, 'saveBoard');
		vi.mocked(loadIssuesById).mockResolvedValue(found() as any);
		await store.refreshTrackedCards();
		expect(card()).toMatchObject({ heading: 'New', content: 'Body', labels: ['bug'], updatedAt: '2020-01-01T00:00:00.000Z' });
		expect(card().tracked).toMatchObject({ status: 'closed', repoName: 'Kanban', repo: '30617:p:kb', unreachable: false });
		expect(store.uiData[0].items.find((i: any) => i.id === 't1')?.tracked?.status).toBe('closed');
		const saved = save.mock.calls.at(-1)![0] as any;
		expect(saved.findCardAndColumn('t1').card.tracked.status).toBe('closed');
		expect(publishOrQueue).not.toHaveBeenCalled();
	});

	it('marks the card unreachable when the query succeeds without the issue', async () => {
		await store.refreshTrackedCards();
		expect(card().heading).toBe('Old');
		expect(card().tracked.unreachable).toBe(true);
	});

	it('leaves the card untouched when the issue query fails', async () => {
		const before = card().tracked.unreachable;
		vi.mocked(loadIssuesById).mockRejectedValueOnce(new Error('boom'));
		await expect(store.refreshTrackedCards()).resolves.toBeUndefined();
		expect(card().tracked.unreachable).toBe(before);
		expect(card().tracked.unreachable).not.toBe(true);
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

	describe('setTrackedRole', () => {
		const ME = 'm'.repeat(64);
		const A = 'b'.repeat(64);
		const repo = { coord: '30617:p:kb', name: 'Kanban', relays: ['wss://git'], trusted: ['p', ME] };
		beforeEach(() => {
			card().update({ tracked: { ...card().tracked, repo: '30617:p:kb', maintainers: [] } });
			vi.mocked(loadRepo).mockReset().mockResolvedValue(repo);
			vi.mocked(publishRole).mockReset().mockResolvedValue(undefined);
		});

		it('a maintainer (by the fresh announcement) publishes the full list and the card copy follows', async () => {
			vi.mocked(authStore.getPubkey).mockReturnValue(ME);
			await store.setTrackedRole('t1', 'assignee', [A]);
			expect(publishRole).toHaveBeenCalledWith(EID, 'assignee', repo, [A]);
			expect(card().tracked.assignees).toEqual([A]);
			expect(card().tracked.maintainers).toEqual(repo.trusted);
			expect(publishOrQueue).not.toHaveBeenCalled();
		});

		it('refuses someone who is not a maintainer, and keeps the list when publishing fails', async () => {
			vi.mocked(authStore.getPubkey).mockReturnValue('stranger');
			await store.setTrackedRole('t1', 'assignee', [A]);
			expect(publishRole).not.toHaveBeenCalled();
			vi.mocked(authStore.getPubkey).mockReturnValue(ME);
			vi.mocked(publishRole).mockRejectedValueOnce(new Error('no relay'));
			await store.setTrackedRole('t1', 'assignee', [A]);
			expect(card().tracked.assignees).toBeUndefined();
		});

		it('author sets reviewers on own PR', async () => {
			card().update({ tracked: { ...card().tracked, kind: 1618, author: 'author' } });
			vi.mocked(authStore.getPubkey).mockReturnValue('author');
			await store.setTrackedRole('t1', 'reviewer', [A]);
			expect(publishRole).toHaveBeenCalledWith(EID, 'reviewer', repo, [A]);
			expect(card().tracked.reviewers).toEqual([A]);
		});

		it('stranger refused', async () => {
			card().update({ tracked: { ...card().tracked, kind: 1618, author: 'author' } });
			vi.mocked(authStore.getPubkey).mockReturnValue('stranger');
			await store.setTrackedRole('t1', 'reviewer', [A]);
			expect(publishRole).not.toHaveBeenCalled();
		});

		it('author cannot assign', async () => {
			card().update({ tracked: { ...card().tracked, kind: 1618, author: 'author' } });
			vi.mocked(authStore.getPubkey).mockReturnValue('author');
			await store.setTrackedRole('t1', 'assignee', [A]);
			expect(publishRole).not.toHaveBeenCalled();
		});

		it('no reviewers on an issue card', async () => {
			vi.mocked(authStore.getPubkey).mockReturnValue(ME);
			await store.setTrackedRole('t1', 'reviewer', [A]);
			expect(publishRole).not.toHaveBeenCalled();
		});
	});

	it('refreshTrackedCards(cardIds) loads only those cards', async () => {
		(store as any).board.findColumn(colId).addCard({ id: 't2', heading: 'Two', tracked: { kind: 1621, eventId: 'b'.repeat(64) } });
		await store.refreshTrackedCards(['t2']);
		expect(loadIssuesById).toHaveBeenCalledTimes(1);
		expect(vi.mocked(loadIssuesById).mock.calls[0][0]).toEqual(['b'.repeat(64)]);
	});

	it('keeps the previous status when the status query failed', async () => {
		card().tracked = { kind: 1621, eventId: EID, status: 'closed' };
		vi.mocked(loadIssuesById).mockResolvedValue(found({ status: 'open' }, false) as any);
		await store.refreshTrackedCards();
		expect(card().heading).toBe('New');
		expect(card().tracked.status).toBe('closed');
	});

	it('reads cards on one relay set with one call, passing the linked repos and their relays', async () => {
		const col = (store as any).board.findColumn(colId);
		col.addCard({ id: 't2', heading: 'Two', tracked: { kind: 1621, eventId: 'b'.repeat(64) } });
		col.addCard({ id: 't3', heading: 'Three', tracked: { kind: 1621, eventId: 'c'.repeat(64), relay: 'wss://x' } });
		inbox.repos = [{ coord: '30617:p:kb', name: 'Kanban', relays: ['wss://linked/'], trusted: ['p'] }];
		await store.refreshTrackedCards();
		const calls = vi.mocked(loadIssuesById).mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls.map((c) => c[0])).toEqual(expect.arrayContaining([[EID, 'b'.repeat(64)], ['c'.repeat(64)]]));
		for (const c of calls) {
			expect(c[1]).toContain('wss://linked/');
			expect(c[2]).toBe(inbox.repos);
		}
		expect(calls[0][3]).toBe(calls[1][3]); // one announcement cache per run
	});

	it('a later-started refresh wins and the current tracked fields survive the await', async () => {
		const first = deferred<any>();
		const second = deferred<any>();
		vi.mocked(loadIssuesById).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const a = store.refreshTrackedCards();
		const b = store.refreshTrackedCards();
		card().tracked = { ...card().tracked, relay: 'wss://new' }; // e.g. a card event arrived meanwhile
		second.resolve(found({ subject: 'Second', status: 'open' }));
		await b;
		first.resolve(found({ subject: 'First', status: 'closed' }));
		await a;
		expect(card().heading).toBe('Second');
		expect(card().tracked).toMatchObject({ status: 'open', relay: 'wss://new' });
	});

	it('a pasted heading or text does not change a tracker card', async () => {
		vi.spyOn(pasteHandler, 'handlePaste').mockResolvedValue({ success: true, type: 'text', cardUpdates: { heading: 'H', content: 'C' } } as any);
		const res = await store.handleCardPaste('t1', {} as any);
		expect(card()).toMatchObject({ heading: 'Old', content: 'old' });
		expect(res.success).toBe(false);
		expect(publishOrQueue).not.toHaveBeenCalled();
	});

	it('BoardOperations.updateCard strips the issue text of a tracker card for every caller', () => {
		const board = (store as any).board;
		expect(BoardOperations.updateCard(board, 't1', { heading: 'x', labels: ['y'] })).toBe(false);
		expect(BoardOperations.updateCard(board, 't1', { heading: 'x', color: 'c' })).toBe(true);
		expect(card()).toMatchObject({ heading: 'Old', labels: ['x'], color: 'c' });
	});

	it('duplicateCard refuses a tracker card', () => {
		const before = (store as any).board.columns.flatMap((c: any) => c.cards).length;
		expect(store.duplicateCard('t1')).toBe('');
		expect((store as any).board.columns.flatMap((c: any) => c.cards).length).toBe(before);
	});

	it('editCard returns early when the guard strips every field', () => {
		store.editCard('t1', { heading: 'x' });
		expect(card().updatedAt).toBe('2020-01-01T00:00:00.000Z');
		expect(publishOrQueue).not.toHaveBeenCalled();
	});

	describe('repo links and placeIssue', () => {
		const OWNER = 'a'.repeat(64);
		const OTHER = 'b'.repeat(64);
		const iss = (over: object = {}) => ({ id: 'c'.repeat(64), pubkey: 'p', subject: 'Bug', body: 'Text', labels: ['bug'], repo: '30617:p:kb', createdAt: 5, status: 'open' as const, kind: 1621, ...over });
		let publishCard: any;
		const cardIds = () => (store as any).board.columns.flatMap((c: any) => c.cards.map((k: any) => k.id));

		beforeEach(() => {
			publishCard = vi.fn(async () => {});
			(store as any).nostrIntegration = { publishCard, publishBoard: vi.fn(async () => 'ev') };
			(store as any).board.id = 'real-board'; // the demo board lets everybody edit
			(store as any).board.author = OWNER;
		});

		it('places an issue as a tracker card and publishes once; placing again keeps one card', () => {
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(OWNER);
			const board = (store as any).board;
			const id = store.placeIssue(iss() as any, colId, { coord: '30617:p:kb', name: 'Kanban', relays: ['wss://git.example'], trusted: [] });
			expect(id).toBe(trackerCardId(board.id, 'c'.repeat(64)));
			expect(board.findCardAndColumn(id).card).toMatchObject({ heading: 'Bug', content: 'Text', labels: ['bug'] });
			expect(board.findCardAndColumn(id).card.tracked).toMatchObject({ kind: 1621, eventId: 'c'.repeat(64), relay: 'wss://git.example', repoName: 'Kanban', status: 'open' });
			expect(publishCard).toHaveBeenCalledTimes(1);
			expect(store.placeIssue(iss() as any, colId)).toBe(id);
			expect(cardIds().filter((c: string) => c === id)).toHaveLength(1);
			expect(publishCard).toHaveBeenCalledTimes(1);
		});

		it('shows the card again when it is placed, deleted and placed again', async () => {
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(OWNER);
			const id = store.placeIssue(iss() as any, colId);
			await store.deleteCard(id);
			expect(cardIds()).not.toContain(id);
			store.placeIssue(iss() as any, colId);
			expect(cardIds()).toContain(id);
			// a card event arriving from the relay must not be dropped as deleted
			expect(isCardTombstoned((store as any).board.id, id)).toBe(false);
		});

		it('a card deleted here comes back when a newer version arrives, an older one stays out', async () => {
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(OWNER);
			const board = (store as any).board;
			const id = store.createCard(colId, 'Normal');
			await store.deleteCard(id);
			const at = (ms: number) => ({ id, heading: 'Back', columnId: colId, updatedAt: new Date(ms).toISOString(), updatedAtMs: ms });
			store.upsertCardFromNostr(at(Date.now() - 60_000) as any);
			expect(cardIds()).not.toContain(id);
			expect(isCardTombstoned(board.id, id)).toBe(true);
			store.upsertCardFromNostr(at(Date.now() + 60_000) as any);
			expect(cardIds()).toContain(id);
			expect(isCardTombstoned(board.id, id)).toBe(false);
		});

		it('refuses a viewer', () => {
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(OTHER);
			expect(store.placeIssue(iss() as any, colId)).toBe('');
			expect(publishCard).not.toHaveBeenCalled();
		});

		it('stores repo links for the owner and publishes the board; a maintainer is refused', () => {
			const link = { coord: '30617:p:kb', relay: 'wss://r' };
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(OWNER);
			store.updateCurrentBoardMeta({ repos: [link] });
			expect((store as any).board.repos).toEqual([link]);
			expect((store as any).nostrIntegration.publishBoard).toHaveBeenCalled();
			(store as any).board.maintainers = [OTHER];
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(OTHER);
			store.updateCurrentBoardMeta({ repos: [] });
			expect((store as any).board.repos).toEqual([link]);
		});

		it('takes the repo links over from a board event', () => {
			const board = (store as any).board;
			(store as any).boardIds = [...(store as any).boardIds, board.id];
			store.upsertBoardFromNostr({ id: board.id, name: board.name, author: board.author, repos: [{ coord: '30617:p:kb' }], updatedAt: new Date(Date.now() + 60_000).toISOString() } as any);
			expect(board.repos).toEqual([{ coord: '30617:p:kb' }]);
		});
	});
});
