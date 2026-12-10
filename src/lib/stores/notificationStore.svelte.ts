import type { NostrEvent } from 'nostr-tools';
import { hintRelays, query, relayList } from '$lib/nostr/pool';
import { GIT_FALLBACK_RELAY, isTrackable, loadRepo, loadUserRepos, resolveRoles, type Repo } from '$lib/nostr/gitIssues';
import {
	bellFilters,
	classify,
	groupEntries,
	isUnread,
	loadReadState,
	markAllRead,
	markRead,
	rootIdOf,
	saveReadState,
	MAX_SKEW,
	type Entry,
	type ReadState
} from '$lib/nostr/notifications';
import { liveEvents } from './boardstore/nostr/subscriptions';

const now = () => Math.floor(Date.now() / 1000);
const repoCoordOf = (root: NostrEvent) => root.tags.find((t) => t[0] === 'a' && t[1]?.startsWith('30617:'))?.[1];

/**
 * The notification bell: git activity that concerns the logged-in user, on their inbox relays, the ngit relay and the relays
 * of their own and followed repos, independent of the open board. Validation and grouping live in `$lib/nostr/notifications`.
 */
export class NotificationStore {
	entries = $state<Entry[]>([]);
	private read = $state<ReadState>({ rb: 0, ri: [] });
	unread = $derived(this.entries.filter((e) => isUnread(e, this.read)).length);

	/** Events kept for the bell; the oldest go first. */
	maxEvents = 1000;
	private me = '';
	private run = 0;
	private relays: string[] = [];
	private since = 0;
	private sub: { unsubscribe(): void } | null = null;
	private roleKey = '';
	private events = new Map<string, NostrEvent>();
	private roots = new Map<string, NostrEvent | null>(); // null: not loadable, its entries stay hidden
	private repos = new Map<string, Repo | null>();
	private roleEvents = new Map<string, NostrEvent[]>(); // per root id

	async start(me: string): Promise<void> {
		this.stop();
		const run = this.run;
		this.me = me;
		this.read = loadReadState(me);
		this.since = now(); // before loading: nothing published meanwhile is missed
		const [list, repos] = await Promise.all([
			relayList(me).catch(() => ({ read: [] as string[] })),
			loadUserRepos(me).catch(() => ({ own: [], followed: [] }))
		]);
		if (run !== this.run) return;
		const repoRelays = [...repos.own, ...repos.followed].flatMap((r) => (r.relay ? [r.relay] : []));
		this.relays = hintRelays([...list.read, GIT_FALLBACK_RELAY, ...repoRelays]);
		await this.ingest(await query(bellFilters(me, []), { relays: this.relays }).catch(() => []), run);
		// earlier activity in threads where I hold a role
		const roots = this.roleRoots();
		if (roots.length && run === this.run) {
			await this.ingest(await query(bellFilters(me, roots).slice(3), { relays: this.relays }).catch(() => []), run);
		}
		if (run === this.run) this.subscribe(run);
	}

	stop(): void {
		this.run++;
		this.sub?.unsubscribe();
		this.sub = null;
		this.roleKey = '';
		this.me = '';
		this.events.clear();
		this.roots.clear();
		this.repos.clear();
		this.roleEvents.clear();
		this.entries = [];
	}

	isUnread(entry: Entry): boolean {
		return isUnread(entry, this.read);
	}

	open(entry: Entry): void {
		this.read = markRead(this.read, entry);
		saveReadState(this.me, this.read);
	}

	markAllRead(): void {
		this.read = markAllRead(this.read, now(), this.entries);
		saveReadState(this.me, this.read);
	}

	private subscribe(run: number): void {
		const roots = this.roleRoots();
		const key = roots.join(',');
		if (this.sub && key === this.roleKey) return;
		this.roleKey = key;
		// a resubscribe starts a minute back, not at login: events seen before are deduped anyway
		if (this.sub) this.since = now() - 60;
		this.sub?.unsubscribe();
		this.sub = liveEvents(bellFilters(this.me, roots, this.since), (e) => this.onLive(e, run), this.relays);
	}

	private async onLive(e: NostrEvent, run: number): Promise<void> {
		await this.ingest([e], run);
		if (run === this.run) this.subscribe(run); // a new assignment adds its thread
	}

	/** Roots I am assignee or reviewer of, by their current valid lists. */
	private roleRoots(): string[] {
		return [...this.roots.values()]
			.filter((root): root is NostrEvent => !!root)
			.filter((root) => {
				const roles = resolveRoles(root, this.roleEvents.get(root.id) ?? [], this.repoOf(root)?.trusted ?? []);
				return roles.assignees.includes(this.me) || roles.reviewers.includes(this.me);
			})
			.map((root) => root.id)
			.sort();
	}

	private repoOf(root: NostrEvent): Repo | null {
		const coord = repoCoordOf(root);
		return coord ? this.repos.get(coord) ?? null : null;
	}

	private async ingest(incoming: NostrEvent[], run: number): Promise<void> {
		const fresh = incoming.filter((e) => !this.events.has(e.id) && e.created_at <= now() + MAX_SKEW);
		if (!fresh.length) return;
		const arrived: string[] = []; // roots that came in as events themselves: they need their repo and roles too
		for (const e of fresh) {
			this.events.set(e.id, e);
			if (isTrackable(e) && !this.roots.has(e.id)) {
				this.roots.set(e.id, e);
				arrived.push(e.id);
			}
		}
		const missing = [...new Set(fresh.map(rootIdOf).filter((id): id is string => !!id && !this.roots.has(id)))];
		if (missing.length) {
			const found = await query({ ids: missing }, { relays: this.relays }).catch(() => []);
			if (run !== this.run) return;
			for (const id of missing) {
				const root = found.find((r) => r.id === id && isTrackable(r));
				this.roots.set(id, root ?? null);
			}
		}
		const newRoots = [...arrived, ...missing].filter((id) => this.roots.get(id));
		const coords = [...new Set(newRoots.map((id) => this.roots.get(id)).flatMap((r) => (r ? [repoCoordOf(r)] : [])))].filter(
			(c): c is string => !!c && !this.repos.has(c)
		);
		const loaded = await Promise.all(coords.map((coord) => loadRepo({ coord }, this.relays).catch(() => null)));
		if (run !== this.run) return;
		coords.forEach((c, i) => this.repos.set(c, loaded[i]));
		// role lists of new roots, so an assignment is judged against the newest list, not just the one that tagged me
		const roles = newRoots.length ? await query({ kinds: [1985], '#e': newRoots }, { relays: this.relays }).catch(() => []) : [];
		if (run !== this.run) return;
		for (const e of [...roles, ...fresh.filter((x) => x.kind === 1985)]) {
			const root = rootIdOf(e);
			if (!root) continue;
			const list = this.roleEvents.get(root) ?? [];
			if (!list.some((x) => x.id === e.id)) this.roleEvents.set(root, [...list, e]);
		}
		this.prune();
	}

	/** Regroups, then evicts over maxEvents in arrival order, events the bell rejected first (spam cannot push out real entries). */
	private prune(): void {
		const accepted = this.regroup();
		const over = this.events.size - this.maxEvents;
		if (over <= 0) return;
		const ids = [...this.events.keys()]; // Map order = arrival order, not the author-set created_at
		const victims = [...ids.filter((id) => !accepted.has(id)), ...ids.filter((id) => accepted.has(id))].slice(0, over);
		for (const id of victims) this.events.delete(id);
		if (victims.some((id) => accepted.has(id))) this.regroup();
	}

	private regroup(): Set<string> {
		const items = [...this.events.values()].flatMap((e) => {
			const id = rootIdOf(e);
			const root = id ? this.roots.get(id) : null;
			if (!root) return [];
			const repo = this.repoOf(root);
			const reason = classify(e, { me: this.me, root, repo, roleEvents: this.roleEvents.get(root.id) ?? [] });
			return reason ? [{ e, reason, root, repo }] : [];
		});
		this.entries = groupEntries(items);
		return new Set(items.map((i) => i.e.id));
	}
}

export const notificationStore = new NotificationStore();
