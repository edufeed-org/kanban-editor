import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventTemplate } from 'nostr-tools';
import { cancelPending, pendingPublishes, publishOncePerSecond, seenCreatedAt } from './publishClock.js';

const T0 = Date.parse('2026-01-01T00:00:10.200Z');
const sec = (ms: number) => Math.floor(ms / 1000);
let n = 0;
const addr = () => `30301:me:b${++n}`; // module state persists: fresh address per test

describe('publishOncePerSecond', () => {
	let sent: EventTemplate[];
	const send = async (e: EventTemplate) => { sent.push({ ...e }); return `id-${sent.length}`; };
	const build = (content: string) => () => ({ kind: 30301, created_at: sec(Date.now()), tags: [], content });

	beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); sent = []; });
	afterEach(() => vi.useRealTimers());

	it('two requests in one second: one now, one in the next second with a greater created_at <= now', async () => {
		const a = addr();
		expect(await publishOncePerSecond(a, build('1'), send)).toBe('id-1');
		const second = publishOncePerSecond(a, build('2'), send);
		expect(sent).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await second).toBe('id-2');
		expect(sent.map((e) => e.created_at)).toEqual([sec(T0), sec(T0) + 1]);
		expect(sent[1].created_at).toBeLessThanOrEqual(sec(Date.now()));
	});

	it('three requests in one second: two publishes, the deferred one carries the latest state', async () => {
		const a = addr();
		await publishOncePerSecond(a, build('1'), send);
		const p2 = publishOncePerSecond(a, build('2'), send);
		const p3 = publishOncePerSecond(a, build('3'), send);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await p2).toBe('id-2');
		expect(await p3).toBe('id-2');
		expect(sent.map((e) => e.content)).toEqual(['1', '3']);
	});

	it('a request in a later second publishes immediately', async () => {
		const a = addr();
		await publishOncePerSecond(a, build('1'), send);
		vi.setSystemTime(T0 + 1000);
		await publishOncePerSecond(a, build('2'), send);
		expect(sent.map((e) => e.created_at)).toEqual([sec(T0), sec(T0) + 1]);
	});

	it('addresses are independent', async () => {
		await publishOncePerSecond(addr(), build('1'), send);
		await publishOncePerSecond(addr(), build('2'), send);
		expect(sent.map((e) => e.created_at)).toEqual([sec(T0), sec(T0)]);
	});

	it('a card stamp below last becomes last + 1; a seen relay stamp counts as last', async () => {
		const a = addr();
		seenCreatedAt(a, sec(T0) - 1);
		await publishOncePerSecond(a, () => ({ kind: 30302, created_at: sec(T0) - 5, tags: [], content: '' }), send);
		expect(sent[0].created_at).toBe(sec(T0));
		const b = addr();
		seenCreatedAt(b, sec(T0) + 50); // future stamp is capped at now: wait at most one second
		const p = publishOncePerSecond(b, build('x'), send);
		await vi.advanceTimersByTimeAsync(1000);
		await p;
		expect(sent[1].created_at).toBe(sec(T0) + 1);
	});

	it('cancelPending settles collapsed callers with undefined and nothing is published afterwards', async () => {
		const a = addr();
		await publishOncePerSecond(a, build('1'), send);
		const p2 = publishOncePerSecond(a, build('2'), send);
		const p3 = publishOncePerSecond(a, build('3'), send);
		cancelPending(a);
		expect(await p2).toBeUndefined();
		expect(await p3).toBeUndefined();
		await vi.advanceTimersByTimeAsync(2000);
		expect(sent).toHaveLength(1);
	});

	it('a deferred build that throws rejects every collapsed caller; the next request publishes normally', async () => {
		const a = addr();
		await publishOncePerSecond(a, build('1'), send);
		const boom = () => { throw new Error('boom'); };
		const p2 = publishOncePerSecond(a, boom, send);
		const p3 = publishOncePerSecond(a, boom, send);
		const r = Promise.allSettled([p2, p3]);
		await vi.advanceTimersByTimeAsync(1000);
		expect((await r).map((x) => x.status)).toEqual(['rejected', 'rejected']);
		const p4 = publishOncePerSecond(a, build('4'), send);
		await vi.advanceTimersByTimeAsync(1000);
		await p4;
		expect(sent.map((e) => e.content)).toEqual(['1', '4']);
	});

	describe('pending record (survives a reload)', () => {
		const KEY = 'nostr-pending-publishes-v1';
		const me = 'me';
		beforeEach(() => localStorage.removeItem(KEY));

		it('a deferred request writes the record synchronously; a later request replaces its template; firing removes it', async () => {
			const a = addr();
			await publishOncePerSecond(a, build('1'), send);
			expect(pendingPublishes(me)).toEqual([]); // immediate publish: no record
			const p2 = publishOncePerSecond(a, build('2'), send);
			expect(pendingPublishes(me)).toEqual([{ address: a, template: expect.objectContaining({ content: '2' }), after: sec(T0) }]);
			const p3 = publishOncePerSecond(a, build('3'), send);
			expect(pendingPublishes(me)).toEqual([{ address: a, template: expect.objectContaining({ content: '3' }), after: sec(T0) }]);
			await vi.advanceTimersByTimeAsync(1000);
			await Promise.all([p2, p3]);
			expect(pendingPublishes(me)).toEqual([]);
			expect(localStorage.getItem(KEY)).toBeNull();
		});

		it('cancelPending removes the record', async () => {
			const a = addr();
			await publishOncePerSecond(a, build('1'), send);
			void publishOncePerSecond(a, build('2'), send);
			expect(pendingPublishes(me)).toHaveLength(1);
			cancelPending(a);
			expect(pendingPublishes(me)).toEqual([]);
		});

		// I1: localStorage is untrusted input
		it('stored JSON that is not a plain object counts as empty, and the next record replaces it', async () => {
			for (const raw of ['{bad', '"x"', '7', 'null', '[1,2]']) {
				localStorage.setItem(KEY, raw);
				expect(pendingPublishes(me)).toEqual([]);
			}
			const a = addr();
			await publishOncePerSecond(a, build('1'), send);
			void publishOncePerSecond(a, build('2'), send);
			expect(pendingPublishes(me).map((r) => r.address)).toEqual([a]);
			cancelPending(a);
		});

		it('a structurally malformed record of the pubkey is dropped, not returned again; others stay', () => {
			const tpl = { kind: 30302, created_at: 1, tags: [['d', 'c']], content: '' };
			localStorage.setItem(KEY, JSON.stringify({
				'30302:me:c1': 'not a record',
				'30302:me:c2': { template: { ...tpl, tags: 'x' }, after: 1 },
				'30302:me:c3': { template: tpl, after: '1' },
				'30302:me:c4': { template: { ...tpl, tags: [['d', 3]] }, after: 1 },
				'1:me:c5': { template: tpl, after: 1 },
				'30302:me:ok': { template: tpl, after: 1 },
				'30302:other:c6': 'theirs'
			}));
			expect(pendingPublishes(me).map((r) => r.address)).toEqual(['30302:me:ok']);
			expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!)).sort()).toEqual(['30302:me:ok', '30302:other:c6']);
		});

		it('pendingPublishes only returns addresses of the given pubkey', async () => {
			const a = addr();
			const theirs = '30302:other:c1';
			for (const x of [a, theirs]) {
				await publishOncePerSecond(x, build('1'), send);
				void publishOncePerSecond(x, build('2'), send);
			}
			expect(pendingPublishes(me).map((r) => r.address)).toEqual([a]);
			expect(pendingPublishes('other').map((r) => r.address)).toEqual([theirs]);
			cancelPending(a);
			cancelPending(theirs);
		});
	});
});
