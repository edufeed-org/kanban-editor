import { describe, it, expect, beforeEach, vi } from 'vitest';
import { loadRepo, loadIssues } from '$lib/nostr/gitIssues';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';
import { issueInbox, unplaced } from './issueInbox.svelte';

vi.mock('$lib/nostr/gitIssues', () => ({
	loadRepo: vi.fn(),
	loadIssues: vi.fn(),
	ISSUE: 1621,
	STATUS_BY_KIND: { 1630: 'open', 1631: 'resolved', 1632: 'closed', 1633: 'draft' }
}));
vi.mock('./boardstore/nostr/subscriptions', () => ({ liveEvents: vi.fn() }));
vi.mock('./kanbanStore.svelte', () => ({ boardStore: { refreshTrackedCards: vi.fn(async () => {}) } }));

const issue = (id: string, over: object = {}) => ({ id, pubkey: 'p', subject: id, body: '', labels: [], repo: 'r', createdAt: 1, status: 'open', ...over }) as any;
const repo = (coord: string) => ({ coord, name: coord, relays: [`wss://${coord}`], trusted: [] });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('unplaced', () => {
	it('keeps open, unplaced issues, newest first', () => {
		const list = [
			issue('old', { createdAt: 1 }),
			issue('new', { createdAt: 3 }),
			issue('d', { status: 'draft' }),
			issue('r', { status: 'resolved' }),
			issue('c', { status: 'closed' }),
			issue('placed', { createdAt: 9 })
		];
		expect(unplaced(list, new Set(['placed'])).map((i) => i.id)).toEqual(['new', 'old']);
	});
});

describe('issueInbox', () => {
	let unsub: ReturnType<typeof vi.fn>;
	beforeEach(() => {
		issueInbox.stop();
		vi.useRealTimers();
		vi.clearAllMocks();
		unsub = vi.fn();
		vi.mocked(liveEvents).mockReturnValue({ unsubscribe: unsub } as any);
		vi.mocked(loadRepo).mockImplementation(async (l: any) => (l.coord === 'bad' ? null : repo(l.coord)));
		vi.mocked(loadIssues).mockImplementation(async (r: any) => [issue(`i-${r.coord}`, { repo: r.coord })]);
	});

	it('collects repos and issues, skips a failing repo, clears on empty and does not reload the same links', async () => {
		const links = [{ coord: 'a' }, { coord: 'bad' }, { coord: 'b' }];
		issueInbox.watch(links);
		await flush();
		expect(issueInbox.repos.map((r) => r.coord)).toEqual(['a', 'b']);
		expect(issueInbox.issues.map((i) => i.id)).toEqual(['i-a', 'i-b']);
		expect(issueInbox.loading).toBe(false);
		issueInbox.watch([...links]);
		await flush();
		expect(loadRepo).toHaveBeenCalledTimes(3);
		issueInbox.watch([]);
		expect(issueInbox.repos).toEqual([]);
		expect(issueInbox.issues).toEqual([]);
		expect(unsub).toHaveBeenCalledTimes(2);
	});

	it('survives a rejecting repo', async () => {
		vi.mocked(loadRepo).mockImplementation(async (l: any) => {
			if (l.coord === 'boom') throw new Error('x');
			return repo(l.coord);
		});
		issueInbox.watch([{ coord: 'boom' }, { coord: 'a' }]);
		await flush();
		expect(issueInbox.repos.map((r) => r.coord)).toEqual(['a']);
	});

	it('a late result of an older watch does not overwrite a newer one', async () => {
		let release!: () => void;
		vi.mocked(loadRepo).mockImplementationOnce(() => new Promise((r) => (release = () => r(repo('slow') as any))));
		issueInbox.watch([{ coord: 'slow' }]);
		issueInbox.watch([{ coord: 'fast' }]);
		await flush();
		release();
		await flush();
		expect(issueInbox.repos.map((r) => r.coord)).toEqual(['fast']);
		expect(liveEvents).toHaveBeenCalledTimes(1);
	});

	it('subscribes per repo and reloads it, debounced, on an event', async () => {
		issueInbox.watch([{ coord: 'a' }]);
		await flush();
		const [filters, onEvent, relays] = vi.mocked(liveEvents).mock.calls[0] as any;
		expect(relays).toEqual(['wss://a']);
		expect(filters).toEqual([
			expect.objectContaining({ kinds: [1621], '#a': ['a'] }),
			expect.objectContaining({ kinds: [1630, 1631, 1632, 1633], '#a': ['a'] })
		]);
		vi.useFakeTimers();
		vi.mocked(loadIssues).mockResolvedValue([issue('fresh', { repo: 'a' })]);
		onEvent({}); onEvent({});
		await vi.advanceTimersByTimeAsync(1000);
		expect(loadIssues).toHaveBeenCalledTimes(2);
		expect(issueInbox.issues.map((i) => i.id)).toEqual(['fresh']);
		expect(boardStore.refreshTrackedCards).toHaveBeenCalledTimes(1);
	});

	it('stop clears pending reloads', async () => {
		issueInbox.watch([{ coord: 'a' }]);
		await flush();
		const onEvent = (vi.mocked(liveEvents).mock.calls[0] as any)[1];
		vi.useFakeTimers();
		onEvent({});
		issueInbox.stop();
		await vi.advanceTimersByTimeAsync(2000);
		expect(loadIssues).toHaveBeenCalledTimes(1);
		expect(unsub).toHaveBeenCalled();
	});
});
