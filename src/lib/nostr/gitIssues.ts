import { nip19, type NostrEvent } from 'nostr-tools';
import type { IssueStatus, RepoLink } from '$lib/classes/BoardModel';
import { hintRelays, query } from './pool';

// Read-only kinds (NIP-34): named constants, because the app never signs them (see NIP46_PERMISSIONS spec).
const REPO_ANNOUNCEMENT = 30617;
export const ISSUE = 1621;
export const STATUS_BY_KIND: Record<number, IssueStatus> = {
	1630: 'open',
	1631: 'resolved',
	1632: 'closed',
	1633: 'draft'
};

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
	repo: string;
	createdAt: number;
	status: IssueStatus;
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
		const identifier = rest[rest.length - 1];
		const relay = url.protocol === 'nostr:' && rest.length > 1 ? `wss://${rest[0]}` : undefined;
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

export async function loadRepo(link: RepoLink, extraRelays: string[] = []): Promise<Repo | null> {
	const parsed = splitCoord(link.coord);
	if (!parsed) return null;
	const events = await query(
		{ kinds: [REPO_ANNOUNCEMENT], authors: [parsed.pubkey], '#d': [parsed.identifier] },
		{ relays: hintRelays([...(link.relay ? [link.relay] : []), ...extraRelays]) }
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

function toIssue(e: NostrEvent, repo: string, statusEvents: NostrEvent[], trusted: string[]): Issue {
	return {
		id: e.id,
		pubkey: e.pubkey,
		subject: tagValue(e, 'subject') ?? '',
		body: e.content,
		labels: tagValues(e, 't'),
		repo,
		createdAt: e.created_at,
		status: resolveStatus(e, statusEvents, trusted)
	};
}

const loadStatusEvents = (ids: string[], relays: string[]) =>
	ids.length
		? query({ kinds: Object.keys(STATUS_BY_KIND).map(Number), '#e': ids }, { relays })
		: Promise.resolve([]);

export async function loadIssues(repo: Repo): Promise<Issue[]> {
	const { relays } = repo;
	const { identifier } = splitCoord(repo.coord) ?? { identifier: '' };
	const events = await query(
		{ kinds: [ISSUE], '#a': repo.trusted.map((pk) => coordOf(pk, identifier)) },
		{ relays }
	);
	const statusEvents = await loadStatusEvents(
		events.map((e) => e.id),
		relays
	);
	return events.map((e) => toIssue(e, repo.coord, statusEvents, repo.trusted));
}

export async function loadIssue(
	eventId: string,
	relays: string[]
): Promise<{ issue: Issue; repo: Repo | null } | null> {
	const [event] = await query({ kinds: [ISSUE], ids: [eventId] }, { relays: hintRelays(relays) });
	if (!event) return null;
	const coord = tagValues(event, 'a').find((a) => splitCoord(a));
	const repo = coord ? await loadRepo({ coord }, relays) : null;
	const statusEvents = await loadStatusEvents([event.id], repo?.relays ?? hintRelays(relays));
	return { issue: toIssue(event, coord ?? '', statusEvents, repo?.trusted ?? []), repo };
}

// shortcut: URL shape unverified (gitworkshop.dev is a client-rendered app), check against a live issue page.
export function issueUrl(issue: Pick<Issue, 'id' | 'repo'> & Partial<Issue>): string {
	const coord = splitCoord(issue.repo);
	if (!coord || !/^[0-9a-f]{64}$/.test(issue.id)) return '';
	const { pubkey, identifier } = coord;
	return `https://gitworkshop.dev/${nip19.npubEncode(pubkey)}/${encodeURIComponent(identifier)}/issues/${nip19.neventEncode({ id: issue.id, author: issue.pubkey })}`;
}
