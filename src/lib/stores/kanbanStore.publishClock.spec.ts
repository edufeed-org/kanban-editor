// Live defect: two board publishes in one second shared created_at; the relay kept the first (second column missing).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { BoardRole } from '../types/sharing.js';
import { authStore } from './authStore.svelte.js';
import { isCardTombstoned } from './boardstore/deletedCards.js';
import { cancelPending } from './boardstore/nostr/publishClock.js';

const sm = vi.hoisted(() => ({ published: [] as any[], query: null as any }));
vi.mock('$lib/nostr/pool', async (orig) => {
	const { vi: v } = await import('vitest');
	sm.query = v.fn(async (): Promise<any[]> => []);
	return { ...(await orig<any>()), query: (...a: any[]) => sm.query(...a) };
});
vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({
		publishOrQueue: async (e: any) => {
			const signed = { ...e, tags: e.tags.map((t: string[]) => [...t]), id: `ev-${sm.published.length}` };
			sm.published.push(signed);
			return signed;
		}
	})
}));
vi.mock('./boardstore/nostr/publishClock.js', async (orig) => {
	const m = await orig<any>();
	return { ...m, cancelPending: vi.fn(m.cancelPending) };
});
const tag = (e: any, name: string) => e.tags.find((t: string[]) => t[0] === name)?.[1];
const T0 = Date.parse('2026-03-01T12:00:00.100Z');
const HEX = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

describe('BoardStore: one publish per address per second', () => {
	let store: BoardStore;
	let board: any;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(T0);
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		store = new BoardStore();
		vi.spyOn(store, 'getCurrentUserRole').mockReturnValue(BoardRole.OWNER);
		board = (store as any).board;
		(store as any).nostrIntegration.ready = true;
		sm.published = [];
		sm.query.mockReset().mockResolvedValue([]);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('two column adds in one second: increasing created_at, the last board event has both columns', async () => {
		store.createColumn('Alpha');
		store.createColumn('Beta');
		await vi.advanceTimersByTimeAsync(1500);

		const boards = sm.published.filter((e) => e.kind === 30301);
		expect(boards.length).toBeGreaterThanOrEqual(2);
		for (let i = 1; i < boards.length; i++) expect(boards[i].created_at).toBeGreaterThan(boards[i - 1].created_at);
		const cols = boards.at(-1).tags.filter((t: string[]) => t[0] === 'col').map((t: string[]) => t[2]);
		expect(cols).toEqual(expect.arrayContaining(['Alpha', 'Beta']));
		expect(boards.at(-1).created_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
	});

	it('two edits of one card in one second: increasing created_at, last has both edits, ts = real updatedAt', async () => {
		const card = board.columns[0].addCard({ heading: 'H' });
		store.editCard(card.id, { heading: 'H2' });
		vi.advanceTimersByTime(300);
		store.editCard(card.id, { content: 'body' });
		await vi.advanceTimersByTimeAsync(1500);

		const cards = sm.published.filter((e) => e.kind === 30302 && tag(e, 'd') === card.id);
		expect(cards).toHaveLength(2);
		expect(cards[1].created_at).toBeGreaterThan(cards[0].created_at);
		expect(cards[1].created_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
		expect(tag(cards[1], 'title')).toBe('H2');
		expect(tag(cards[1], 'description')).toBe('body');
		expect(Number(tag(cards[0], 'ts'))).toBe(T0);
		expect(Number(tag(cards[1], 'ts'))).toBe(new Date(card.updatedAt).getTime());
		expect(Number(tag(cards[1], 'ts'))).toBe(T0 + 300);
	});

	it('deleteBoard cancels deferred board and card publishes: nothing but the kind 5s goes out afterwards', async () => {
		const card = board.columns[0].addCard({ heading: 'H' });
		store.editCard(card.id, { heading: 'H1' }); // immediate
		store.editCard(card.id, { heading: 'H2' }); // deferred
		store.createColumn('Alpha'); // board: immediate
		store.createColumn('Beta'); // board: deferred
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(null);
		board.author = undefined; // unsigned test board: signer and author checks pass
		const before = sm.published.length;
		await (store as any).nostrIntegration.deleteBoard(board);
		await vi.advanceTimersByTimeAsync(2000);
		const after = sm.published.slice(before);
		expect(after.some((e) => e.kind === 5)).toBe(true);
		expect(after.filter((e) => e.kind === 30301 || e.kind === 30302)).toEqual([]);
	});

	it('deleteBoard as the owner (author = signer hex): cancels both addresses, nothing but kind 5s goes out afterwards', async () => {
		vi.spyOn(authStore, 'getPubkeySafe').mockReturnValue(HEX);
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(HEX);
		board.author = HEX;
		const card = board.columns[0].addCard({ heading: 'H' });
		store.editCard(card.id, { heading: 'H1' }); // immediate
		store.editCard(card.id, { heading: 'H2' }); // deferred
		store.createColumn('Alpha'); // board: immediate
		store.createColumn('Beta'); // board: deferred
		vi.mocked(cancelPending).mockClear();
		const before = sm.published.length;
		await (store as any).nostrIntegration.deleteBoard(board);
		await vi.advanceTimersByTimeAsync(2000);

		expect(cancelPending).toHaveBeenCalledWith(`30301:${HEX}:${board.id}`);
		expect(cancelPending).toHaveBeenCalledWith(`30302:${HEX}:${card.id}`);
		const after = sm.published.slice(before);
		expect(after.some((e) => e.kind === 5)).toBe(true);
		expect(after.filter((e) => e.kind === 30301 || e.kind === 30302)).toEqual([]);
	});

	it('deleteBoard when the signer is not the owner: no remote delete and nothing is cancelled', async () => {
		vi.spyOn(authStore, 'getPubkeySafe').mockReturnValue(HEX);
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(HEX);
		board.author = OTHER;
		board.columns[0].addCard({ heading: 'H' });
		vi.mocked(cancelPending).mockClear();
		const before = sm.published.length;
		await (store as any).nostrIntegration.deleteBoard(board);
		await vi.advanceTimersByTimeAsync(2000);

		expect(cancelPending).not.toHaveBeenCalled();
		expect(sm.published.slice(before).filter((e) => e.kind === 5)).toEqual([]);
	});

	it('deleteCard: local tombstone and removal happen before the timers advance; one tombstone event goes out', async () => {
		const card = board.columns[0].addCard({ heading: 'H' });
		store.editCard(card.id, { heading: 'H1' }); // immediate
		const done = store.deleteCard(card.id); // publish deferred
		await Promise.resolve();
		await Promise.resolve();
		expect(board.findCardAndColumn(card.id)).toBeNull();
		expect(isCardTombstoned(board.id, card.id)).toBe(true);
		const n = sm.published.filter((e) => e.kind === 30302).length;
		await vi.advanceTimersByTimeAsync(1500);
		await done;
		const cards = sm.published.filter((e) => e.kind === 30302);
		expect(cards).toHaveLength(n + 1);
		const t = cards.at(-1).tags;
		expect(t).toContainEqual(['archived', '1']);
		expect(t).toContainEqual(['binned']);
	});

	describe('recover deferred publishes a previous page never sent', () => {
		const KEY = 'nostr-pending-publishes-v1';
		const nowSec = () => Math.floor(Date.now() / 1000);
		const store_ = (records: Record<string, unknown>) => localStorage.setItem(KEY, JSON.stringify(records));
		const tpl = (kind: number, tags: string[][]) => ({ kind, created_at: nowSec() - 5, tags, content: '' });

		let k = 0;
		beforeEach(() => {
			vi.setSystemTime(T0 + 60_000 * ++k); // the demo board id repeats across tests: keep its publish clock clear
			vi.spyOn(authStore, 'getPubkeySafe').mockReturnValue(HEX);
			vi.spyOn(authStore, 'getPubkey').mockReturnValue(HEX);
			board.author = HEX;
		});

		it('publishes the current user\'s records from current state, a deleted card from its stored tombstone, and clears them; other pubkeys stay', async () => {
			const live = board.columns[0].addCard({ heading: 'Now' });
			const boardRef = `30301:${HEX}:${board.id}`;
			const otherAddr = `30302:${OTHER}:x1`;
			const tombstoneTags = [['d', 'gone'], ['a', boardRef], ['title', 'Gone'], ['s', 'x'], ['rank', '0'], ['ts', '1234'], ['archived', '1'], ['binned']];
			store_({
				[`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id], ['title', 'stale']]), after: 0 },
				[`30302:${HEX}:${live.id}`]: { template: tpl(30302, [['d', live.id], ['a', boardRef], ['title', 'Stale']]), after: 0 },
				[`30302:${HEX}:gone`]: { template: tpl(30302, tombstoneTags), after: 0 },
				[otherAddr]: { template: tpl(30302, [['d', 'x1']]), after: 0 }
			});

			await store.recoverPendingPublishes();
			await vi.advanceTimersByTimeAsync(1500);

			const b = sm.published.filter((e) => e.kind === 30301);
			expect(b).toHaveLength(1);
			expect(tag(b[0], 'title')).toBe(board.name); // current state, not 'stale'
			const liveEv = sm.published.find((e) => e.kind === 30302 && tag(e, 'd') === live.id);
			expect(tag(liveEv, 'title')).toBe('Now');
			const gone = sm.published.find((e) => e.kind === 30302 && tag(e, 'd') === 'gone');
			expect(gone.tags).toEqual(tombstoneTags); // stored template, ts tag kept
			for (const e of [b[0], liveEv, gone]) expect(e.created_at).toBe(nowSec() - 1); // fresh: the second recovery ran in
			expect(sm.published.some((e) => tag(e, 'd') === 'x1')).toBe(false);
			expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ [otherAddr]: expect.anything() });
		});

		it('a record whose stamp is already this second waits for the next second (no tie on the relay)', async () => {
			store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after: nowSec() } });
			void store.recoverPendingPublishes();
			await Promise.resolve();
			expect(sm.published).toHaveLength(0);
			await vi.advanceTimersByTimeAsync(1000);
			const b = sm.published.filter((e) => e.kind === 30301);
			expect(b).toHaveLength(1);
			expect(b[0].created_at).toBe(nowSec()); // after + 1
			expect(localStorage.getItem(KEY)).toBeNull();
		});

		// C1: a record can be days old; what was published (or deleted) since, here or elsewhere, must win
		describe('the relay decides before a record is published', () => {
			const relayEv = (kind: number, d: string, created_at: number, tags: string[][] = []) =>
				({ kind, pubkey: HEX, created_at, tags: [['d', d], ...tags], content: '', id: `r-${kind}-${d}`, sig: 's' });

			it('relay holds a newer version of the address: nothing published, record gone', async () => {
				const after = nowSec() - 10;
				store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after } });
				sm.query.mockResolvedValueOnce([relayEv(30301, board.id, after + 5)]);
				await store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				expect(sm.published).toHaveLength(0);
				expect(localStorage.getItem(KEY)).toBeNull();
				expect(sm.query).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ requireRelay: true }));
			});

			it('relay holds only the version of our last publish: published from current state, record gone', async () => {
				const after = nowSec() - 10;
				const live = board.columns[0].addCard({ heading: 'Now' });
				store_({ [`30302:${HEX}:${live.id}`]: { template: tpl(30302, [['d', live.id], ['a', `30301:${HEX}:${board.id}`]]), after } });
				sm.query.mockResolvedValueOnce([relayEv(30302, live.id, after)]);
				await store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				expect(sm.published.filter((e) => tag(e, 'd') === live.id)).toHaveLength(1);
				expect(localStorage.getItem(KEY)).toBeNull();
			});

			it('relay not reached: nothing published, every record kept for the next start', async () => {
				const records = { [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after: 1 } };
				store_(records);
				sm.query.mockRejectedValueOnce(new Error('no relay'));
				await store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				expect(sm.published).toHaveLength(0);
				expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(records);
			});

			it('a newer kind 5 of ours for the board drops the board record and its card records', async () => {
				const after = nowSec() - 10;
				const live = board.columns[0].addCard({ heading: 'Now' });
				const boardAddr = `30301:${HEX}:${board.id}`;
				store_({
					[boardAddr]: { template: tpl(30301, [['d', board.id]]), after },
					[`30302:${HEX}:${live.id}`]: { template: tpl(30302, [['d', live.id], ['a', boardAddr]]), after }
				});
				sm.query.mockResolvedValueOnce([{ kind: 5, pubkey: HEX, created_at: after + 1, tags: [['a', boardAddr]], content: '', id: 'k5', sig: 's' }]);
				await store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				expect(sm.published).toHaveLength(0);
				expect(localStorage.getItem(KEY)).toBeNull();
			});

			it('an older kind 5 does not drop the record', async () => {
				const after = nowSec() - 10;
				const boardAddr = `30301:${HEX}:${board.id}`;
				store_({ [boardAddr]: { template: tpl(30301, [['d', board.id]]), after } });
				sm.query.mockResolvedValueOnce([{ kind: 5, pubkey: HEX, created_at: after - 1, tags: [['a', boardAddr]], content: '', id: 'k5', sig: 's' }]);
				await store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				expect(sm.published.filter((e) => e.kind === 30301)).toHaveLength(1);
			});

			it('runs after the relay load, not alongside it', async () => {
				const nostr = (store as any).nostrIntegration;
				const order: string[] = [];
				let finishLoad!: (n: number) => void;
				vi.spyOn(nostr, 'loadBoardsFromNostr').mockImplementation(() => { order.push('load'); return new Promise((r) => (finishLoad = r)); });
				vi.spyOn(nostr, 'recoverPendingPublishes').mockImplementation(async () => { order.push('recover'); });
				const done = store.loadBoardsFromNostr();
				await Promise.resolve();
				expect(order).toEqual(['load']);
				finishLoad(1);
				await done;
				expect(order).toEqual(['load', 'recover']);
			});
		});

		it('a record of a board that no longer exists is dropped, nothing is published', async () => {
			store_({ [`30301:${HEX}:missing`]: { template: tpl(30301, [['d', 'missing']]), after: 0 } });
			await store.recoverPendingPublishes();
			await vi.advanceTimersByTimeAsync(1500);
			expect(sm.published).toHaveLength(0);
			expect(localStorage.getItem(KEY)).toBeNull();
		});
	});
});
