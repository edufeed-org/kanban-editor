// Share-link / demo loaders: fold, tombstones and the author filter apply before cards are placed.
import { describe, it, expect } from 'vitest';
import type { NostrEvent } from 'nostr-tools';
import { Board } from '$lib/classes/BoardModel';
import { BoardOperations } from './operations';

const OWNER = 'o'.repeat(64);
const M1 = 'm'.repeat(64);
const STRANGER = 's'.repeat(64);

const card = (id: string, pubkey: string, d: string, s: string, created_at: number, extra: string[][] = []): NostrEvent => ({
	kind: 30302,
	content: '',
	sig: 's',
	id,
	pubkey,
	created_at,
	tags: [['d', d], ['a', `30301:${OWNER}:b1`], ['title', `${d}@${id}`], ['s', s], ...extra]
});

describe('BoardOperations.addCardsFromNostrEvents', () => {
	it('places exactly the live cards, newest version once, without tombstones or strangers', () => {
		const board = new Board({
			id: 'b1',
			name: 'b1',
			author: OWNER,
			maintainers: [M1],
			columns: [
				{ id: 'col-a', name: 'A', cards: [] },
				{ id: 'col-b', name: 'B', cards: [] }
			]
		});

		BoardOperations.addCardsFromNostrEvents(
			board,
			[
				card('e1', OWNER, 'live', 'A', 10),
				card('e2', OWNER, 'gone', 'A', 10),
				card('e3', M1, 'gone', 'A', 20, [['archived', '1']]),
				card('e4', STRANGER, 'evil', 'A', 30),
				card('e5', OWNER, 'moved', 'A', 10),
				card('e6', M1, 'moved', 'B', 20)
			],
			(pk) => board.isMaintainer(pk)
		);

		const placed = board.columns.map((c) => [c.name, c.cards.map((x) => x.heading)]);
		expect(placed).toEqual([
			['A', ['live@e1']],
			['B', ['moved@e6']]
		]);
	});

	it('applies overrides to every placed card (demo copy)', () => {
		const board = new Board({ id: 'b1', name: 'b1', columns: [{ id: 'col-a', name: 'A', cards: [] }] });
		BoardOperations.addCardsFromNostrEvents(board, [card('e1', OWNER, 'c1', 'A', 10)], () => true, { authorName: 'Demo User' });
		expect(board.columns[0].cards[0].authorName).toBe('Demo User');
	});
});
