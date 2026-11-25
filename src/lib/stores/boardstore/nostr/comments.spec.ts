import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Board, Card, Column } from '$lib/classes/BoardModel';
import { query } from '$lib/nostr/pool';
import { buildCardRefs, loadComments } from './comments';

vi.mock('$lib/nostr/pool', () => ({ query: vi.fn() }));

const OWNER = 'a'.repeat(64);
const M1 = 'b'.repeat(64);

describe('buildCardRefs', () => {
	it('covers owner, maintainers and original author once each', () => {
		const b = new Board({ id: 'b1', name: 'B', author: OWNER, maintainers: [M1] });
		const c = new Card({ id: 'c1', heading: 'H', author: M1 });
		expect(buildCardRefs(b, c).sort()).toEqual([`30302:${M1}:c1`, `30302:${OWNER}:c1`].sort());
	});

	it('skips values that are not hex pubkeys', () => {
		const b = new Board({ id: 'b1', name: 'B', author: OWNER });
		const c = new Card({ id: 'c1', heading: 'H', author: 'Dev User' });
		expect(buildCardRefs(b, c)).toEqual([`30302:${OWNER}:c1`]);
	});
});

describe('loadComments', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.mocked(query).mockReset();
	});

	it('queries 1111 by #A and legacy kind 1 by #a, merges both', async () => {
		const b = new Board({ id: 'b1', name: 'B', author: OWNER, maintainers: [M1] });
		const col = new Column({ id: 'col', name: 'C' });
		col.addCard({ id: 'c1', heading: 'H', author: M1 });
		b.addColumn(col);
		vi.mocked(query).mockResolvedValue([
			{ id: 'e2', kind: 1111, pubkey: M1, created_at: 200, content: 'new', tags: [] },
			{ id: 'e1', kind: 1, pubkey: OWNER, created_at: 100, content: 'old', tags: [] }
		] as any);

		await loadComments(b, 'c1');

		const refs = [`30302:${OWNER}:c1`, `30302:${M1}:c1`];
		const filters = vi.mocked(query).mock.calls[0][0] as any[];
		expect(filters[0]).toEqual({ kinds: [1111], '#A': expect.arrayContaining(refs) });
		expect(filters[1]).toEqual({ kinds: [1], '#a': expect.arrayContaining(refs) });
		const texts = b.findCardAndColumn('c1')!.card.comments!.map((c) => c.text);
		expect(texts).toEqual(['old', 'new']);
	});
});
