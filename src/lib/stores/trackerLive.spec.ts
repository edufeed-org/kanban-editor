import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';
import { trackedFilter } from '$lib/nostr/gitIssues';
import { TrackerLive } from './trackerLive';

vi.mock('./boardstore/nostr/subscriptions', () => ({ liveEvents: vi.fn() }));
vi.mock('./kanbanStore.svelte', () => ({ boardStore: { refreshTrackedCards: vi.fn(async () => {}) } }));

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const ev = (ids: string[]) => ({ id: 'x', kind: 1985, tags: ids.map((i) => ['e', i]) }) as any;

describe('trackerLive', () => {
	let live: TrackerLive;
	const unsub = vi.fn();
	beforeEach(() => {
		vi.useFakeTimers();
		vi.mocked(liveEvents).mockReset().mockReturnValue({ unsubscribe: unsub } as any);
		vi.mocked(boardStore.refreshTrackedCards).mockClear();
		live = new TrackerLive();
	});
	afterEach(() => vi.useRealTimers());

	it('trackedFilter has status and label kinds', () => {
		expect(trackedFilter([A], 5)).toEqual({ kinds: [1630, 1631, 1632, 1633, 1985], '#e': [A], since: 5 });
	});

	it('subscribes once per watch with #e of all tracked ids on card relays plus repo relays', () => {
		live.watch('b1', [{ cardId: 'A', eventId: A, relay: 'wss://c/' }, { cardId: 'B', eventId: B }], ['wss://r/']);
		expect(liveEvents).toHaveBeenCalledTimes(1);
		const [filters, , relays] = vi.mocked(liveEvents).mock.calls[0] as any;
		expect(filters[0]['#e']).toEqual([A, B]);
		expect(relays).toEqual(expect.arrayContaining(['wss://c/', 'wss://r/']));
	});

	it('refreshes only the cards whose ids an event names, debounced 1 s', () => {
		live.watch('b1', [{ cardId: 'A', eventId: A }, { cardId: 'B', eventId: B }, { cardId: 'C', eventId: 'c'.repeat(64) }], []);
		const onEvent = (vi.mocked(liveEvents).mock.calls[0] as any)[1];
		onEvent(ev([A]));
		vi.advanceTimersByTime(500);
		onEvent(ev([B]));
		vi.advanceTimersByTime(999);
		expect(boardStore.refreshTrackedCards).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(boardStore.refreshTrackedCards).toHaveBeenCalledTimes(1);
		expect(boardStore.refreshTrackedCards).toHaveBeenCalledWith(['A', 'B']);
	});

	it('issue and PR cards watch for new links; a quote, a linking comment or a linked item status refreshes the card', () => {
		const P = 'f'.repeat(64);
		live.watch('b1', [{ cardId: 'A', eventId: A, kind: 1621 }, { cardId: 'A', eventId: P, kind: 1618, linked: true }, { cardId: 'B', eventId: B, kind: 1618 }], []);
		const [filters, onEvent] = vi.mocked(liveEvents).mock.calls[0] as any;
		const since = expect.any(Number);
		expect(filters.slice(1)).toEqual([
			{ kinds: [1618, 1617], '#q': [A], since },
			{ kinds: [1111], '#E': [A], since },
			{ kinds: [1111], '#q': [B], since } // the linked P gets no link filters of its own
		]);
		onEvent({ id: 'y', kind: 1618, tags: [['q', A]] });
		vi.advanceTimersByTime(1000);
		expect(boardStore.refreshTrackedCards).toHaveBeenLastCalledWith(['A']);
		onEvent(ev([P]));
		vi.advanceTimersByTime(1000);
		expect(boardStore.refreshTrackedCards).toHaveBeenLastCalledWith(['A']);
		onEvent({ id: 'z', kind: 1111, tags: [['E', 'c'.repeat(64)], ['q', B]] });
		vi.advanceTimersByTime(1000);
		expect(boardStore.refreshTrackedCards).toHaveBeenLastCalledWith(['B']);
	});

	it('same id set does not resubscribe', () => {
		const t = [{ cardId: 'A', eventId: A }];
		live.watch('b1', t, []);
		live.watch('b1', [...t], []);
		expect(liveEvents).toHaveBeenCalledTimes(1);
	});

	it('new repo relays resubscribe once, keeping since for the same board', () => {
		vi.setSystemTime(1_000_000);
		live.watch('b1', [{ cardId: 'A', eventId: A }], []);
		vi.setSystemTime(2_000_000);
		live.watch('b1', [{ cardId: 'A', eventId: A }], ['wss://r/']);
		live.watch('b1', [{ cardId: 'A', eventId: A }], ['wss://r/']);
		expect(liveEvents).toHaveBeenCalledTimes(2);
		const [filters] = vi.mocked(liveEvents).mock.calls[1] as any;
		expect(filters[0].since).toBe(1000);
	});

	it('trackerLive ignores events after rewatch', () => {
		live.watch('b1', [{ cardId: 'A', eventId: A }], []);
		const old = (vi.mocked(liveEvents).mock.calls[0] as any)[1];
		live.watch('b2', [{ cardId: 'B', eventId: B }], []);
		expect(unsub).toHaveBeenCalled();
		old(ev([A]));
		vi.advanceTimersByTime(1000);
		expect(boardStore.refreshTrackedCards).not.toHaveBeenCalled();
	});

	it('no tracked cards → no subscription', () => {
		live.watch('b1', [], []);
		expect(liveEvents).not.toHaveBeenCalled();
	});
});
