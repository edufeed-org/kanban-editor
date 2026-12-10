import { loadIssues, loadRepo, repoCoords, ISSUE, TRACKER_KINDS, STATUS_BY_KIND, type Issue, type Repo } from '$lib/nostr/gitIssues';
import type { RepoLink } from '$lib/classes/BoardModel';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';

const DEBOUNCE_MS = 1000;

export type InboxTab = 'issues' | 'prs';

/** Items of a tab that are not on the board yet, newest first: open issues, or open and draft PRs/patches. */
export const unplaced = (issues: Issue[], placedIds: Set<string>, tab: InboxTab): Issue[] =>
	issues
		.filter((i) =>
			tab === 'issues'
				? i.kind === ISSUE && i.status === 'open'
				: i.kind !== ISSUE && (i.status === 'open' || i.status === 'draft')
		)
		.filter((i) => !placedIds.has(i.id))
		.sort((a, b) => b.createdAt - a.createdAt);

/** The repo filter, or '' once its repo is no longer linked (board switch, repo removed). */
export const activeRepoFilter = (filter: string, repos: Repo[]): string =>
	repos.some((r) => r.coord === filter) ? filter : '';

// two linked coords of one project name the same issue
const uniqueById = (issues: Issue[]): Issue[] => [...new Map(issues.map((i) => [i.id, i])).values()];

type Loaded = { repo: Repo; issues: Issue[] | null };

// issues null: unreadable status, shown as none rather than all as open
const fetchAll = (links: RepoLink[], cache: 'only' | 'also'): Promise<(Loaded | null)[]> =>
	Promise.all(
		links.map(async (link) => {
			try {
				const repo = await loadRepo(link, [], cache);
				return repo ? { repo, issues: await loadIssues(repo, cache).catch(() => null) } : null;
			} catch {
				return null; // one broken repo must not hide the others
			}
		})
	);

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
		this.loading = true;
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
		// first the IndexedDB event cache (instant on a board switch or reload), then the relays
		const cached = await fetchAll(links, 'only');
		if (run !== this.run) return;
		if (cached.some((l) => l)) {
			this.show(cached);
			this.loading = false;
		}
		const fresh = await fetchAll(links, 'also');
		if (run !== this.run) return;
		// what the relays could not answer keeps what the cache showed
		const loaded = fresh.map((l, i) => (l ? { repo: l.repo, issues: l.issues ?? cached[i]?.issues ?? [] } : cached[i]));
		this.show(loaded);
		this.loading = false;
		for (const l of loaded) {
			if (!l) continue;
			const { repo } = l;
			const filters = [
				{ kinds: TRACKER_KINDS, '#a': repoCoords(repo), since },
				{ kinds: Object.keys(STATUS_BY_KIND).map(Number), '#a': repoCoords(repo), since }
			];
			this.subs.push(liveEvents(filters, () => this.reloadSoon(repo, run), repo.relays));
		}
	}

	private show(loaded: (Loaded | null)[]): void {
		const ok = loaded.filter((l) => l !== null);
		this.repos = ok.map((l) => l.repo);
		this.issues = uniqueById(ok.flatMap((l) => l.issues ?? []));
	}

	private reloadSoon(repo: Repo, run: number): void {
		clearTimeout(this.timers.get(repo.coord));
		const timer = setTimeout(async () => {
			this.timers.delete(repo.coord);
			if (run !== this.run) return;
			try {
				const issues = await loadIssues(repo);
				if (run !== this.run) return;
				this.issues = uniqueById([...this.issues.filter((i) => i.repo !== repo.coord), ...issues]);
			} catch { /* keep the old list */ }
			void boardStore.refreshTrackedCards();
		}, DEBOUNCE_MS);
		this.timers.set(repo.coord, timer);
	}
}

export const issueInbox = new IssueInbox();
