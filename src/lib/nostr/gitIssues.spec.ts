import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nip19, type NostrEvent } from 'nostr-tools';

const h = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('./pool', async () => ({
	query: h.query,
	hintRelays: (await vi.importActual<typeof import('./pool')>('./pool')).hintRelays
}));

import { parseRepoRef, resolveStatus, loadRepo, loadIssues, loadIssue, issueUrl } from './gitIssues';

const PK = 'a'.repeat(64);
const NPUB = nip19.npubEncode(PK);
const ev = (o: Partial<NostrEvent> & { kind: number }): NostrEvent => ({
	id: 'x'.repeat(64), pubkey: PK, created_at: 1, tags: [], content: '', sig: '', ...o
});

beforeEach(() => h.query.mockReset());

describe('parseRepoRef', () => {
	it('reads naddr, nostr:// and gitworkshop links', () => {
		const naddr = nip19.naddrEncode({ kind: 30617, pubkey: PK, identifier: 'kb', relays: ['wss://r1', 'wss://r2'] });
		expect(parseRepoRef(naddr)).toEqual({ coord: `30617:${PK}:kb`, relay: 'wss://r1' });
		expect(parseRepoRef(`nostr://${NPUB}/relay.ngit.dev/kb`)).toEqual({ coord: `30617:${PK}:kb`, relay: 'wss://relay.ngit.dev' });
		expect(parseRepoRef(`https://gitworkshop.dev/${NPUB}/kb`)).toEqual({ coord: `30617:${PK}:kb` });
	});
	it('rejects other kinds and junk', () => {
		expect(parseRepoRef(nip19.naddrEncode({ kind: 30301, pubkey: PK, identifier: 'kb' }))).toBeNull();
		expect(parseRepoRef('foo')).toBeNull();
	});
});

describe('resolveStatus', () => {
	const issue = { id: 'i1', pubkey: 'author' };
	const st = (kind: number, pubkey: string, created_at: number, e = 'i1') =>
		ev({ kind, pubkey, created_at, tags: [['e', e]] });
	it('defaults to open', () => expect(resolveStatus(issue, [], ['m'])).toBe('open'));
	it('newest trusted event wins', () => {
		expect(resolveStatus(issue, [st(1632, 'author', 1), st(1630, 'm', 2)], ['m'])).toBe('open');
	});
	it('ignores strangers and other issues', () => {
		expect(resolveStatus(issue, [st(1631, 'author', 1), st(1632, 'stranger', 5), st(1632, 'm', 9, 'other')], ['m'])).toBe('resolved');
	});
	it('maps draft', () => expect(resolveStatus(issue, [st(1633, 'm', 1)], ['m'])).toBe('draft'));
});

describe('loadRepo', () => {
	it('reads name, relays and trusted pubkeys', async () => {
		h.query.mockResolvedValue([ev({ kind: 30617, tags: [['d', 'kb'], ['name', 'Kanban'], ['relays', 'wss://a', 'wss://b'], ['maintainers', 'm1']] })]);
		const repo = await loadRepo({ coord: `30617:${PK}:kb`, relay: 'wss://hint' }, ['wss://extra']);
		expect(repo).toMatchObject({ coord: `30617:${PK}:kb`, name: 'Kanban', trusted: [PK, 'm1'] });
		expect(repo?.relays).toEqual(expect.arrayContaining(['wss://a/', 'wss://b/']));
		expect(h.query.mock.calls[0][0]).toEqual({ kinds: [30617], authors: [PK], '#d': ['kb'] });
		expect(h.query.mock.calls[0][1].relays).toEqual(expect.arrayContaining(['wss://hint/', 'wss://extra/']));
	});
	it('only keeps safe announcement relays, capped at 5 beyond the defaults', async () => {
		const urls = Array.from({ length: 7 }, (_, i) => `wss://r${i}.example`);
		h.query.mockResolvedValue([ev({ kind: 30617, tags: [['d', 'kb'], ['relays', 'http://evil', 'ws://10.0.0.1', ...urls]] })]);
		const { relays } = (await loadRepo({ coord: `30617:${PK}:kb` }))!;
		expect(relays.some((r) => /evil|10\.0\.0\.1/.test(r))).toBe(false);
		expect(relays.filter((r) => /^wss:\/\/r\d\.example/.test(r))).toEqual(urls.slice(0, 5).map((u) => `${u}/`));
	});
	it('returns null without announcement', async () => {
		h.query.mockResolvedValue([]);
		expect(await loadRepo({ coord: `30617:${PK}:kb` })).toBeNull();
	});
});

describe('loadIssues', () => {
	it('queries one coord per trusted pubkey and resolves status', async () => {
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: ['wss://a'], trusted: [PK, 'm1'] };
		const issue = ev({ kind: 1621, id: 'i1', content: 'body', tags: [['subject', 'Bug'], ['t', 'ui'], ['t', 'x']] });
		h.query.mockResolvedValueOnce([issue]).mockResolvedValueOnce([ev({ kind: 1631, pubkey: 'm1', tags: [['e', 'i1']] })]);
		const issues = await loadIssues(repo);
		expect(h.query.mock.calls[0]).toEqual([{ kinds: [1621], '#a': [`30617:${PK}:kb`, '30617:m1:kb'] }, { relays: ['wss://a'] }]);
		expect(issues).toEqual([{ id: 'i1', pubkey: PK, subject: 'Bug', body: 'body', labels: ['ui', 'x'], repo: repo.coord, createdAt: 1, status: 'resolved' }]);
	});
});

describe('loadIssue', () => {
	it('returns null when not found', async () => {
		h.query.mockResolvedValue([]);
		expect(await loadIssue('i1', ['wss://a'])).toBeNull();
	});
	it('loads the repo from the first 30617 a tag', async () => {
		const coord = `30617:${PK}:kb`;
		h.query
			.mockResolvedValueOnce([ev({ kind: 1621, id: 'i1', tags: [['a', '1:z:q'], ['a', coord], ['subject', 'S']] })])
			.mockResolvedValueOnce([ev({ kind: 30617, tags: [['name', 'K']] })])
			.mockResolvedValueOnce([]);
		const r = await loadIssue('i1', ['wss://a']);
		expect(r?.repo?.coord).toBe(coord);
		expect(r?.issue).toMatchObject({ subject: 'S', repo: coord, status: 'open' });
	});
});

describe('issueUrl', () => {
	it('builds a gitworkshop link', () => {
		const url = issueUrl({ id: 'b'.repeat(64), pubkey: PK, subject: '', body: '', labels: [], repo: `30617:${PK}:kb`, createdAt: 1, status: 'open' });
		expect(url).toMatch(new RegExp(`^https://gitworkshop.dev/${NPUB}/kb/issues/nevent1`));
	});
	it('returns an empty string for an invalid coordinate or id and encodes the identifier', () => {
		const base = { pubkey: PK, subject: '', body: '', labels: [], createdAt: 1, status: 'open' as const };
		expect(issueUrl({ ...base, id: 'b'.repeat(64), repo: '30617:nothex:kb' })).toBe('');
		expect(issueUrl({ ...base, id: 'nothex', repo: `30617:${PK}:kb` })).toBe('');
		expect(issueUrl({ ...base, id: 'b'.repeat(64), repo: `30617:${PK}:a/b` })).toContain('/a%2Fb/issues/');
	});
});
