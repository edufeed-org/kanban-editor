// Live defect: two board publishes in one second shared created_at; the relay kept the first (second column missing).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { BoardRole } from '../types/sharing.js';
import { authStore } from './authStore.svelte.js';
import { isCardTombstoned } from './boardstore/deletedCards.js';

const sm = vi.hoisted(() => ({ published: [] as any[] }));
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
const tag = (e: any, name: string) => e.tags.find((t: string[]) => t[0] === name)?.[1];
const T0 = Date.parse('2026-03-01T12:00:00.100Z');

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
});
