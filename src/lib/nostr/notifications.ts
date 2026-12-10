import type { Filter, NostrEvent } from 'nostr-tools';
import { ISSUE, PATCH, PR, STATUS_BY_KIND, isTrackable, resolveRoles, subjectOf, type Repo, type Role } from './gitIssues';

// Bell content, after gitworkshop's notification filters plus NIP-32 role events (wiki `edufeed-git-assignees-reviewers`).
const COMMENT = 1111;
const PR_UPDATE = 1619;
const LABEL = 1985;
const STATUS_KINDS = Object.keys(STATUS_BY_KIND).map(Number);
const INITIAL_LIMIT = 50;

export type Reason = 'comment' | 'new' | 'commits' | 'assigned' | 'review' | 'merged' | 'closed' | 'reopened' | 'draft';

export interface Ctx {
	me: string;
	root: NostrEvent;
	repo: Repo | null;
	roleEvents: NostrEvent[];
}

export interface Entry {
	rootId: string;
	rootKind: number;
	repo: string;
	repoName: string;
	subject: string;
	reason: Reason;
	at: number;
	events: { id: string; at: number }[];
}

export interface ReadState {
	rb: number; // everything up to here is read
	ri: string[]; // read ids after rb
}

/** What reaches me: comments in my threads, items/updates/statuses tagging me, roles naming me, and activity in threads where I hold a role. */
export function bellFilters(me: string, roleRoots: string[], since?: number): Filter[] {
	const filters: Filter[] = [
		{ kinds: [COMMENT], '#P': [me], '#K': [String(PATCH), String(PR), String(ISSUE)] },
		{ kinds: [ISSUE, PR, PATCH, PR_UPDATE, ...STATUS_KINDS], '#p': [me] },
		{ kinds: [LABEL], '#p': [me], '#L': ['role'] }
	];
	// ngit tags PR updates with E/P only; role events in #e also bring the list that removes me
	if (roleRoots.length) filters.push({ kinds: [COMMENT, PR_UPDATE], '#E': roleRoots }, { kinds: [LABEL, ...STATUS_KINDS], '#e': roleRoots });
	return filters.map((f) => (since === undefined ? { ...f, limit: INITIAL_LIMIT } : { ...f, since }));
}

const first = (e: NostrEvent, name: string) => e.tags.find((t) => t[0] === name && t[1])?.[1];

/** The issue/PR/patch an event belongs to. */
export function rootIdOf(e: NostrEvent): string | undefined {
	if (e.kind === COMMENT || e.kind === PR_UPDATE) return first(e, 'E');
	if (isTrackable(e)) return e.id;
	return first(e, 'e');
}

const STATUS_REASON: Record<number, Reason> = { 1630: 'reopened', 1631: 'merged', 1632: 'closed', 1633: 'draft' };

/** Why `e` concerns me, or null when it does not (own event, untrusted status or role, a stranger's spam). */
export function classify(e: NostrEvent, { me, root, repo, roleEvents }: Ctx): Reason | null {
	if (e.pubkey === me) return null;
	const trusted = repo?.trusted ?? [];
	const roles = (events: NostrEvent[]) => resolveRoles(root, events, trusted);
	const authorOrMaintainer = e.pubkey === root.pubkey || trusted.includes(e.pubkey);
	if (e.kind in STATUS_REASON) return authorOrMaintainer ? STATUS_REASON[e.kind] : null;
	if (e.kind === PR_UPDATE) return authorOrMaintainer ? 'commits' : null;
	if (e.kind === LABEL) {
		const role = e.tags.find((t) => t[0] === 'l' && t[2] === 'role')?.[1] as Role | undefined;
		if (role !== 'assignee' && role !== 'reviewer') return null;
		const pick = (r: { assignees: string[]; reviewers: string[] }) => (role === 'assignee' ? r.assignees : r.reviewers);
		// e itself must be a valid list naming me (a stranger's copy is not), and still be current
		const valid = pick(roles([e])).includes(me);
		return valid && pick(roles([...roleEvents.filter((r) => r.id !== e.id), e])).includes(me) ? (role === 'assignee' ? 'assigned' : 'review') : null;
	}
	// anyone can tag me in an issue with a made-up repo: only repos I own or maintain count
	if (e.id === root.id) return repo && trusted.includes(me) ? 'new' : null;
	if (e.kind === COMMENT) {
		const held = roles(roleEvents);
		const mine = root.pubkey === me || held.assignees.includes(me) || held.reviewers.includes(me);
		return mine || e.tags.some((t) => t[0] === 'p' && t[1] === me) ? 'comment' : null;
	}
	return null;
}

/** One entry per root thread, carrying its newest reason; newest first. */
export function groupEntries(items: { e: NostrEvent; reason: Reason; root: NostrEvent; repo: Repo | null }[]): Entry[] {
	const byRoot = new Map<string, Entry>();
	for (const { e, reason, root, repo } of [...items].sort((a, b) => b.e.created_at - a.e.created_at)) {
		const entry = byRoot.get(root.id);
		if (entry) {
			if (!entry.events.some((x) => x.id === e.id)) entry.events.push({ id: e.id, at: e.created_at });
			continue;
		}
		byRoot.set(root.id, {
			rootId: root.id,
			rootKind: root.kind,
			repo: repo?.coord ?? first(root, 'a') ?? '',
			repoName: repo?.name ?? '',
			subject: subjectOf(root),
			reason,
			at: e.created_at,
			events: [{ id: e.id, at: e.created_at }]
		});
	}
	return [...byRoot.values()].sort((a, b) => b.at - a.at);
}

export const isUnread = (entry: Entry, s: ReadState): boolean => entry.events.some((x) => x.at > s.rb && !s.ri.includes(x.id));

// shortcut: ri keeps the newest 500 ids, older reads fall back to unread; move rb forward (markAllRead) if that shows.
export const markRead = (s: ReadState, entry: Entry): ReadState => ({
	rb: s.rb,
	ri: [...new Set([...s.ri, ...entry.events.filter((x) => x.at > s.rb).map((x) => x.id)])].slice(-500)
});

/** Events may be dated at most this far ahead of the local clock (created_at is set by the author). */
export const MAX_SKEW = 600;

/**
 * Everything shown is read. The cursor moves to now (at most MAX_SKEW ahead for a slightly fast sender); events dated
 * further ahead are marked read by id, so a forged far-future timestamp cannot hide later real activity.
 */
export const markAllRead = (_s: ReadState, now: number, entries: Entry[] = []): ReadState => {
	const ats = entries.flatMap((e) => e.events);
	const rb = Math.min(now + MAX_SKEW, Math.max(now, ...ats.map((x) => x.at)));
	return { rb, ri: ats.filter((x) => x.at > rb).map((x) => x.id) };
};

const storageKey = (pubkey: string) => `kanban-notifications:${pubkey}`;
const EMPTY: ReadState = { rb: 0, ri: [] };

/** Per browser; a blocked or corrupt storage reads as nothing read. */
export function loadReadState(pubkey: string): ReadState {
	try {
		const raw = JSON.parse(localStorage.getItem(storageKey(pubkey)) ?? 'null');
		return typeof raw?.rb === 'number' && Array.isArray(raw.ri) && raw.ri.every((x: unknown) => typeof x === 'string')
			? { rb: raw.rb, ri: raw.ri }
			: { ...EMPTY };
	} catch {
		return { ...EMPTY };
	}
}

export function saveReadState(pubkey: string, s: ReadState): void {
	try {
		localStorage.setItem(storageKey(pubkey), JSON.stringify(s));
	} catch {
		/* private window: read state lasts for this page only */
	}
}
