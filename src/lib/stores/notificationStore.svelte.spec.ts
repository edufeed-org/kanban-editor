import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NostrEvent } from 'nostr-tools';
import { query, relayList } from '$lib/nostr/pool';
import { loadRepo, loadUserRepos } from '$lib/nostr/gitIssues';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { NotificationStore } from './notificationStore.svelte';

vi.mock('$lib/nostr/pool', async () => ({
	query: vi.fn(),
	relayList: vi.fn(),
	hintRelays: (await vi.importActual<typeof import('$lib/nostr/pool')>('$lib/nostr/pool')).hintRelays
}));
vi.mock('$lib/nostr/gitIssues', async () => ({
	...(await vi.importActual<typeof import('$lib/nostr/gitIssues')>('$lib/nostr/gitIssues')),
	loadRepo: vi.fn(),
	loadUserRepos: vi.fn()
}));
vi.mock('./boardstore/nostr/subscriptions', () => ({ liveEvents: vi.fn() }));

const ME = 'a'.repeat(64);
const M = 'b'.repeat(64);
const ROOT = 'd'.repeat(64);
const COORD = `30617:${M}:kb`;
const repo = { coord: COORD, name: 'KB', relays: ['wss://git/'], trusted: [M] };
let n = 0;
const ev = (o: Partial<NostrEvent> & { kind: number }): NostrEvent => ({
	id: String(++n).padStart(64, '0'), pubkey: M, created_at: 10, tags: [], content: '', sig: '', ...o
});
const issue = ev({ id: ROOT, kind: 1621, pubkey: 'c'.repeat(64), tags: [['a', COORD], ['subject', 'Bug']] });
const assign = ev({ kind: 1985, tags: [['L', 'role'], ['l', 'assignee', 'role'], ['e', ROOT], ['p', ME]] });
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Answers queries by filter shape: bell filters, root ids, role events on roots. */
function relays(bell: NostrEvent[], roots: NostrEvent[] = [issue], roles: NostrEvent[] = bell.filter((e) => e.kind === 1985)) {
	vi.mocked(query).mockImplementation(async (f: any) => {
		const filters = Array.isArray(f) ? f : [f];
		if (filters[0].ids) return roots.filter((r) => filters[0].ids.includes(r.id));
		if (filters[0].kinds[0] === 1985 && filters[0]['#e']) return roles;
		if (filters.some((x: any) => x['#p'] || x['#P'])) return bell;
		return [];
	});
}

describe('notificationStore', () => {
	let store: NotificationStore;
	const unsub = vi.fn();
	beforeEach(() => {
		localStorage.clear();
		vi.mocked(query).mockReset();
		vi.mocked(liveEvents).mockReset().mockReturnValue({ unsubscribe: unsub } as any);
		vi.mocked(relayList).mockResolvedValue({ read: ['wss://inbox/'], write: [] });
		vi.mocked(loadUserRepos).mockResolvedValue({ own: [{ coord: COORD, name: 'KB', relay: 'wss://own/' }], followed: [] });
		vi.mocked(loadRepo).mockResolvedValue(repo);
		store = new NotificationStore();
	});

	it('start queries bellFilters on NIP-65 read + fallback + own/followed repo relays', async () => {
		relays([]);
		await store.start(ME);
		const bellCall = vi.mocked(query).mock.calls.find((c: any) => (Array.isArray(c[0]) ? c[0] : [c[0]]).some((x: any) => x['#p']))!;
		expect(bellCall[1]?.relays).toEqual(expect.arrayContaining(['wss://inbox/', 'wss://relay.ngit.dev/', 'wss://own/']));
	});

	it('an assignment from a maintainer becomes an unread entry', async () => {
		relays([assign]);
		await store.start(ME);
		expect(store.entries).toHaveLength(1);
		expect(store.entries[0]).toMatchObject({ rootId: ROOT, reason: 'assigned', subject: 'Bug', repoName: 'KB' });
		expect(store.unread).toBe(1);
	});

	it('role roots resubscribe when I get assigned', async () => {
		relays([]);
		await store.start(ME);
		const first = vi.mocked(liveEvents).mock.calls[0] as any;
		expect(first[0].some((f: any) => f['#E'])).toBe(false);
		relays([], [issue], [assign]);
		await first[1](assign);
		await flush();
		const last = vi.mocked(liveEvents).mock.calls.at(-1) as any;
		expect(last[0]).toEqual(expect.arrayContaining([expect.objectContaining({ '#E': [ROOT] })]));
		expect(unsub).toHaveBeenCalled();
	});

	it('a new issue in my repo that arrives as a bell event shows as new', async () => {
		vi.mocked(loadRepo).mockResolvedValue({ ...repo, trusted: [M, ME] });
		const fresh = ev({ kind: 1621, pubkey: 'c'.repeat(64), tags: [['a', COORD], ['p', ME], ['subject', 'Neu']] });
		relays([fresh], []);
		await store.start(ME);
		expect(store.entries).toHaveLength(1);
		expect(store.entries[0]).toMatchObject({ rootId: fresh.id, reason: 'new', repoName: 'KB' });
	});

	it('unassignment drops the role thread', async () => {
		relays([assign]);
		await store.start(ME);
		const sub = vi.mocked(liveEvents).mock.calls.at(-1) as any;
		expect(sub[0]).toEqual(expect.arrayContaining([expect.objectContaining({ '#E': [ROOT] })]));
		const cleared = ev({ kind: 1985, created_at: 20, tags: [['L', 'role'], ['l', 'assignee', 'role'], ['e', ROOT]] });
		await sub[1](cleared);
		await flush();
		const last = vi.mocked(liveEvents).mock.calls.at(-1) as any;
		expect(last[0].some((f: any) => f['#E'])).toBe(false);
		expect(store.entries).toEqual([]);
	});

	it('keeps at most maxEvents events, dropping the earliest arrivals', async () => {
		expect(store.maxEvents).toBe(1000);
		store.maxEvents = 5;
		relays([]);
		await store.start(ME);
		const onEvent = (vi.mocked(liveEvents).mock.calls.at(-1) as any)[1];
		relays([], [issue], []);
		for (let i = 0; i < 8; i++) await onEvent(ev({ kind: 1111, created_at: 100 + i, tags: [['E', ROOT], ['p', ME]] }));
		expect((store as any).events.size).toBe(5);
		expect(Math.min(...[...(store as any).events.values()].map((e: NostrEvent) => e.created_at))).toBe(103);
	});

	it('spam cannot evict an accepted event', async () => {
		store.maxEvents = 3;
		relays([assign]);
		await store.start(ME);
		const onEvent = (vi.mocked(liveEvents).mock.calls.at(-1) as any)[1];
		const theirs = ev({ id: 'f'.repeat(64), kind: 1621, pubkey: 'c'.repeat(64), tags: [['a', COORD]] });
		relays([], [theirs], []);
		for (let i = 0; i < 6; i++) await onEvent(ev({ kind: 1111, pubkey: 'c'.repeat(64), created_at: 9_999_999 + i, tags: [['E', theirs.id]] }));
		expect(store.entries.map((e) => e.reason)).toEqual(['assigned']);
	});

	it('drops events dated far in the future', async () => {
		relays([ev({ kind: 1111, created_at: Math.floor(Date.now() / 1000) + 86400, tags: [['E', ROOT], ['p', ME]] })]);
		await store.start(ME);
		expect(store.entries).toEqual([]);
	});

	it('a resubscribe asks only for events since shortly before it', async () => {
		relays([]);
		await store.start(ME);
		const first = vi.mocked(liveEvents).mock.calls[0] as any;
		const since0 = first[0][0].since;
		vi.spyOn(Date, 'now').mockReturnValue((since0 + 3600) * 1000);
		relays([], [issue], [assign]);
		await first[1](assign);
		const last = vi.mocked(liveEvents).mock.calls.at(-1) as any;
		expect(last[0][0].since).toBeGreaterThan(since0 + 3000);
		vi.mocked(Date.now).mockRestore();
	});

	it('an entry whose root cannot be loaded is hidden', async () => {
		relays([assign], []);
		await store.start(ME);
		expect(store.entries).toEqual([]);
	});

	it('open marks read and persists', async () => {
		relays([assign]);
		await store.start(ME);
		store.open(store.entries[0]);
		expect(store.unread).toBe(0);
		const again = new NotificationStore();
		relays([assign]);
		await again.start(ME);
		expect(again.unread).toBe(0);
	});

	it('markAllRead clears the count', async () => {
		relays([assign]);
		await store.start(ME);
		store.markAllRead();
		expect(store.unread).toBe(0);
	});

	it('stop unsubscribes and clears entries', async () => {
		relays([assign]);
		await store.start(ME);
		store.stop();
		expect(unsub).toHaveBeenCalled();
		expect(store.entries).toEqual([]);
	});

	it('start for another pubkey drops the previous state', async () => {
		let release!: () => void;
		vi.mocked(loadUserRepos).mockImplementationOnce(() => new Promise((r) => (release = () => r({ own: [], followed: [] }))));
		relays([assign]);
		const slow = store.start(ME);
		await flush();
		relays([]);
		await store.start('e'.repeat(64));
		release();
		await slow;
		expect(store.entries).toEqual([]);
	});
});
