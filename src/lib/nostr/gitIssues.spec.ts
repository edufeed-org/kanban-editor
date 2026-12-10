import { describe, it, expect, vi, beforeEach } from 'vitest';
import { matchFilter, nip19, type NostrEvent } from 'nostr-tools';

const h = vi.hoisted(() => ({ query: vi.fn(), publish: vi.fn() }));
vi.mock('./pool', async () => ({
	query: h.query,
	publish: h.publish,
	hintRelays: (await vi.importActual<typeof import('./pool')>('./pool')).hintRelays
}));

import { parseRepoRef, resolveStatus, loadRepo, loadIssues, loadIssuesById, issueUrl, loadUserRepos, GIT_FALLBACK_RELAY, publishIssue, issueParticipants, resolveRoles, publishRole, subjectOf, bodyOf, statusLabel } from './gitIssues';

const PK = 'a'.repeat(64);
const NPUB = nip19.npubEncode(PK);
const ev = (o: Partial<NostrEvent> & { kind: number }): NostrEvent => ({
	id: 'x'.repeat(64), pubkey: PK, created_at: 1, tags: [], content: '', sig: '', ...o
});

beforeEach(() => {
	h.query.mockReset();
	h.publish.mockReset();
});

describe('parseRepoRef', () => {
	it('reads naddr, nostr:// and gitworkshop links', () => {
		const naddr = nip19.naddrEncode({ kind: 30617, pubkey: PK, identifier: 'kb', relays: ['wss://r1', 'wss://r2'] });
		expect(parseRepoRef(naddr)).toEqual({ coord: `30617:${PK}:kb`, relay: 'wss://r1' });
		expect(parseRepoRef(`nostr://${NPUB}/relay.ngit.dev/kb`)).toEqual({ coord: `30617:${PK}:kb`, relay: 'wss://relay.ngit.dev' });
		expect(parseRepoRef(`https://gitworkshop.dev/${NPUB}/kb`)).toEqual({ coord: `30617:${PK}:kb` });
	});
	it('takes the first segment after the npub of an https link', () => {
		expect(parseRepoRef(`https://gitworkshop.dev/${NPUB}/kb/issues`)).toEqual({ coord: `30617:${PK}:kb` });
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
		expect(h.query.mock.calls[0]).toEqual([{ kinds: [1621, 1618, 1617], '#a': [`30617:${PK}:kb`, '30617:m1:kb'] }, { relays: ['wss://a'], paginate: true }]);
		expect(issues).toEqual([{ id: 'i1', pubkey: PK, subject: 'Bug', body: 'body', labels: ['ui', 'x'], assignees: [], reviewers: [], repo: repo.coord, createdAt: 1, status: 'resolved', kind: 1621 }]);
	});
	it('loadIssues ignores non-root patches and reads PRs', async () => {
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: ['wss://a'], trusted: [PK] };
		h.query
			.mockResolvedValueOnce([
				ev({ kind: 1618, id: 'pr', tags: [['subject', 'Add X']], content: 'desc' }),
				ev({ kind: 1617, id: 'root', tags: [['t', 'root']], content: 'Subject: [PATCH] Fix\n\nwhy\n---\n f | 1 +' }),
				ev({ kind: 1617, id: 'follow', content: 'Subject: [PATCH 2/2] More' })
			])
			.mockResolvedValueOnce([]);
		const issues = await loadIssues(repo);
		expect(issues.map((i) => [i.id, i.kind, i.subject])).toEqual([['pr', 1618, 'Add X'], ['root', 1617, 'Fix']]);
	});
});

describe('subjectOf / bodyOf', () => {
	const patch = ev({ kind: 1617, content: 'From abc\nSubject: [PATCH 1/3] Fix the thing\n\nBody text\n---\n file | 1 +' });
	it('subjectOf reads Subject: of a format-patch', () => expect(subjectOf(patch)).toBe('Fix the thing'));
	it('bodyOf gives the commit message, not the diff', () => expect(bodyOf(patch)).toBe('Body text'));
	it('a patch without Subject: is "Patch"', () => expect(subjectOf(ev({ kind: 1617, content: 'diff --git a b' }))).toBe('Patch'));
	it('the subject tag wins', () => expect(subjectOf(ev({ kind: 1617, tags: [['subject', 'S']], content: 'Subject: x' }))).toBe('S'));
});

describe('statusLabel', () => {
	it('says gemergt for a resolved PR or patch, erledigt for an issue', () => {
		expect(statusLabel('resolved', 1618)).toBe('gemergt');
		expect(statusLabel('resolved', 1617)).toBe('gemergt');
		expect(statusLabel('resolved', 1621)).toBe('erledigt');
		expect(statusLabel('closed', 1618)).toBe('geschlossen');
	});
});

describe('loadIssues later labels', () => {
	it('adds kind 1985 labels from the author and trusted pubkeys only', async () => {
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: ['wss://a'], trusted: [PK, 'm1'] };
		const label = (pubkey: string, name: string, e = 'i1') => ev({ kind: 1985, pubkey, tags: [['L', '#t'], ['l', name, '#t'], ['e', e]] });
		h.query
			.mockResolvedValueOnce([ev({ kind: 1621, id: 'i1', tags: [['t', 'feature']] })])
			.mockResolvedValueOnce([label('m1', 'in-progress'), label('m1', 'feature'), label('stranger', 'spam'), label('m1', 'other', 'i2')]);
		const [issue] = await loadIssues(repo);
		expect(h.query.mock.calls[1][0].kinds).toContain(1985);
		expect(issue.labels).toEqual(['feature', 'in-progress']);
		expect(issue.status).toBe('open');
	});
});

describe('resolveRoles', () => {
	const resolveAssignees = (id: string, events: NostrEvent[], trusted: string[]) => resolveRoles({ id, pubkey: 'author', kind: 1621 }, events, trusted).assignees;
	const role = (o: Partial<NostrEvent> & { p?: string[]; e?: string[]; tags?: string[][] }) =>
		ev({
			kind: 1985,
			pubkey: 'm1',
			...o,
			tags: o.tags ?? [['L', 'role'], ['l', 'assignee', 'role'], ...(o.e ?? ['i1']).map((id) => ['e', id, 'wss://r']), ...(o.p ?? []).map((p) => ['p', p])]
		});
	const A = 'b'.repeat(64);
	const B = 'c'.repeat(64);
	it('newest maintainer list wins, an empty list clears', () => {
		expect(resolveAssignees('i1', [role({ p: [A], created_at: 1 }), role({ p: [A, B], created_at: 2 })], ['m1'])).toEqual([A, B]);
		expect(resolveAssignees('i1', [role({ p: [A], created_at: 1 }), role({ p: [], created_at: 2 })], ['m1'])).toEqual([]);
	});
	it('breaks a created_at tie by the lowest id', () => {
		expect(resolveAssignees('i1', [role({ id: 'b', p: [B] }), role({ id: 'a', p: [A] })], ['m1'])).toEqual([A]);
	});
	it('ignores non-maintainers (the issue author too), other targets, several targets and other roles', () => {
		const events = [
			role({ pubkey: 'author', p: [B], created_at: 9 }),
			role({ e: ['i2'], p: [B], created_at: 9 }),
			role({ e: ['i1', 'i2'], p: [B], created_at: 9 }),
			role({ tags: [['L', 'role'], ['l', 'reviewer', 'role'], ['e', 'i1'], ['p', B]], created_at: 9 }),
			role({ tags: [['L', 'role'], ['l', 'assignee', 'role'], ['l', 'reviewer', 'role'], ['e', 'i1'], ['p', B]], created_at: 9 }),
			role({ tags: [['l', 'assignee', 'role'], ['e', 'i1'], ['p', B]], created_at: 9 }),
			role({ p: [A], created_at: 1 })
		];
		expect(resolveAssignees('i1', events, ['m1'])).toEqual([A]);
	});
	it('does not read #t label events as role events', () => {
		expect(resolveAssignees('i1', [ev({ kind: 1985, pubkey: 'm1', tags: [['L', '#t'], ['l', 'bug', '#t'], ['e', 'i1'], ['p', A]] })], ['m1'])).toEqual([]);
	});
	const rev = (o: { pubkey?: string; p: string[]; created_at?: number }) =>
		role({ pubkey: o.pubkey ?? 'm1', created_at: o.created_at ?? 1, tags: [['L', 'role'], ['l', 'reviewer', 'role'], ['e', 'i1'], ...o.p.map((p) => ['p', p])] });
	const pr = { id: 'i1', pubkey: 'author', kind: 1618 };
	it('resolveRoles reads reviewers on a PR set by its author', () => {
		expect(resolveRoles(pr, [rev({ pubkey: 'author', p: [A] })], ['m1'])).toEqual({ assignees: [], reviewers: [A] });
		expect(resolveRoles({ ...pr, kind: 1617 }, [rev({ pubkey: 'm1', p: [B] })], ['m1']).reviewers).toEqual([B]);
	});
	it('resolveRoles ignores reviewers on an issue', () => {
		expect(resolveRoles({ ...pr, kind: 1621 }, [rev({ pubkey: 'm1', p: [A] })], ['m1']).reviewers).toEqual([]);
	});
	it('resolveRoles ignores a reviewer list by a non-author non-maintainer', () => {
		expect(resolveRoles(pr, [rev({ pubkey: 'm1', p: [A], created_at: 1 }), rev({ pubkey: 'stranger', p: [B], created_at: 5 })], ['m1']).reviewers).toEqual([A]);
	});
	it('resolveRoles: author cannot set assignees', () => {
		expect(resolveRoles(pr, [role({ pubkey: 'author', p: [A] })], ['m1']).assignees).toEqual([]);
	});
	it('assignee and reviewer lists are independent', () => {
		expect(resolveRoles(pr, [role({ p: [A], created_at: 1 }), rev({ pubkey: 'm1', p: [B], created_at: 2 })], ['m1'])).toEqual({ assignees: [A], reviewers: [B] });
	});
	it('loadIssues fills assignees from the status query', async () => {
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: ['wss://a'], trusted: [PK, 'm1'] };
		h.query.mockResolvedValueOnce([ev({ kind: 1621, id: 'i1' })]).mockResolvedValueOnce([role({ p: [A] })]);
		const [issue] = await loadIssues(repo);
		expect(issue.assignees).toEqual([A]);
		expect(issue.labels).toEqual([]);
	});
});

describe('publishRole', () => {
	const publishAssignees = (id: string, repo: any, ps: string[]) => publishRole(id, 'assignee', repo, ps);
	it('publishes the full list as one role event to the repo relays', async () => {
		h.publish.mockResolvedValueOnce({ event: {} });
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: ['wss://a'], trusted: [PK] };
		await publishAssignees('i1', repo, ['b'.repeat(64)]);
		const [template, relays] = h.publish.mock.calls[0];
		expect(template.kind).toBe(1985);
		expect(template.tags).toEqual([['L', 'role'], ['l', 'assignee', 'role'], ['e', 'i1', 'wss://a'], ['p', 'b'.repeat(64)]]);
		expect(relays).toContain('wss://a/');
	});
	it('publishRole emits l reviewer role', async () => {
		h.publish.mockResolvedValueOnce({ event: {} });
		await publishRole('i1', 'reviewer', { coord: `30617:${PK}:kb`, name: 'K', relays: [], trusted: [PK] }, ['b'.repeat(64)]);
		expect(h.publish.mock.calls[0][0].tags).toEqual([['L', 'role'], ['l', 'reviewer', 'role'], ['e', 'i1'], ['p', 'b'.repeat(64)]]);
	});
	it('publishRole keeps assignee and reviewer timestamps independent', async () => {
		h.publish.mockResolvedValue({ event: {} });
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: [], trusted: [PK] };
		const now = Math.floor(Date.now() / 1000);
		await publishRole('i7', 'assignee', repo, []);
		await publishRole('i7', 'reviewer', repo, []);
		const [a, r] = h.publish.mock.calls.map((c) => c[0].created_at);
		expect(a).toBeLessThanOrEqual(now + 1);
		expect(r).toBeLessThanOrEqual(now + 1);
	});
	it('gives two lists for one issue in the same second distinct, rising timestamps', async () => {
		h.publish.mockResolvedValue({ event: {} });
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: [], trusted: [PK] };
		await publishAssignees('i9', repo, []);
		await publishAssignees('i9', repo, []);
		const [a, b] = h.publish.mock.calls.map((c) => c[0].created_at);
		expect(b).toBeGreaterThan(a);
	});
});

describe('loadIssues status failure', () => {
	it('rejects instead of reporting every issue open when the status query fails', async () => {
		const repo = { coord: `30617:${PK}:kb`, name: 'K', relays: ['wss://a'], trusted: [PK] };
		h.query.mockResolvedValueOnce([ev({ kind: 1621, id: 'i1' })]).mockRejectedValueOnce(new Error('timeout'));
		await expect(loadIssues(repo)).rejects.toThrow('timeout');
		expect(h.query.mock.calls[1][1]).toMatchObject({ requireRelay: true });
	});
});

describe('loadIssuesById', () => {
	const M = 'd'.repeat(64);
	const OTHER = 'c'.repeat(64);
	const coord = `30617:${PK}:kb`;
	// answers by kind, so the order of parallel queries does not matter
	const relay = (r: { issues?: NostrEvent[]; repos?: NostrEvent[]; status?: NostrEvent[] | Error }) =>
		h.query.mockImplementation(async (f: any) => {
			if (f.kinds[0] === 1621) return (r.issues ?? []).filter((e) => f.kinds.includes(e.kind));
			if (f.kinds[0] === 30617) return (r.repos ?? []).filter((e) => e.pubkey === f.authors[0]);
			if (r.status instanceof Error) throw r.status;
			return r.status ?? [];
		});
	const st = (kind: number, pubkey: string, created_at = 2) => ev({ kind, pubkey, created_at, id: `${kind}${pubkey}`, tags: [['e', 'i1']] });

	it('loadIssuesById reads PRs', async () => {
		relay({ issues: [ev({ kind: 1618, id: 'i1', tags: [['a', coord], ['subject', 'P']] })], repos: [ev({ kind: 30617, tags: [['d', 'kb']] })] });
		const r = (await loadIssuesById(['i1'], ['wss://a'])).get('i1');
		expect(r?.issue).toMatchObject({ kind: 1618, subject: 'P' });
		expect(h.query.mock.calls.find((c: any) => c[0].ids)?.[0].kinds).toEqual([1621, 1618, 1617]);
	});
	it('returns an empty map when not found', async () => {
		relay({});
		expect((await loadIssuesById(['i1'], ['wss://a'])).size).toBe(0);
	});
	it("counts a maintainer's status and names the repo", async () => {
		relay({
			issues: [ev({ kind: 1621, id: 'i1', pubkey: OTHER, tags: [['a', '1:z:q'], ['a', coord], ['subject', 'S']] })],
			repos: [ev({ kind: 30617, tags: [['d', 'kb'], ['name', 'K'], ['maintainers', M]] })],
			status: [st(1632, M)]
		});
		const r = (await loadIssuesById(['i1'], ['wss://a'])).get('i1');
		expect(r?.repo?.coord).toBe(coord);
		expect(r?.statusKnown).toBe(true);
		expect(r?.issue).toMatchObject({ subject: 'S', repo: coord, status: 'closed' });
	});
	it('without an announcement only the author counts', async () => {
		relay({ issues: [ev({ kind: 1621, id: 'i1', pubkey: OTHER, tags: [['a', coord]] })], status: [st(1631, OTHER, 1), st(1632, M, 5)] });
		const r = (await loadIssuesById(['i1'], ['wss://a'])).get('i1');
		expect(r?.repo).toBeNull();
		expect(r?.issue).toMatchObject({ repo: coord, status: 'resolved' });
	});
	it('prefers a linked repo over the first a tag and does not load its announcement', async () => {
		const linked = { coord: `30617:${M}:kb`, name: 'Linked', relays: ['wss://l/'], trusted: [M, PK] };
		relay({ issues: [ev({ kind: 1621, id: 'i1', pubkey: OTHER, tags: [['a', `30617:${OTHER}:kb`], ['a', coord]] })], status: [st(1632, PK)] });
		const r = (await loadIssuesById(['i1'], ['wss://a'], [linked])).get('i1');
		expect(r?.repo).toBe(linked);
		expect(r?.issue).toMatchObject({ repo: linked.coord, status: 'closed' });
		expect(h.query.mock.calls.some(([f]) => f.kinds[0] === 30617)).toBe(false);
	});
	it('falls back to the first a tag whose announcement loads', async () => {
		relay({
			issues: [ev({ kind: 1621, id: 'i1', pubkey: OTHER, tags: [['a', `30617:${OTHER}:kb`], ['a', coord]] })],
			repos: [ev({ kind: 30617, tags: [['d', 'kb'], ['name', 'K']] })]
		});
		expect((await loadIssuesById(['i1'], ['wss://a'])).get('i1')?.repo?.coord).toBe(coord);
	});
	it('marks the status unknown when the status query fails', async () => {
		relay({ issues: [ev({ kind: 1621, id: 'i1' })], status: new Error('timeout') });
		expect((await loadIssuesById(['i1'], ['wss://a'])).get('i1')?.statusKnown).toBe(false);
	});
	it('reads many issues with one issue query and one status query, each announcement once', async () => {
		const tags = [['a', coord]];
		relay({
			issues: [ev({ kind: 1621, id: 'i1', tags }), ev({ kind: 1621, id: 'i2', tags })],
			repos: [ev({ kind: 30617, tags: [['d', 'kb']] })]
		});
		const cache = new Map();
		const r = await loadIssuesById(['i1', 'i2'], ['wss://a'], [], cache);
		expect(r.size).toBe(2);
		await loadIssuesById(['i1'], ['wss://a'], [], cache);
		const kinds = h.query.mock.calls.map(([f]) => f.kinds[0]);
		expect(kinds.filter((k) => k === 1621)).toHaveLength(2);
		expect(kinds.filter((k) => k === 30617)).toHaveLength(1);
		expect(kinds.filter((k) => k === 1630)).toHaveLength(2);
		expect(h.query.mock.calls[0][0].ids).toEqual(['i1', 'i2']);
	});
});

describe('issue/PR links', () => {
	const M = 'd'.repeat(64);
	const STRANGER = 'e'.repeat(64);
	const I = '1'.repeat(64);
	const P1 = '2'.repeat(64);
	const P2 = '3'.repeat(64);
	const P3 = '4'.repeat(64);
	const coord = `30617:${PK}:kb`;
	const repo = { coord, name: 'K', relays: ['wss://r/'], trusted: [PK, M] };
	const issue = (id = I, o: Partial<NostrEvent> = {}) => ev({ kind: 1621, id, ...o, tags: [['a', coord], ['subject', `I${id[0]}`], ...(o.tags ?? [])] });
	const pr = (id: string, o: Partial<NostrEvent> = {}) =>
		ev({ kind: 1618, id, pubkey: STRANGER, ...o, tags: [['a', coord], ['subject', `S${id[0]}`], ...(o.tags ?? [])] });
	const comment = (pubkey: string, q: string, on = I) => ev({ kind: 1111, pubkey, id: `c${pubkey}${q}`, tags: [['E', on], ['q', q]] });
	/** an in-memory relay holding `events`; `fail`: link queries (#q) time out */
	const relay = (events: NostrEvent[], fail = false) =>
		h.query.mockImplementation(async (f: any) => {
			if (fail && f['#q']) throw new Error('timeout');
			return events.filter((e) => matchFilter(f, e));
		});
	const linksOf = async (id: string) => (await loadIssuesById([id], ['wss://a'], [repo])).get(id)?.links;

	it('issue: links a PR that quotes it, with the PR status', async () => {
		relay([issue(), pr(P1, { tags: [['q', I]] }), ev({ kind: 1631, id: 's1', pubkey: M, tags: [['e', P1]] })]);
		expect(await linksOf(I)).toEqual([{ id: P1, pubkey: STRANGER, kind: 1618, subject: 'S2', status: 'resolved' }]);
	});
	it("issue: links a PR quoted in a maintainer's or the PR author's comment, not a stranger's", async () => {
		relay([issue(), pr(P1), pr(P2, { pubkey: M }), pr(P3), comment(M, P1), comment(STRANGER, P2), comment(STRANGER, P3)]);
		expect((await linksOf(I))?.map((p) => p.id)).toEqual([P1, P3]);
	});
	it('issue: ignores a quoting PR of another repo', async () => {
		relay([issue(), ev({ kind: 1618, id: P1, tags: [['a', `30617:${STRANGER}:kb`], ['q', I]] })]);
		expect(await linksOf(I)).toEqual([]);
	});
	it('PR: shows the issue it quotes, with the issue status', async () => {
		relay([issue(), pr(P1, { tags: [['q', I]] }), ev({ kind: 1632, id: 's1', pubkey: M, tags: [['e', I]] })]);
		expect(await linksOf(P1)).toEqual([{ id: I, pubkey: PK, kind: 1621, subject: 'I1', status: 'closed' }]);
	});
	it("PR: shows the issue whose maintainer comment quotes it; a stranger's comment or a quoted PR does not count", async () => {
		relay([issue(), issue(P3), pr(P1), pr(P2, { tags: [['q', P1]] }), comment(M, P1), comment('f'.repeat(64), P1, P3)]);
		expect((await linksOf(P1))?.map((p) => p.id)).toEqual([I]);
	});
	it('loadIssues: links for shown items only (open issues, open PRs), not from the cache alone', async () => {
		const closed = '5'.repeat(64);
		relay([issue(), issue(closed), pr(P1, { tags: [['q', I], ['q', closed]] }), ev({ kind: 1632, id: 's1', pubkey: M, tags: [['e', closed]] })]);
		const items = await loadIssues(repo);
		expect(items.find((i) => i.id === I)?.links?.map((p) => p.id)).toEqual([P1]);
		expect(items.find((i) => i.id === closed)?.links).toBeUndefined();
		expect(items.find((i) => i.id === P1)?.links?.map((p) => [p.id, p.status])).toEqual([[I, 'open'], [closed, 'closed']]);
		h.query.mockClear();
		expect((await loadIssues(repo, 'only')).every((i) => !i.links)).toBe(true);
		expect(h.query.mock.calls.some(([f]) => f['#q'])).toBe(false);
	});
	it('reports unknown (undefined) when the lookup fails, so the card keeps its links', async () => {
		relay([issue()], true);
		expect(await linksOf(I)).toBeUndefined();
	});
});

describe('issueUrl', () => {
	it('builds a gitworkshop link', () => {
		const url = issueUrl({ id: 'b'.repeat(64), pubkey: PK, subject: '', body: '', labels: [], repo: `30617:${PK}:kb`, createdAt: 1, status: 'open' });
		expect(url).toMatch(new RegExp(`^https://gitworkshop.dev/${NPUB}/kb/issues/nevent1`));
	});
	it('issueUrl of a PR uses /prs/', () => {
		expect(issueUrl({ id: 'b'.repeat(64), repo: `30617:${PK}:kb`, kind: 1618 })).toMatch(new RegExp(`/kb/prs/nevent1`));
		expect(issueUrl({ id: 'b'.repeat(64), repo: `30617:${PK}:kb`, kind: 1617 })).toMatch(new RegExp(`/kb/prs/nevent1`));
	});
	it('returns an empty string for an invalid coordinate or id and encodes the identifier', () => {
		const base = { pubkey: PK, subject: '', body: '', labels: [], createdAt: 1, status: 'open' as const };
		expect(issueUrl({ ...base, id: 'b'.repeat(64), repo: '30617:nothex:kb' })).toBe('');
		expect(issueUrl({ ...base, id: 'nothex', repo: `30617:${PK}:kb` })).toBe('');
		expect(issueUrl({ ...base, id: 'b'.repeat(64), repo: `30617:${PK}:a/b` })).toContain('/a%2Fb/issues/');
	});
});

describe('loadUserRepos', () => {
	const OTHER = 'b'.repeat(64);
	const repo = (pubkey: string, d: string, name?: string, created_at = 1) =>
		ev({ kind: 30617, pubkey, created_at, tags: [['d', d], ...(name ? [['name', name]] : [])] });
	/** Answers by kind: lists, own repos (authors = [PK]) and followed announcements. */
	const relayWith = (lists: NostrEvent[], own: NostrEvent[], followed: NostrEvent[] = []) =>
		h.query.mockImplementation(async (f: any) =>
			f.kinds.includes(10317) ? lists : f.authors?.length === 1 && f.authors[0] === PK && !f['#d'] ? own : followed
		);

	it('reads own repos from the grasp list relays, newest per d, name else d', async () => {
		relayWith(
			[ev({ kind: 10317, tags: [['g', 'wss://grasp.example']] })],
			[repo(PK, 'b-repo', 'Beta', 1), repo(PK, 'a-repo', 'Old', 1), repo(PK, 'a-repo', 'Alpha', 2), repo(PK, 'c-repo')]
		);
		const { own, followed } = await loadUserRepos(PK);
		expect(own.map((r) => r.name)).toEqual(['Alpha', 'Beta', 'c-repo']);
		expect(own[0]).toEqual({ coord: `30617:${PK}:a-repo`, relay: 'wss://grasp.example', name: 'Alpha' });
		expect(followed).toEqual([]);
		const ownCall = h.query.mock.calls.find((c) => c[0].kinds?.[0] === 30617)!;
		expect(ownCall[1]).toMatchObject({ requireRelay: true });
		expect(ownCall[1].relays).toContain('wss://grasp.example/');
	});

	it('falls back to the ngit relay without a grasp list', async () => {
		relayWith([], [repo(PK, 'kb', 'KB')]);
		const { own } = await loadUserRepos(PK);
		expect(own[0].relay).toBe(GIT_FALLBACK_RELAY);
		expect(h.query.mock.calls[0][1].relays).toContain(`${GIT_FALLBACK_RELAY}/`);
	});

	it('lists followed repos without own and invalid ones; unknown announcement falls back to the id', async () => {
		relayWith(
			[ev({ kind: 10018, tags: [['a', `30617:${OTHER}:known`], ['a', `30617:${OTHER}:gone`], ['a', `30617:${PK}:mine`], ['a', 'junk'], ['a', `30023:${OTHER}:x`]] })],
			[repo(PK, 'mine', 'Mine')],
			[repo(OTHER, 'known', 'Known')]
		);
		const { followed } = await loadUserRepos(PK);
		expect(followed.map((r) => [r.coord, r.name])).toEqual([
			[`30617:${OTHER}:gone`, 'gone'],
			[`30617:${OTHER}:known`, 'Known']
		]);
	});

	it('ignores a relay that is not wss:// (not queried, not a repo tag hint)', async () => {
		relayWith([ev({ kind: 10317, tags: [['g', 'ws://evil.internal'], ['g', 'wss://ok.example']] })], [repo(PK, 'kb', 'KB')]);
		const { own } = await loadUserRepos(PK);
		const ownCall = h.query.mock.calls.find((c) => c[0].kinds?.[0] === 30617)!;
		expect(ownCall[1].relays.join()).not.toContain('evil.internal');
		expect(own[0]).toEqual({ coord: `30617:${PK}:kb`, name: 'KB' });
	});

	it('rejects when a lookup fails', async () => {
		h.query.mockRejectedValue(new Error('offline'));
		await expect(loadUserRepos(PK)).rejects.toThrow('offline');
	});
});

describe('publishIssue', () => {
	it('signs a kind 1621 on the repo with subject and owner, on the repo relays, and returns it as an open issue', async () => {
		h.publish.mockImplementation(async (t) => ({ event: { ...t, id: 'i'.repeat(64), pubkey: 'b'.repeat(64), sig: '' }, acceptedBy: ['wss://git'] }));
		const repo = { coord: `30617:${PK}:kb`, name: 'kb', relays: ['wss://git'], trusted: [PK] };

		const issue = await publishIssue(repo, 'Neu', 'Text');

		const [template, relays] = h.publish.mock.calls[0];
		expect(template.kind).toBe(1621);
		expect(template.tags).toEqual(expect.arrayContaining([['a', repo.coord], ['p', PK], ['subject', 'Neu']]));
		expect(template.content).toBe('Text');
		expect(relays).toContain('wss://git/'); // hintRelays normalizes
		expect(issue).toMatchObject({ id: 'i'.repeat(64), subject: 'Neu', body: 'Text', repo: repo.coord, status: 'open' });
	});
});

describe('issueParticipants', () => {
	it('lists the opener first, then commenters, once each, hex only', () => {
		const B = 'b'.repeat(64);
		expect(issueParticipants(PK, [B, PK, 'Dev User', B])).toEqual([PK, B]);
	});
});
