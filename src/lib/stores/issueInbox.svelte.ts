import { loadIssues, loadRepo, repoCoords, ISSUE, STATUS_BY_KIND, type Issue, type Repo } from '$lib/nostr/gitIssues';
import type { RepoLink } from '$lib/classes/BoardModel';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';

const DEBOUNCE_MS = 1000;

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
		const loaded = await Promise.all(
			links.map(async (link) => {
				try {
					const repo = await loadRepo(link);
					// unreadable status: show no issues rather than all of them as open
					return repo ? { repo, issues: await loadIssues(repo).catch(() => []) } : null;
				} catch {
					return null; // one broken repo must not hide the others
				}
			})
		);
		if (run !== this.run) return;
		const ok = loaded.filter((l) => l !== null);
		this.repos = ok.map((l) => l.repo);
		this.issues = uniqueById(ok.flatMap((l) => l.issues));
		this.loading = false;
		for (const { repo } of ok) {
			const filters = [
				{ kinds: [ISSUE], '#a': repoCoords(repo), since },
				{ kinds: Object.keys(STATUS_BY_KIND).map(Number), '#a': repoCoords(repo), since }
			];
			this.subs.push(liveEvents(filters, () => this.reloadSoon(repo, run), repo.relays));
		}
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
