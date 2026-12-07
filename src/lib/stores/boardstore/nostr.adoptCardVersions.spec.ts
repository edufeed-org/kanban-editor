// Removing a maintainer: the owner republishes the card versions that maintainer wrote last.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NostrEvent } from 'nostr-tools';
import { query } from '$lib/nostr/pool';
import { Board } from '$lib/classes/BoardModel';
import { NostrIntegration } from './nostr';

const OWNER = 'o'.repeat(64);
const GONE = 'g'.repeat(64);
const STAYS = 'm'.repeat(64);
const STRANGER = 's'.repeat(64);

const publishOrQueue = vi.fn(async (e: any) => ({ ...e, id: 'new' }));
vi.mock('$lib/nostr/pool', () => ({ query: vi.fn() }));
vi.mock('./nostr/auth.js', () => ({ getCurrentPubkeyOrNull: () => OWNER, hasCurrentPubkey: () => true }));
vi.mock('../syncManager.svelte.js', () => ({ getSyncManager: () => ({ publishOrQueue }) }));

const BOARD_REF = `30301:${OWNER}:b1`;
const card = (id: string, pubkey: string, d: string, ts: number, extra: string[][] = []): NostrEvent => ({
	kind: 30302, id, pubkey, sig: 's', content: '', created_at: Math.floor(ts / 1000),
	tags: [['d', d], ['a', BOARD_REF], ['title', `${d} by ${id}`], ['author', OWNER], ['ts', String(ts)], ...extra],
});

function setup(events: NostrEvent[]) {
	vi.mocked(query).mockImplementation(async (f: any) =>
		events.filter((e) => (!f.authors || f.authors.includes(e.pubkey)) && (!f['#d'] || f['#d'].includes(e.tags[0][1]))
			&& (!f['#a'] || e.tags.some((t) => t[0] === 'a' && f['#a'].includes(t[1])))));
	const n = new NostrIntegration();
	(n as any).ready = true;
	const board = new Board({ id: 'b1', name: 'B', author: OWNER, maintainers: [STAYS] }); // GONE already removed
	return { n, board };
}

beforeEach(() => {
	publishOrQueue.mockClear();
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('adoptCardVersions', () => {
	it('republishes only the cards whose newest allowed version the removed maintainer wrote, tombstones too', async () => {
		const { n, board } = setup([
			card('o1', OWNER, 'c1', 1_000_000), card('g1', GONE, 'c1', 2_000_000), // GONE wrote last: adopt
			card('g2', GONE, 'c2', 1_000_000), card('m2', STAYS, 'c2', 2_000_000), // edited since: keep m2
			card('g3', GONE, 'c3', 2_000_000, [['archived', '1'], ['binned']]), card('o3', OWNER, 'c3', 1_000_000), // their delete stays
			card('g4', GONE, 'c4', 1_000_000), card('x4', STRANGER, 'c4', 3_000_000), // a stranger does not count
		]);

		expect(await n.adoptCardVersions(board, GONE)).toBe(3);

		const sent = publishOrQueue.mock.calls.map((c: any) => c[0]);
		expect(sent.map((e: any) => e.tags.find((t: string[]) => t[0] === 'title')[1]).sort()).toEqual(['c1 by g1', 'c3 by g3', 'c4 by g4']);
		const c1 = sent.find((e: any) => e.tags[0][1] === 'c1');
		expect(c1.tags).toContainEqual(['author', OWNER]); // creator unchanged
		expect(c1.tags.filter((t: string[]) => t[0] === 'ts')).toEqual([['ts', '2000000']]); // edit time kept
		expect(c1.created_at).toBeGreaterThan(2_000);
		expect(sent.find((e: any) => e.tags[0][1] === 'c3').tags).toContainEqual(['archived', '1']);
	});

	it('never re-signs a copy that could overwrite or move a card of the owner on another board', async () => {
		const OTHER_REF = `30301:${OWNER}:other-board`;
		const { n, board } = setup([
			// d of an owner card on another board
			{ ...card('o9', OWNER, 'x1', 1_000_000), tags: [['d', 'x1'], ['a', OTHER_REF], ['title', 'other board card']] },
			card('g9', GONE, 'x1', 2_000_000),
			// a second `a` tag pointing elsewhere
			card('g8', GONE, 'x2', 2_000_000, [['a', OTHER_REF]]),
			card('g7', GONE, 'ok', 2_000_000),
		]);

		expect(await n.adoptCardVersions(board, GONE)).toBe(1);
		expect(publishOrQueue.mock.calls.map((c: any) => c[0].tags[0][1])).toEqual(['ok']);
	});

	it('does nothing for a non-owner', async () => {
		const { n, board } = setup([card('g1', GONE, 'c1', 2_000_000)]);
		board.author = STAYS;
		expect(await n.adoptCardVersions(board, GONE)).toBe(0);
		expect(publishOrQueue).not.toHaveBeenCalled();
	});
});
