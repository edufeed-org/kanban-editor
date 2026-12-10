import type { Filter } from 'nostr-tools';
import { hintRelays } from '$lib/nostr/pool';
import { ISSUE, PATCH, PR, linkFilters, trackedFilter } from '$lib/nostr/gitIssues';
import { liveEvents } from './boardstore/nostr/subscriptions';
import { boardStore } from './kanbanStore.svelte';

const DEBOUNCE_MS = 1000;
const IDS_PER_FILTER = 480; // as ngit batches #e

export interface TrackedCardRef {
	cardId: string;
	eventId: string;
	relay?: string;
	kind?: number; // the card's issue or PR: also watch for new links
	linked?: boolean; // a linked item of the card: only its status counts
}

/**
 * Live refresh of the open board's tracker cards: status, labels, roles and PR updates name the tracked event by `#e`;
 * new PRs quoting an issue (`q`) and comments on it (`E`) can link a PR. Linked PRs are watched as refs of their card.
 */
export class TrackerLive {
	private key = '';
	private board = '';
	private since = 0;
	private run = 0;
	private sub: { unsubscribe(): void } | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private pending = new Set<string>();

	watch(boardId: string, tracked: TrackedCardRef[], repoRelays: string[]): void {
		const relays = hintRelays([...tracked.flatMap((t) => (t.relay ? [t.relay] : [])), ...repoRelays]);
		const key = JSON.stringify([boardId, tracked.map((t) => t.eventId).sort(), [...relays].sort()]);
		if (key === this.key) return;
		// same board: keep `since`, so a resubscribe (new ids or relays) leaves no gap
		const since = boardId === this.board && this.since ? this.since : Math.floor(Date.now() / 1000);
		this.stop();
		this.key = key;
		this.board = boardId;
		this.since = since;
		if (!tracked.length) return;
		const run = this.run;
		const cardsOf = new Map<string, string[]>();
		for (const t of tracked) cardsOf.set(t.eventId, [...(cardsOf.get(t.eventId) ?? []), t.cardId]);
		const ids = [...cardsOf.keys()];
		const own = (pick: (k: number | undefined) => boolean) => [...new Set(tracked.filter((t) => !t.linked && pick(t.kind)).map((t) => t.eventId))];
		const issueIds = own((k) => k === ISSUE);
		const prIds = own((k) => k === PR || k === PATCH);
		const filters: Filter[] = [];
		for (let i = 0; i < ids.length; i += IDS_PER_FILTER) filters.push(trackedFilter(ids.slice(i, i + IDS_PER_FILTER), since));
		for (let i = 0; i < Math.max(issueIds.length, prIds.length); i += IDS_PER_FILTER)
			filters.push(...linkFilters(issueIds.slice(i, i + IDS_PER_FILTER), prIds.slice(i, i + IDS_PER_FILTER), since));
		this.sub = liveEvents(
			filters,
			(event) => {
				if (run !== this.run) return;
				for (const t of event.tags) if (t[0] === 'e' || t[0] === 'E' || t[0] === 'q') cardsOf.get(t[1])?.forEach((c) => this.pending.add(c));
				if (this.pending.size) this.flushSoon(run);
			},
			relays
		);
	}

	stop(): void {
		this.run++;
		this.key = '';
		this.board = '';
		this.since = 0;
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
