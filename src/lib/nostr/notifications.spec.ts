import { describe, it, expect, vi, afterEach } from 'vitest';
import type { NostrEvent } from 'nostr-tools';
import {
	bellFilters,
	classify,
	rootIdOf,
	groupEntries,
	isUnread,
	markRead,
	markAllRead,
	loadReadState,
	saveReadState
} from './notifications';

const ME = 'a'.repeat(64);
const M = 'b'.repeat(64); // maintainer
const X = 'c'.repeat(64); // stranger
const ROOT = 'd'.repeat(64);
const COORD = `30617:${M}:kb`;
const repo = { coord: COORD, name: 'KB', relays: [], trusted: [M] };

const ev = (o: Partial<NostrEvent> & { kind: number }): NostrEvent => ({
	id: Math.random().toString(16).slice(2).padEnd(64, '0'), pubkey: X, created_at: 10, tags: [], content: '', sig: '', ...o
});
const pr = ev({ id: ROOT, kind: 1618, pubkey: ME, tags: [['a', COORD], ['subject', 'Add X']] });
const role = (pubkey: string, name: 'assignee' | 'reviewer', p: string[], created_at = 10) =>
	ev({ kind: 1985, pubkey, created_at, tags: [['L', 'role'], ['l', name, 'role'], ['e', ROOT], ...p.map((x) => ['p', x])] });
const ctx = (o: Partial<Parameters<typeof classify>[1]> = {}) => ({ me: ME, root: pr, repo, roleEvents: [], ...o });

describe('bellFilters', () => {
	it('bellFilters without role roots has three filters', () => {
		const f = bellFilters(ME, []);
		expect(f).toEqual([
			{ kinds: [1111], '#P': [ME], '#K': ['1617', '1618', '1621'], limit: 50 },
			{ kinds: [1621, 1618, 1617, 1619, 1630, 1631, 1632, 1633], '#p': [ME], limit: 50 },
			{ kinds: [1985], '#p': [ME], '#L': ['role'], limit: 50 }
		]);
	});
	it('bellFilters adds #E and #e filters for role roots', () => {
		const f = bellFilters(ME, [ROOT], 99);
		expect(f).toHaveLength(5);
		expect(f[3]).toEqual({ kinds: [1111, 1619], '#E': [ROOT], since: 99 });
		expect(f[4]).toEqual({ kinds: [1985, 1630, 1631, 1632, 1633], '#e': [ROOT], since: 99 });
		expect(f[0]).toMatchObject({ since: 99 });
		expect(f[0]).not.toHaveProperty('limit');
	});
});

describe('rootIdOf', () => {
	it('reads E of a comment, e of a status, the id of a root', () => {
		expect(rootIdOf(ev({ kind: 1111, tags: [['E', ROOT], ['e', 'x']] }))).toBe(ROOT);
		expect(rootIdOf(ev({ kind: 1631, tags: [['e', ROOT]] }))).toBe(ROOT);
		expect(rootIdOf(pr)).toBe(ROOT);
	});
	it('reads E of a PR update (ngit tags 1619 with E/P only)', () => {
		expect(rootIdOf(ev({ kind: 1619, tags: [['E', ROOT], ['P', ME]] }))).toBe(ROOT);
	});
});

describe('classify', () => {
	it('classify drops own events', () => {
		expect(classify(ev({ kind: 1111, pubkey: ME, tags: [['E', ROOT]] }), ctx())).toBeNull();
	});
	it('classify drops a role event whose signer is not trusted', () => {
		expect(classify(role(X, 'assignee', [ME]), ctx())).toBeNull();
	});
	it('assignment and review request from a maintainer', () => {
		expect(classify(role(M, 'assignee', [ME]), ctx())).toBe('assigned');
		expect(classify(role(M, 'reviewer', [ME]), ctx())).toBe('review');
	});
	it('classify drops a superseded assignment', () => {
		const old = role(M, 'assignee', [ME], 10);
		expect(classify(old, ctx({ roleEvents: [old, role(M, 'assignee', [], 20)] }))).toBeNull();
	});
	it("classify: new PR in a repo I maintain is 'new', in a made-up repo null", () => {
		const mine = { ...repo, trusted: [M, ME] };
		const newPr = ev({ id: ROOT, kind: 1618, pubkey: X, tags: [['a', COORD], ['p', ME]] });
		expect(classify(newPr, ctx({ root: newPr, repo: mine }))).toBe('new');
		expect(classify(newPr, ctx({ root: newPr, repo }))).toBeNull();
		expect(classify(newPr, ctx({ root: newPr, repo: null }))).toBeNull();
	});
	it("classify: 1619 is 'commits'", () => {
		expect(classify(ev({ kind: 1619, pubkey: M, tags: [['E', ROOT]] }), ctx())).toBe('commits');
	});
	it('classify: 1619 from a stranger is null', () => {
		expect(classify(ev({ kind: 1619, pubkey: X, tags: [['E', ROOT]] }), ctx())).toBeNull();
	});
	it('classify drops a stranger role event even while I am in the current list', () => {
		const valid = role(M, 'assignee', [ME], 10);
		const spam = role(X, 'assignee', [ME], 20);
		expect(classify(spam, ctx({ roleEvents: [valid, spam] }))).toBeNull();
	});
	it("classify: 1631 by the author on a PR is 'merged'", () => {
		const other = ev({ id: ROOT, kind: 1618, pubkey: X, tags: [['a', COORD]] });
		expect(classify(ev({ kind: 1631, pubkey: X, tags: [['e', ROOT]] }), ctx({ root: other }))).toBe('merged');
		expect(classify(ev({ kind: 1632, pubkey: 'e'.repeat(64), tags: [['e', ROOT]] }), ctx({ root: other }))).toBeNull();
	});
	it('a comment counts in my thread, in a thread where I hold a role, or when it tags me', () => {
		const c = ev({ kind: 1111, tags: [['E', ROOT]] });
		expect(classify(c, ctx())).toBe('comment');
		const theirs = ev({ id: ROOT, kind: 1618, pubkey: X, tags: [['a', COORD]] });
		expect(classify(c, ctx({ root: theirs }))).toBeNull();
		expect(classify(c, ctx({ root: theirs, roleEvents: [role(M, 'reviewer', [ME])] }))).toBe('comment');
		expect(classify(ev({ kind: 1111, tags: [['E', ROOT], ['p', ME]] }), ctx({ root: theirs }))).toBe('comment');
	});
});

describe('groupEntries and read state', () => {
	const item = (created_at: number, reason: any, id = String(created_at)) => ({ e: ev({ id, kind: 1111, created_at }), reason, root: pr, repo });
	it('groupEntries keeps one entry per root with the newest reason', () => {
		const [entry, ...rest] = groupEntries([item(5, 'comment'), item(9, 'merged'), item(7, 'review')]);
		expect(rest).toEqual([]);
		expect(entry).toMatchObject({ rootId: ROOT, rootKind: 1618, repo: COORD, repoName: 'KB', subject: 'Add X', reason: 'merged', at: 9 });
		expect(entry.events.map((e) => e.id)).toEqual(['9', '7', '5']);
	});
	it('isUnread true again after newer activity', () => {
		const [entry] = groupEntries([item(5, 'comment')]);
		const read = markRead({ rb: 0, ri: [] }, entry);
		expect(isUnread(entry, read)).toBe(false);
		const [later] = groupEntries([item(5, 'comment'), item(8, 'comment')]);
		expect(isUnread(later, read)).toBe(true);
	});
	it('markAllRead also clears events dated ahead of the clock', () => {
		const [entry] = groupEntries([item(50, 'comment')]);
		expect(isUnread(entry, markAllRead({ rb: 0, ri: [] }, 6, [entry]))).toBe(false);
	});
	it('a far-future event cannot push the read cursor past the clock skew', () => {
		const [forged] = groupEntries([item(10_000_000, 'comment', 'forged')]);
		const s = markAllRead({ rb: 0, ri: [] }, 1000, [forged]);
		expect(s.rb).toBeLessThanOrEqual(1600);
		expect(isUnread(forged, s)).toBe(false);
		const [later] = groupEntries([item(2000, 'comment', 'real')]);
		expect(isUnread(later, s)).toBe(true);
	});
	it('markAllRead clears', () => {
		const [entry] = groupEntries([item(5, 'comment')]);
		expect(isUnread(entry, markAllRead({ rb: 0, ri: ['x'] }, 6))).toBe(false);
		expect(markAllRead({ rb: 0, ri: ['x'] }, 6)).toEqual({ rb: 6, ri: [] });
	});
});

describe('readState storage', () => {
	afterEach(() => vi.restoreAllMocks());
	it('round-trips per pubkey', () => {
		saveReadState(ME, { rb: 3, ri: ['a'] });
		expect(loadReadState(ME)).toEqual({ rb: 3, ri: ['a'] });
		expect(loadReadState(M)).toEqual({ rb: 0, ri: [] });
	});
	it('readState survives a throwing storage', () => {
		vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
		vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
		expect(loadReadState(ME)).toEqual({ rb: 0, ri: [] });
		expect(() => saveReadState(ME, { rb: 1, ri: [] })).not.toThrow();
	});
	it('readState survives a corrupt storage', () => {
		vi.spyOn(localStorage, 'getItem').mockReturnValue('{');
		expect(loadReadState(ME)).toEqual({ rb: 0, ri: [] });
		vi.spyOn(localStorage, 'getItem').mockReturnValue('{"rb":"x","ri":5}');
		expect(loadReadState(ME)).toEqual({ rb: 0, ri: [] });
	});
});

