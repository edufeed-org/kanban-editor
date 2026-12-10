import { hintRelays } from '$lib/nostr/pool';
import { trackedFilter } from '$lib/nostr/gitIssues';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';

const DEBOUNCE_MS = 1000;
const IDS_PER_FILTER = 480; // as ngit batches #e

export interface TrackedCardRef {
	cardId: string;
	eventId: string;
	relay?: string;
}

/** Live refresh of the open board's tracker cards: status, labels, roles and PR updates name the tracked event by `#e`. */
export class TrackerLive {
	private key = '';
	private run = 0;
	private sub: { unsubscribe(): void } | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private pending = new Set<string>();

	watch(boardId: string, tracked: TrackedCardRef[], repoRelays: string[]): void {
		const key = JSON.stringify([boardId, tracked.map((t) => t.eventId).sort()]);
		if (key === this.key) return;
		this.stop();
		this.key = key;
		if (!tracked.length) return;
		const run = this.run;
		const cardsOf = new Map<string, string[]>();
		for (const t of tracked) cardsOf.set(t.eventId, [...(cardsOf.get(t.eventId) ?? []), t.cardId]);
		const ids = [...cardsOf.keys()];
		const since = Math.floor(Date.now() / 1000);
		const filters = [];
		for (let i = 0; i < ids.length; i += IDS_PER_FILTER) filters.push(trackedFilter(ids.slice(i, i + IDS_PER_FILTER), since));
		const relays = hintRelays([...tracked.flatMap((t) => (t.relay ? [t.relay] : [])), ...repoRelays]);
		this.sub = liveEvents(
			filters,
			(event) => {
				if (run !== this.run) return;
				for (const t of event.tags) if (t[0] === 'e') cardsOf.get(t[1])?.forEach((c) => this.pending.add(c));
				if (this.pending.size) this.flushSoon(run);
			},
			relays
		);
	}

	stop(): void {
		this.run++;
		this.key = '';
		this.sub?.unsubscribe();
		this.sub = null;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.pending.clear();
	}

	private flushSoon(run: number): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = null;
			if (run !== this.run) return;
			const ids = [...this.pending];
			this.pending.clear();
			void boardStore.refreshTrackedCards(ids);
		}, DEBOUNCE_MS);
	}
}

export const trackerLive = new TrackerLive();
