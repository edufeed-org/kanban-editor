import { loadIssues, loadRepo, repoCoords, ISSUE, STATUS_BY_KIND, type Issue, type Repo } from '$lib/nostr/gitIssues';
import type { RepoLink } from '$lib/classes/BoardModel';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';

const DEBOUNCE_MS = 1000;
const CACHE_KEY = 'kanban-issue-inbox';
const CACHE_MAX = 50; // linked repos kept

type Cached = { repo: Repo; issues: Issue[] };

// Last known repo and issues per linked coord, so a board switch or reload shows the inbox at once
// and a failed relay lookup keeps the old list instead of emptying it.
function readCache(): Map<string, Cached> {
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]');
		// coords come from board tags anyone can publish: a Map, never a plain object keyed by them
		return new Map(Array.isArray(saved) ? saved.filter((e) => Array.isArray(e?.[1]?.issues) && e[1].repo) : []);
	} catch {
		return new Map();
	}
}
const cache = readCache();
/** Forget all cached inbox data (tests). */
export function clearIssueCache(): void {
	cache.clear();
	try { localStorage.removeItem(CACHE_KEY); } catch { /* blocked */ }
}
function remember(coord: string, entry: Cached): void {
	cache.delete(coord); // re-insert: newest last
	cache.set(coord, entry);
	for (const k of [...cache.keys()].slice(0, Math.max(0, cache.size - CACHE_MAX))) cache.delete(k);
	try {
		localStorage.setItem(CACHE_KEY, JSON.stringify([...cache]));
	} catch { /* storage full or blocked: memory cache still works */ }
}

/** Open issues that are not on the board yet, newest first. */
export const unplaced = (issues: Issue[], placedIds: Set<string>): Issue[] =>
	issues.filter((i) => i.status === 'open' && !placedIds.has(i.id)).sort((a, b) => b.createdAt - a.createdAt);

/** The repo filter, or '' once its repo is no longer linked (board switch, repo removed). */
export const activeRepoFilter = (filter: string, repos: Repo[]): string =>
	repos.some((r) => r.coord === filter) ? filter : '';

// two linked coords of one project name the same issue
const uniqueById = (issues: Issue[]): Issue[] => [...new Map(issues.map((i) => [i.id, i])).values()];

class IssueInbox {
	repos = $state<Repo[]>([]);
	issues = $state<Issue[]>([]);
	loading = $state(false);
	private key = '';
	private run = 0;
	private subs: { unsubscribe(): void }[] = [];
	private timers = new Map<string, ReturnType<typeof setTimeout>>();

	watch(links: RepoLink[]): void {
		const key = JSON.stringify(links);
		if (key === this.key) return;
		this.stop();
		this.key = key;
		const run = ++this.run;
		if (!links.length) return;
		const cached = links.map((l) => cache.get(l.coord)).filter((c) => c !== undefined);
		this.repos = cached.map((c) => c.repo);
		this.issues = uniqueById(cached.flatMap((c) => c.issues));
		this.loading = cached.length < links.length;
		void this.load(links, run);
	}

	stop(): void {
		this.run++;
		this.key = '';
		this.subs.forEach((s) => s.unsubscribe());
		this.subs = [];
		this.timers.forEach((t) => clearTimeout(t));
		this.timers.clear();
		this.repos = [];
		this.issues = [];
		this.loading = false;
	}

	private async load(links: RepoLink[], run: number): Promise<void> {
		const since = Math.floor(Date.now() / 1000); // before loading: nothing published meanwhile is missed
		const loaded = await Promise.all(
			links.map(async (link) => {
				const old = cache.get(link.coord);
				try {
					const repo = await loadRepo(link);
					if (!repo) return null;
					const issues = await loadIssues(repo).catch(() => null);
					// unreadable status: keep the last known list, else show none rather than all as open
					if (issues) remember(link.coord, { repo, issues });
					return { link: link.coord, repo, issues: issues ?? old?.issues ?? [] };
				} catch {
					// offline: last known state; one broken repo must not hide the others
					return old ? { link: link.coord, ...old } : null;
				}
			})
		);
		if (run !== this.run) return;
		const ok = loaded.filter((l) => l !== null);
		this.repos = ok.map((l) => l.repo);
		this.issues = uniqueById(ok.flatMap((l) => l.issues));
		this.loading = false;
		for (const { link, repo } of ok) {
			const filters = [
				{ kinds: [ISSUE], '#a': repoCoords(repo), since },
				{ kinds: Object.keys(STATUS_BY_KIND).map(Number), '#a': repoCoords(repo), since }
			];
			this.subs.push(liveEvents(filters, () => this.reloadSoon(link, repo, run), repo.relays));
		}
	}

	private reloadSoon(link: string, repo: Repo, run: number): void {
		clearTimeout(this.timers.get(repo.coord));
		const timer = setTimeout(async () => {
			this.timers.delete(repo.coord);
			if (run !== this.run) return;
			try {
				const issues = await loadIssues(repo);
				remember(link, { repo, issues });
				if (run !== this.run) return;
				this.issues = uniqueById([...this.issues.filter((i) => i.repo !== repo.coord), ...issues]);
			} catch { /* keep the old list */ }
			void boardStore.refreshTrackedCards();
		}, DEBOUNCE_MS);
		this.timers.set(repo.coord, timer);
	}
}

export const issueInbox = new IssueInbox();
