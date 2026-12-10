import { nip19, type NostrEvent } from 'nostr-tools';
import type { IssueStatus, RepoLink } from '$lib/classes/BoardModel';
import { hintRelays, publish, query } from './pool';

// NIP-34 kinds as named constants; the app signs ISSUE and LABEL (assignee and reviewer lists), listed by hand in NIP46_PERMISSIONS.
const REPO_ANNOUNCEMENT = 30617;
const GRASP_LIST = 10317; // NIP-34 user grasp list
const GIT_REPOS_LIST = 10018; // NIP-51 followed git repositories
export const ISSUE = 1621;
export const PR = 1618;
export const PATCH = 1617; // only root patches (`["t","root"]`) are tracked
export const TRACKER_KINDS = [ISSUE, PR, PATCH];
export const STATUS_BY_KIND: Record<number, IssueStatus> = {
	1630: 'open',
	1631: 'resolved',
	1632: 'closed',
	1633: 'draft'
};
const LABEL = 1985; // NIP-32: labels added after the issue was opened

/** Live filter for everything that changes a tracker card after it was read: status, labels and roles. */
export const trackedFilter = (ids: string[], since: number) => ({
	kinds: [...Object.keys(STATUS_BY_KIND).map(Number), LABEL],
	'#e': ids,
	since
});

export interface Repo {
	coord: string;
	name: string;
	relays: string[];
	trusted: string[];
}
export interface Issue {
	id: string;
	pubkey: string;
	subject: string;
	body: string;
	labels: string[];
	assignees: string[];
	reviewers: string[];
	repo: string;
	createdAt: number;
	status: IssueStatus;
	kind: number; // ISSUE, PR or PATCH
	links?: LinkedItem[]; // from loadIssues, inbox items only: linked PRs of an issue, linked issues of a PR
}

const tagValues = (e: NostrEvent, name: string): string[] =>
	e.tags.filter((t) => t[0] === name).flatMap((t) => t.slice(1));
const tagValue = (e: NostrEvent, name: string): string | undefined => tagValues(e, name)[0];

const coordOf = (pubkey: string, identifier: string) => `${REPO_ANNOUNCEMENT}:${pubkey}:${identifier}`;

function splitCoord(coord: string): { pubkey: string; identifier: string } | null {
	const [kind, pubkey, ...rest] = coord.split(':');
	return kind === String(REPO_ANNOUNCEMENT) && /^[0-9a-f]{64}$/.test(pubkey ?? '') && rest.join(':')
		? { pubkey, identifier: rest.join(':') }
		: null;
}

/** Everyone involved in an issue, like gitworkshop shows them: the opener first, then commenters (hex pubkeys only, once each). */
export const issueParticipants = (opener: string | undefined, commenters: string[]): string[] =>
	[...new Set([opener, ...commenters])].filter((pk): pk is string => !!pk && /^[0-9a-f]{64}$/.test(pk));

export const GIT_FALLBACK_RELAY = 'wss://relay.ngit.dev';

export interface RepoChoice extends RepoLink {
	name: string;
}

const newest = (events: NostrEvent[]) => events.sort((a, b) => b.created_at - a.created_at)[0];
const byName = (a: RepoChoice, b: RepoChoice) => a.name.localeCompare(b.name);

/** Own repos (announcements by `pubkey`) and followed repos (kind 10018) on the user's git relays. Rejects when a lookup fails. */
export async function loadUserRepos(pubkey: string): Promise<{ own: RepoChoice[]; followed: RepoChoice[] }> {
	const lists = await query(
		{ kinds: [GRASP_LIST, GIT_REPOS_LIST], authors: [pubkey] },
		{ relays: hintRelays([GIT_FALLBACK_RELAY]), requireRelay: true }
	);
	const grasp = newest(lists.filter((e) => e.kind === GRASP_LIST));
	const follows = newest(lists.filter((e) => e.kind === GIT_REPOS_LIST));
	const gitRelays = tagValues(grasp ?? ({ tags: [] } as unknown as NostrEvent), 'g');
	const hint = (gitRelays.length ? gitRelays : [GIT_FALLBACK_RELAY])[0];
	const relay = hint.startsWith('wss://') ? hint : undefined; // ends up in the published board's repo tag
	const relays = hintRelays(gitRelays.length ? gitRelays : [GIT_FALLBACK_RELAY]);
	// newest announcement per coordinate
	const latest = (events: NostrEvent[]) => {
		const map = new Map<string, NostrEvent>();
		for (const e of events.sort((a, b) => a.created_at - b.created_at)) {
			const d = tagValue(e, 'd');
			if (d) map.set(coordOf(e.pubkey, d), e);
		}
		return map;
	};
	const choice = (coord: string, e?: NostrEvent): RepoChoice => ({
		coord,
		...(relay ? { relay } : {}),
		name: (e && tagValue(e, 'name')) || (splitCoord(coord)?.identifier ?? coord)
	});

	const ownEvents = latest(await query({ kinds: [REPO_ANNOUNCEMENT], authors: [pubkey] }, { relays, requireRelay: true }));
	const own = [...ownEvents].map(([coord, e]) => choice(coord, e)).sort(byName);

	const followedCoords = [...new Set(follows ? tagValues(follows, 'a') : [])].filter((c) => {
		const parts = splitCoord(c);
		return parts && parts.pubkey !== pubkey;
	});
	if (!followedCoords.length) return { own, followed: [] };
	const parts = followedCoords.map((c) => splitCoord(c)!);
	const found = latest(
		await query(
			{ kinds: [REPO_ANNOUNCEMENT], authors: [...new Set(parts.map((p) => p.pubkey))], '#d': [...new Set(parts.map((p) => p.identifier))] },
			{ relays, requireRelay: true }
		)
	);
	return { own, followed: followedCoords.map((c) => choice(c, found.get(c))).sort(byName) };
}

/** Accepts an naddr, a nostr://<npub>/<relay>/<id> URL or a gitworkshop.dev/<npub>/<id> link. */
export function parseRepoRef(input: string): RepoLink | null {
	const text = input.trim();
	try {
		if (text.startsWith('naddr1') || text.startsWith('nostr:naddr1')) {
			const d = nip19.decode(text.replace(/^nostr:/, ''));
			if (d.type !== 'naddr' || d.data.kind !== REPO_ANNOUNCEMENT) return null;
			const { pubkey, identifier, relays } = d.data;
			return { coord: coordOf(pubkey, identifier), ...(relays?.[0] ? { relay: relays[0] } : {}) };
		}
		const url = new URL(text);
		const parts = url.pathname.split('/').filter(Boolean);
		// nostr://<npub>/<relay>/<id> parses with the npub as host
		const [npub, ...rest] = url.protocol === 'nostr:' ? [url.hostname, ...parts] : parts;
		const d = nip19.decode(npub ?? '');
		if (d.type !== 'npub' || !rest.length) return null;
		// only nostr:// carries a relay segment; an https link may continue after the id (/issues, ...)
		const nostr = url.protocol === 'nostr:';
		const identifier = nostr ? rest[rest.length - 1] : rest[0];
		const relay = nostr && rest.length > 1 ? `wss://${rest[0]}` : undefined;
		return { coord: coordOf(d.data, identifier), ...(relay ? { relay } : {}) };
	} catch {
		return null;
	}
}

export function resolveStatus(
	issue: { id: string; pubkey: string },
	statusEvents: NostrEvent[],
	trusted: string[]
): IssueStatus {
	const latest = statusEvents
		.filter(
			(e) =>
				e.kind in STATUS_BY_KIND &&
				tagValues(e, 'e').includes(issue.id) &&
				(e.pubkey === issue.pubkey || trusted.includes(e.pubkey))
		)
		.sort((a, b) => b.created_at - a.created_at)[0];
	return latest ? STATUS_BY_KIND[latest.kind] : 'open';
}

/** `cache`: see `query`; display reads only. */
export async function loadRepo(link: RepoLink, extraRelays: string[] = [], cache?: 'only' | 'also'): Promise<Repo | null> {
	const parsed = splitCoord(link.coord);
	if (!parsed) return null;
	const events = await query(
		{ kinds: [REPO_ANNOUNCEMENT], authors: [parsed.pubkey], '#d': [parsed.identifier] },
		{ relays: hintRelays([...(link.relay ? [link.relay] : []), ...extraRelays]), cache }
	);
	const announcement = events.sort((a, b) => b.created_at - a.created_at)[0];
	if (!announcement) return null;
	return {
		coord: link.coord,
		name: tagValue(announcement, 'name') ?? parsed.identifier,
		// untrusted (may come from a pasted naddr): same guard as every other hint relay
		relays: hintRelays(tagValues(announcement, 'relays')),
		// one level only: maintainers of maintainers do not count
		trusted: [...new Set([announcement.pubkey, ...tagValues(announcement, 'maintainers')])]
	};
}

/** Labels from kind 1985 events (`["l", <label>, "#t"]`) on the issue; same trust rule as the status. NIP-32 has no un-label, so they only add. */
function laterLabels(issue: { id: string; pubkey: string }, events: NostrEvent[], trusted: string[]): string[] {
	return events
		.filter(
			(e) =>
				e.kind === LABEL &&
				tagValues(e, 'e').includes(issue.id) &&
				(e.pubkey === issue.pubkey || trusted.includes(e.pubkey))
		)
		.sort((a, b) => a.created_at - b.created_at)
		.flatMap((e) => e.tags.filter((t) => t[0] === 'l' && t[2] === '#t' && t[1]).map((t) => t[1]));
}

const firstValues = (e: NostrEvent, name: string) => e.tags.filter((t) => t[0] === name && t[1]).map((t) => t[1]);

export type Role = 'assignee' | 'reviewer';

/** The newest valid list of one role on the target (tie: lowest id), hex pubkeys only. */
function roleList(targetId: string, role: Role, events: NostrEvent[], mayWrite: (pubkey: string) => boolean): string[] {
	const list = events
		.filter((e) => {
			if (e.kind !== LABEL || !mayWrite(e.pubkey) || !firstValues(e, 'L').includes('role')) return false;
			const roles = e.tags.filter((t) => t[0] === 'l' && t[2] === 'role');
			const targets = firstValues(e, 'e');
			return roles.length === 1 && roles[0][1] === role && targets.length === 1 && targets[0] === targetId;
		})
		.sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))[0];
	return list ? [...new Set(firstValues(list, 'p'))].filter((pk) => /^[0-9a-f]{64}$/.test(pk)) : [];
}

/**
 * Assignees and reviewers as the wiki article `edufeed-git-assignees-reviewers` defines them: per role the newest kind 1985
 * with `L role`, exactly one `l` role and exactly one `e` (the target). Assignee lists count only when a maintainer signed
 * them (anyone can be on the list); reviewer lists only on PRs and patches, signed by a maintainer or the target's author.
 */
export function resolveRoles(
	target: { id: string; pubkey: string; kind: number },
	events: NostrEvent[],
	trusted: string[]
): { assignees: string[]; reviewers: string[] } {
	const reviewable = target.kind === PR || target.kind === PATCH;
	return {
		assignees: roleList(target.id, 'assignee', events, (pk) => trusted.includes(pk)),
		reviewers: reviewable ? roleList(target.id, 'reviewer', events, (pk) => trusted.includes(pk) || pk === target.pubkey) : []
	};
}

// created_at is whole seconds and a tie goes to the lowest id: two edits in one second need distinct timestamps
const lastRoleAt = new Map<string, number>();

/** Publishes the full list of one role on a target (an empty list clears it); rejects when no relay accepts it. */
export async function publishRole(targetId: string, role: Role, repo: Repo, pubkeys: string[]): Promise<void> {
	const relay = repo.relays[0];
	const tags = [['L', 'role'], ['l', role, 'role'], relay ? ['e', targetId, relay] : ['e', targetId], ...pubkeys.map((p) => ['p', p])];
	const key = `${targetId}:${role}`;
	const created_at = Math.max(Math.floor(Date.now() / 1000), (lastRoleAt.get(key) ?? 0) + 1);
	lastRoleAt.set(key, created_at);
	await publish({ kind: LABEL, created_at, tags, content: '' }, hintRelays(repo.relays));
}

/** Issues, PRs and root patches; a follow-up patch belongs to its root. */
export const isTrackable = (e: NostrEvent): boolean =>
	e.kind === ISSUE || e.kind === PR || (e.kind === PATCH && e.tags.some((t) => t[0] === 't' && t[1] === 'root'));

/** The `subject` tag; for a patch without one the `Subject:` line of the format-patch, without its `[PATCH …]` prefix. */
export function subjectOf(e: NostrEvent): string {
	const tagged = tagValue(e, 'subject');
	if (tagged || e.kind !== PATCH) return tagged ?? '';
	const line = e.content.match(/^Subject:\s*(.*)$/m)?.[1];
	return line?.replace(/^\[[^\]]*\]\s*/, '').trim() || 'Patch';
}

/** The content; for a patch the commit message between the header block and the diff. */
export function bodyOf(e: NostrEvent): string {
	if (e.kind !== PATCH) return e.content;
	const lines = e.content.split('\n');
	const start = lines.findIndex((l) => l.trim() === '') + 1;
	if (start <= 0) return '';
	const end = lines.findIndex((l, i) => i >= start && (l.startsWith('---') || l.startsWith('diff --git')));
	return lines.slice(start, end < 0 ? undefined : end).join('\n').trim();
}

const STATUS_LABEL: Record<IssueStatus, string> = { open: 'offen', draft: 'Entwurf', resolved: 'erledigt', closed: 'geschlossen' };
/** German status label; a resolved PR or patch was merged. */
export const statusLabel = (status: IssueStatus, kind: number): string =>
	status === 'resolved' && (kind === PR || kind === PATCH) ? 'gemergt' : STATUS_LABEL[status];

function toIssue(e: NostrEvent, repo: string, statusEvents: NostrEvent[], trusted: string[]): Issue {
	return {
		id: e.id,
		pubkey: e.pubkey,
		subject: subjectOf(e),
		body: bodyOf(e),
		labels: [...new Set([...tagValues(e, 't'), ...laterLabels(e, statusEvents, trusted)])],
		...resolveRoles(e, statusEvents, trusted),
		repo,
		createdAt: e.created_at,
		status: resolveStatus(e, statusEvents, trusted),
		kind: e.kind
	};
}

// requireRelay: a failed query must not read as "no status events", which would make every issue open
const loadStatusEvents = (ids: string[], relays: string[], cache?: 'only' | 'also') =>
	ids.length
		? query({ kinds: [...Object.keys(STATUS_BY_KIND).map(Number), LABEL], '#e': ids }, { relays, requireRelay: true, cache, paginate: true })
		: Promise.resolve([]);

/** The repo's own coordinate plus the same identifier under every trusted pubkey. */
export function repoCoords(repo: Repo): string[] {
	const { identifier } = splitCoord(repo.coord) ?? { identifier: '' };
	return [...new Set([repo.coord, ...repo.trusted.map((pk) => coordOf(pk, identifier))])];
}

/** Rejects when the status events cannot be read. What the inbox shows (open issues, open and draft PRs) carries its links, except from the cache alone. */
export async function loadIssues(repo: Repo, cache?: 'only' | 'also'): Promise<Issue[]> {
	const { relays } = repo;
	const events = (await query({ kinds: TRACKER_KINDS, '#a': repoCoords(repo) }, { relays, cache, paginate: true })).filter(isTrackable);
	const statusEvents = await loadStatusEvents(
		events.map((e) => e.id),
		relays,
		cache
	);
	const issues = events.map((e) => toIssue(e, repo.coord, statusEvents, repo.trusted));
	const shown = new Set(issues.filter((i) => i.status === 'open' || (i.kind !== ISSUE && i.status === 'draft')).map((i) => i.id));
	if (cache === 'only' || !shown.size) return issues;
	const links = await loadLinks(events.filter((e) => shown.has(e.id)).map((event) => ({ event, repo })), relays).catch(() => null);
	return links ? issues.map((i) => (links.has(i.id) ? { ...i, links: links.get(i.id) } : i)) : issues;
}

/** A linked repo named by any of the coordinates, else the first coordinate whose announcement loads (once per cache). */
async function repoOf(coords: string[], linked: Repo[], relays: string[], cache: Map<string, Promise<Repo | null>>) {
	const match = linked.find((r) => repoCoords(r).some((c) => coords.includes(c)));
	if (match) return match;
	for (const coord of coords) {
		if (!cache.has(coord)) cache.set(coord, loadRepo({ coord }, relays).catch(() => null));
		const repo = await cache.get(coord);
		if (repo) return repo;
	}
	return null;
}

/**
 * Reads issues by id from one relay set: one issue query and one status query.
 * Rejects when the issue query fails (a failed query is not "issue missing").
 * `statusKnown` is false when the status query failed (the status shown is then a guess).
 */
export async function loadIssuesById(
	ids: string[],
	relays: string[],
	linked: Repo[] = [],
	repoCache = new Map<string, Promise<Repo | null>>()
): Promise<Map<string, { issue: Issue; repo: Repo | null; statusKnown: boolean; links?: LinkedItem[] }>> {
	// shortcut: requireRelay throws only if the query failed AND returned nothing, so after a partial failure ids that did not arrive count as missing; upgrade when per-relay results are needed.
	const events = (await query({ kinds: TRACKER_KINDS, ids }, { relays: hintRelays(relays), requireRelay: true })).filter(isTrackable);
	const withRepo = await Promise.all(
		events.map(async (e) => {
			const coords = tagValues(e, 'a').filter((a) => splitCoord(a));
			return { e, coords, repo: await repoOf(coords, linked, relays, repoCache) };
		})
	);
	let statusEvents: NostrEvent[] = [];
	let statusKnown = true;
	try {
		const repoRelays = withRepo.flatMap((r) => r.repo?.relays ?? []);
		statusEvents = await loadStatusEvents(events.map((e) => e.id), hintRelays([...relays, ...repoRelays]));
	} catch {
		statusKnown = false;
	}
	const withKnownRepo = withRepo.flatMap(({ e, repo }) => (repo ? [{ event: e, repo }] : []));
	const links = await loadLinks(withKnownRepo, hintRelays([...relays, ...withRepo.flatMap((r) => r.repo?.relays ?? [])])).catch(() => null);
	return new Map(
		withRepo.map(({ e, coords, repo }) => [
			e.id,
			{
				issue: toIssue(e, repo?.coord ?? coords[0] ?? '', statusEvents, repo?.trusted ?? []),
				repo,
				statusKnown,
				// undefined: not looked up or the lookup failed, keep what the card had
				links: links && repo ? (links.get(e.id) ?? []) : undefined
			}
		])
	);
}

/** An issue linked to a PR, or a PR (root patch) linked to an issue. */
export interface LinkedItem {
	id: string;
	pubkey: string;
	kind: number; // ISSUE on a PR, PR or PATCH on an issue
	subject: string;
	status: IssueStatus;
}

const COMMENT = 1111;
const quotes = (e: NostrEvent): string[] => tagValues(e, 'q').filter((v) => /^[0-9a-f]{64}$/.test(v));
const isPr = (e: NostrEvent) => e.kind !== ISSUE && isTrackable(e);

/**
 * Issue↔PR links, like GitHub's "Development" and "closes": a PR quotes the issue (`q`, from `nostr:nevent…` in its
 * text), or a comment on the issue quotes the PR and comes from a maintainer or the PR's author. Both must belong to
 * the item's repo. Per item (issue or PR/patch) the linked items of the other side. Rejects when a lookup fails.
 */
async function loadLinks(items: { event: NostrEvent; repo: Repo }[], relays: string[]): Promise<Map<string, LinkedItem[]>> {
	const result = new Map<string, LinkedItem[]>();
	if (!items.length) return result;
	const repoOf = new Map(items.map((i) => [i.event.id, i.repo]));
	const issueIds = items.filter((i) => i.event.kind === ISSUE).map((i) => i.event.id);
	const prIds = items.filter((i) => isPr(i.event)).map((i) => i.event.id);
	const opts = { relays, requireRelay: true, paginate: true };
	const none = Promise.resolve([] as NostrEvent[]);
	const [quoting, onIssues, quotingPrs] = await Promise.all([
		issueIds.length ? query({ kinds: [PR, PATCH], '#q': issueIds }, opts) : none,
		issueIds.length ? query({ kinds: [COMMENT], '#E': issueIds }, opts) : none,
		prIds.length ? query({ kinds: [COMMENT], '#q': prIds }, opts) : none
	]);
	const byId = new Map([...items.map((i) => i.event), ...quoting.filter(isPr)].map((e) => [e.id, e]));
	const comments = [...new Map([...onIssues, ...quotingPrs].map((c) => [c.id, c])).values()];
	const prs = [...byId.values()].filter(isPr);
	const wanted = [...prs.flatMap(quotes), ...comments.flatMap((c) => [...quotes(c), ...tagValues(c, 'E')])];
	const missing = [...new Set(wanted)].filter((id) => /^[0-9a-f]{64}$/.test(id) && !byId.has(id));
	if (missing.length) for (const e of await query({ kinds: TRACKER_KINDS, ids: missing }, opts)) byId.set(e.id, e);

	// edges issue id → PR ids; a comment counts from a maintainer of the item's repo or the PR's author
	const edges = new Map<string, Set<string>>();
	const add = (issueId: string, prId: string) => edges.set(issueId, (edges.get(issueId) ?? new Set()).add(prId));
	for (const pr of [...byId.values()].filter(isPr)) for (const id of quotes(pr)) add(id, pr.id);
	for (const c of comments)
		for (const issueId of tagValues(c, 'E'))
			for (const prId of quotes(c)) {
				const repo = repoOf.get(issueId) ?? repoOf.get(prId);
				const pr = byId.get(prId);
				if (repo && pr && (repo.trusted.includes(c.pubkey) || c.pubkey === pr.pubkey)) add(issueId, prId);
			}

	const inRepo = (e: NostrEvent, repo: Repo) => tagValues(e, 'a').some((a) => repoCoords(repo).includes(a));
	const pairs: [string, NostrEvent][] = []; // item id → linked event
	for (const [issueId, prSet] of edges)
		for (const prId of prSet) {
			const issue = byId.get(issueId);
			const pr = byId.get(prId);
			if (!issue || issue.kind !== ISSUE || !pr || !isPr(pr)) continue;
			for (const [item, other] of [[issue, pr], [pr, issue]]) {
				const repo = repoOf.get(item.id);
				if (repo && inRepo(other, repo)) pairs.push([item.id, other]);
			}
		}

	const statusEvents = await loadStatusEvents([...new Set(pairs.map(([, o]) => o.id))], relays);
	for (const item of items) {
		const linked = pairs.filter(([id]) => id === item.event.id).map(([, o]) => o);
		if (!linked.length) continue;
		result.set(
			item.event.id,
			[...new Map(linked.map((o) => [o.id, o])).values()]
				.sort((a, b) => a.created_at - b.created_at)
				.map((o) => ({ id: o.id, pubkey: o.pubkey, kind: o.kind, subject: subjectOf(o), status: resolveStatus(o, statusEvents, item.repo.trusted) }))
		);
	}
	return result;
}

/** Live filters for new links: PRs quoting the issues, comments on the issues, comments quoting the PRs. */
export const linkFilters = (issueIds: string[], prIds: string[], since: number) => [
	...(issueIds.length ? [{ kinds: [PR, PATCH], '#q': issueIds, since }, { kinds: [COMMENT], '#E': issueIds, since }] : []),
	...(prIds.length ? [{ kinds: [COMMENT], '#q': prIds, since }] : [])
];

// gitworkshop routes /:npub/:repoId/issues/:nevent and …/prs/:nevent (checked against its AppRouter, 2026-12)
export function issueUrl(issue: Pick<Issue, 'id' | 'repo'> & Partial<Issue>): string {
	const coord = splitCoord(issue.repo);
	if (!coord || !/^[0-9a-f]{64}$/.test(issue.id)) return '';
	const { pubkey, identifier } = coord;
	const path = issue.kind === PR || issue.kind === PATCH ? 'prs' : 'issues';
	return `https://gitworkshop.dev/${nip19.npubEncode(pubkey)}/${encodeURIComponent(identifier)}/${path}/${nip19.neventEncode({ id: issue.id, author: issue.pubkey })}`;
}

/** Opens a new issue (kind 1621) on `repo`, on its relays; rejects when no relay accepts it. */
export async function publishIssue(repo: Repo, subject: string, body: string): Promise<Issue> {
	const owner = splitCoord(repo.coord)?.pubkey;
	const tags = [['a', repo.coord], ...(owner ? [['p', owner]] : []), ['subject', subject], ['alt', `git issue: ${subject}`]];
	const { event } = await publish({ kind: ISSUE, created_at: Math.floor(Date.now() / 1000), tags, content: body }, hintRelays(repo.relays));
	return toIssue(event, repo.coord, [], repo.trusted);
}
