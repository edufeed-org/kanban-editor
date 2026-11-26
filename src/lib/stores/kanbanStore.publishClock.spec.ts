// Live defect: two board publishes in one second shared created_at; the relay kept the first (second column missing).
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { BoardRole } from '../types/sharing.js';
import { authStore } from './authStore.svelte.js';
import { isCardTombstoned } from './boardstore/deletedCards.js';
import { cancelPending } from './boardstore/nostr/publishClock.js';
import { Board } from '../classes/BoardModel.js';
import { handleBoardEvent } from './boardstore/nostr/handlers/board.js';
import { boardToNostrEvent } from '../utils/nostrEvents.js';
import { BoardStorage } from './boardstore/storage.js';
import { settingsStore } from './settingsStore.svelte.js';

const sm = vi.hoisted(() => ({ published: [] as any[], relays: [] as any[], query: null as any, gate: null as Promise<void> | null }));
vi.mock('$lib/nostr/pool', async (orig) => {
	const { vi: v } = await import('vitest');
	sm.query = v.fn(async (): Promise<any[]> => []);
	return { ...(await orig<any>()), query: (...a: any[]) => sm.query(...a) };
});
vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({
		isMyEvent: () => false,
		publishOrQueue: async (e: any, ...args: any[]) => {
			const signed = { ...e, tags: e.tags.map((t: string[]) => [...t]), id: `ev-${sm.published.length}` };
			sm.published.push(signed);
			sm.relays.push(args[3]);
			if (sm.gate) await sm.gate; // the relay round trip, resolved by the test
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
		sm.relays = [];
		sm.gate = null;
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
			// rebuilt from the minimum of the stored template (M-3)
			expect(gone.tags).toEqual([['d', 'gone'], ['a', boardRef], ['title', 'Gone'], ['alt', 'Kanban card: Gone'], ['s', 'x'], ['rank', '0'], ['archived', '1'], ['binned']]);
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

			// I-1: a stored `after` is untrusted and can lie in the future (clock moved back, planted record)
			it('a record stamped far in the future: recovery proceeds within ~1 s', async () => {
				store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after: nowSec() + 1_000_000 } });
				let done = false;
				void store.recoverPendingPublishes().then(() => (done = true));
				await vi.advanceTimersByTimeAsync(1000);
				expect(done).toBe(true);
				expect(sm.published.filter((e) => e.kind === 30301)).toHaveLength(1);
			});

			it('a record stamped in the future is still dropped when the relay has a version newer than now', async () => {
				store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after: nowSec() + 1_000_000 } });
				sm.query.mockResolvedValueOnce([relayEv(30301, board.id, nowSec() + 5)]);
				const done = store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				await done;
				expect(sm.published).toHaveLength(0);
				expect(localStorage.getItem(KEY)).toBeNull();
			});

			it('finishes (relay check, events built) before the relay load starts', async () => {
				const nostr = (store as any).nostrIntegration;
				const order: string[] = [];
				let finishRecovery!: () => void;
				vi.spyOn(nostr, 'recoverPendingPublishes').mockImplementation(() => { order.push('recover'); return new Promise<void>((r) => (finishRecovery = r)); });
				vi.spyOn(nostr, 'loadBoardsFromNostr').mockImplementation(async () => { order.push('load'); return 1; });
				const done = store.loadBoardsFromNostr();
				await Promise.resolve();
				expect(order).toEqual(['recover']);
				finishRecovery();
				await done;
				expect(order).toEqual(['recover', 'load']);
			});

			it('the event is built from local state when recovery resolves, before a later overwrite', async () => {
				const after = nowSec();
				store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after } });
				board.name = 'Local';
				const done = store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1000);
				await done;
				board.name = 'Overwritten by an older relay version';
				await vi.advanceTimersByTimeAsync(1000);
				const b = sm.published.filter((e) => e.kind === 30301);
				expect(b).toHaveLength(1);
				expect(tag(b[0], 'title')).toBe('Local');
			});
		});

		// I1: localStorage is untrusted input; nothing planted there may be signed
		describe('records are validated before anything is signed', () => {
			const boardRef = () => `30301:${HEX}:${board.id}`;
			const tomb = () => [['d', 'gone'], ['a', boardRef()], ['title', 'Gone'], ['s', 'x'], ['rank', '0'], ['ts', '1234'], ['archived', '1'], ['binned']];
			const recoverOne = async (address: string, template: unknown) => {
				store_({ [address]: { template, after: 0 } });
				await store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
			};

			for (const [name, template] of [
				['kind 0', () => ({ kind: 0, created_at: 1, tags: [['a', boardRef()]], content: '{"name":"pwned"}' })],
				['kind 5', () => ({ kind: 5, created_at: 1, tags: [['a', boardRef()], ['a', `30301:${HEX}:other`]], content: '' })],
				['kind 3', () => ({ kind: 3, created_at: 1, tags: [['a', boardRef()], ['p', OTHER]], content: '' })],
				['30302 without tombstone tags', () => ({ kind: 30302, created_at: 1, tags: tomb().slice(0, 6), content: '' })],
				['30302 whose d is not the address id', () => ({ kind: 30302, created_at: 1, tags: [['d', 'else'], ...tomb().slice(1)], content: '' })],
				['30302 with content', () => ({ kind: 30302, created_at: 1, tags: tomb(), content: 'x' })],
				['30302 on a board the user cannot edit', () => ({ kind: 30302, created_at: 1, tags: tomb().map((t) => (t[0] === 'a' ? ['a', `30301:${OTHER}:${board.id}`] : t)), content: '' })],
				['a template that is not an object', () => 'x']
			] as const) {
				it(`${name}: nothing signed, record dropped`, async () => {
					await recoverOne(`30302:${HEX}:gone`, template());
					expect(sm.published).toHaveLength(0);
					expect(localStorage.getItem(KEY)).toBeNull();
				});
			}

			// M-3: everything but the minimum is attacker-chosen content signed under the user's key
			const minimum = () => [['d', 'gone'], ['a', boardRef()], ['title', 'Gone'], ['alt', 'Kanban card: Gone'], ['s', 'x'], ['rank', '0'], ['archived', '1'], ['binned']];
			it('a tombstone is rebuilt from the minimum; every other tag is ignored', async () => {
				const planted = [['alt', 'planted'], ['description', 'evil'], ['u', 'https://evil', 'x'], ['image', 'https://evil/i'], ['p', OTHER], ['t', 'spam'],
					['name', 'Mallory'], ['author', OTHER], ['state', 'published'], ['color', 'red'], ['e', 'x'], ['client', 'evil']];
				await recoverOne(`30302:${HEX}:gone`, { kind: 30302, created_at: 1, tags: [...tomb(), ...planted], content: '' });
				expect(sm.published).toHaveLength(1);
				expect(sm.published[0].tags).toEqual(minimum());
				expect(sm.published[0].kind).toBe(30302);
				expect(sm.published[0].content).toBe('');
			});

			it('a planted state=published on a private board: routed to the private relays only', async () => {
				const saved = { ...settingsStore.settings };
				onTestFinished(() => { Object.assign(settingsStore.settings, saved); });
				Object.assign(settingsStore.settings, { relaysPublic: ['wss://public.test'], relaysPrivate: ['wss://private.test'], privatePublishingMode: 'private-relays' });
				board.publishState = 'private';
				await recoverOne(`30302:${HEX}:gone`, { kind: 30302, created_at: 1, tags: [...tomb(), ['state', 'published']], content: '' });
				expect(sm.published).toHaveLength(1);
				expect(sm.relays).toEqual([['wss://private.test']]);
			});

			for (const [name, change] of [
				['a title over 500 chars', (t: string[]) => (t[0] === 'title' ? ['title', 'x'.repeat(501)] : t)],
				['an s over 200 chars', (t: string[]) => (t[0] === 's' ? ['s', 'x'.repeat(201)] : t)],
				['a rank that is not an integer', (t: string[]) => (t[0] === 'rank' ? ['rank', '1.5'] : t)],
				['no title', (t: string[]) => (t[0] === 'title' ? ['ts', '1'] : t)]
			] as const) {
				it(`a tombstone with ${name}: nothing signed, record dropped`, async () => {
					await recoverOne(`30302:${HEX}:gone`, { kind: 30302, created_at: 1, tags: tomb().map(change), content: '' });
					expect(sm.published).toHaveLength(0);
					expect(localStorage.getItem(KEY)).toBeNull();
				});
			}

			it('a board record for a board the user does not own: nothing published, record dropped', async () => {
				const foreign = new Board({ name: 'Theirs', author: OTHER, maintainers: [HEX] });
				BoardStorage.saveBoard(foreign);
				await recoverOne(`30301:${HEX}:${foreign.id}`, { kind: 30301, created_at: 1, tags: [['d', foreign.id]], content: '' });
				board.author = OTHER; // the active board too
				await recoverOne(`30301:${HEX}:${board.id}`, { kind: 30301, created_at: 1, tags: [['d', board.id]], content: '' });
				expect(sm.published).toHaveLength(0);
				expect(localStorage.getItem(KEY)).toBeNull();
			});

			it('the owner\'s active board goes through the owner publish (permission + dedupe)', async () => {
				const spy = vi.spyOn(store, 'publishBoardAndGetEventId');
				await recoverOne(`30301:${HEX}:${board.id}`, { kind: 30301, created_at: 1, tags: [['d', board.id]], content: '' });
				expect(spy).toHaveBeenCalledTimes(1);
				expect(sm.published.filter((e) => e.kind === 30301)).toHaveLength(1);
			});

			it('an existing card on a board where the user is only a viewer: nothing published, record dropped', async () => {
				const live = board.columns[0].addCard({ heading: 'Now' });
				board.author = OTHER;
				board.followers = [HEX];
				await recoverOne(`30302:${HEX}:${live.id}`, { kind: 30302, created_at: 1, tags: [['d', live.id], ['a', `30301:${OTHER}:${board.id}`]], content: '' });
				expect(sm.published).toHaveLength(0);
				expect(localStorage.getItem(KEY)).toBeNull();
			});
		});

		// I-2: recovery does not await the relay round trip, so a publish can return after the relay load
		it('a recovered publish that returns after the relay load does not save its pre-load board copy', async () => {
			(globalThis as any).window = globalThis; // BoardStorage persists only in a browser
			onTestFinished(() => { delete (globalThis as any).window; });
			const live = board.columns[0].addCard({ heading: 'Now' });
			const ref = `30301:${HEX}:${board.id}`;
			const other = new Board({ name: 'Other', author: HEX, columns: [{ name: 'Col', cards: [{ heading: 'C' }] }] });
			const otherCard = other.columns[0].cards[0];
			BoardStorage.saveBoard(other);
			store_({
				[ref]: { template: tpl(30301, [['d', board.id]]), after: 0 },
				[`30302:${HEX}:${live.id}`]: { template: tpl(30302, [['d', live.id], ['a', ref]]), after: 0 },
				[`30302:${HEX}:gone`]: { template: tpl(30302, [['d', 'gone'], ['a', ref], ['title', 'Gone'], ['s', 'x'], ['rank', '0'], ['archived', '1'], ['binned']]), after: 0 },
				[`30302:${HEX}:${otherCard.id}`]: { template: tpl(30302, [['d', otherCard.id], ['a', `30301:${HEX}:${other.id}`]]), after: 0 }
			});
			let roundTrip!: () => void;
			sm.gate = new Promise<void>((r) => (roundTrip = r));

			await store.recoverPendingPublishes();
			await vi.advanceTimersByTimeAsync(10);
			expect(sm.published).toHaveLength(4); // all handed over, none returned yet
			// the relay load: stores newer versions and replaces the active board object
			const loaded = new Board({ id: board.id, name: 'From the relay load', author: HEX });
			BoardStorage.saveBoard(loaded);
			(store as any).board = loaded;
			other.name = 'Other, newer from the relay load';
			BoardStorage.saveBoard(other);

			roundTrip();
			await vi.advanceTimersByTimeAsync(10);
			expect(BoardStorage.loadBoard(board.id)?.name).toBe('From the relay load');
			expect((store as any).board).toBe(loaded);
			expect(BoardStorage.loadBoard(other.id)?.name).toBe('Other, newer from the relay load');
		});

		it('the active board with duplicate column names: nothing published, no de-duplication, record dropped', async () => {
			board.columns[0].addCard({ heading: 'C' });
			board.addColumn({ name: board.columns[0].name });
			const dedupe = vi.spyOn(store, 'dedupeColumnNames');
			const batch = vi.spyOn(store, 'publishCardsBatch');
			store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after: 0 } });
			await store.recoverPendingPublishes();
			await vi.advanceTimersByTimeAsync(1500);
			expect(sm.published).toHaveLength(0);
			expect(dedupe).not.toHaveBeenCalled();
			expect(batch).not.toHaveBeenCalled();
			expect(localStorage.getItem(KEY)).toBeNull();
		});

		// Reported sequence: after a reload the relay replays the older version of a board whose recovery is in flight
		it('the older relay version of the recovered board does not replace its 6 columns', async () => {
			(globalThis as any).window = globalThis; // BoardStorage persists only in a browser
			onTestFinished(() => { delete (globalThis as any).window; });
			while (board.columns.length < 6) board.addColumn({ name: `Col ${board.columns.length}` });
			BoardStorage.saveBoard(board);
			const older = new Board({ id: board.id, name: board.name, author: HEX, columns: board.columns.slice(0, 5).map((c: any) => ({ id: c.id, name: c.name })) });
			const relayEvent = { ...boardToNostrEvent(older), id: 'relay-old', pubkey: HEX, created_at: nowSec() - 60 };
			store_({ [`30301:${HEX}:${board.id}`]: { template: tpl(30301, [['d', board.id]]), after: 0 } });

			await store.recoverPendingPublishes(); // hands the board to the publish path: its stamp is set
			expect(sm.published.filter((e) => e.kind === 30301)).toHaveLength(1);
			await handleBoardEvent({ processedEvents: new Set(), boardDeletionTimestamps: new Map() }, relayEvent, board, store);

			expect((store as any).board.columns).toHaveLength(6);
			expect(BoardStorage.loadBoard(board.id)?.columns).toHaveLength(6);
		});

		// M-1: records are gated on `me`'s role; a different account must not sign them
		describe('the account changes while recovery waits', () => {
			const switchAccount = () => {
				vi.mocked(authStore.getPubkeySafe).mockReturnValue(OTHER);
				vi.mocked(authStore.getPubkey).mockReturnValue(OTHER);
			};
			const records = () => {
				const live = board.columns[0].addCard({ heading: 'Now' });
				const ref = `30301:${HEX}:${board.id}`;
				return {
					[ref]: { template: tpl(30301, [['d', board.id]]), after: nowSec() },
					[`30302:${HEX}:${live.id}`]: { template: tpl(30302, [['d', live.id], ['a', ref]]), after: nowSec() }
				};
			};

			it('during the relay query: nothing published, every record kept', async () => {
				const stored = records();
				store_(stored);
				sm.query.mockImplementationOnce(async () => { switchAccount(); return []; });
				const done = store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(1500);
				await done;
				expect(sm.published).toHaveLength(0);
				expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(stored);
			});

			it('during the wait for the next second: nothing published, every record kept', async () => {
				const stored = records();
				store_(stored);
				const done = store.recoverPendingPublishes();
				await vi.advanceTimersByTimeAsync(0); // relay query answered, now waiting
				expect(sm.query).toHaveBeenCalledTimes(1);
				switchAccount();
				await vi.advanceTimersByTimeAsync(1500);
				await done;
				expect(sm.published).toHaveLength(0);
				expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(stored);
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
