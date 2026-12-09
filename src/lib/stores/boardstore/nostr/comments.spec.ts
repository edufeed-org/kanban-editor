import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Board, Card, Column } from '$lib/classes/BoardModel';
import { query } from '$lib/nostr/pool';
import { buildCardRef, buildCardRefs, commentIssue, loadComments } from './comments';
import { NostrIntegration } from '../nostr';

vi.mock('$lib/nostr/pool', () => ({ query: vi.fn(), hintRelays: (h: string[] = []) => ['wss://default', ...h] }));
const publishOrQueue = vi.fn();
vi.mock('$lib/stores/syncManager.svelte.js', () => ({ getSyncManager: () => ({ publishOrQueue }) }));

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

describe('buildCardRef', () => {
	const board = new Board({ id: 'b1', name: 'B', author: OWNER });

	it('falls back to the board owner for a display-name card author', () => {
		expect(buildCardRef(board, 'c1', 'Dev User')).toBe(`30302:${OWNER}:c1`);
	});

	it('uses a hex card author', () => {
		expect(buildCardRef(board, 'c1', M1)).toBe(`30302:${M1}:c1`);
	});

	it('returns null when no hex address exists', () => {
		const b = new Board({ id: 'b1', name: 'B', author: 'Dev User' });
		expect(buildCardRef(b, 'c1', 'Dev User')).toBeNull();
	});
});

describe('publishComment', () => {
	it('publishes nothing and keeps the local comment when there is no hex address', async () => {
		publishOrQueue.mockReset();
		const b = new Board({ id: 'b1', name: 'B', author: 'Dev User' });
		const col = new Column({ id: 'col', name: 'C' });
		const card = col.addCard({ id: 'c1', heading: 'H', author: 'Dev User' });
		card.comments = [{ id: 'cm1', text: 't', author: 'x', createdAt: new Date().toISOString() } as any];
		b.addColumn(col);

		const nostr = new NostrIntegration();
		nostr.ready = true;
		await nostr.publishComment(b, 'c1', 'cm1');

		expect(publishOrQueue).not.toHaveBeenCalled();
		expect(card.comments).toHaveLength(1);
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

	it('keeps a comment once when 1111 and legacy filters return the same id', async () => {
		const b = new Board({ id: 'b1', name: 'B', author: OWNER });
		const col = new Column({ id: 'col', name: 'C' });
		col.addCard({ id: 'c1', heading: 'H' });
		b.addColumn(col);
		const ev = { id: 'e1', kind: 1111, pubkey: OWNER, created_at: 100, content: 'x', tags: [] };
		vi.mocked(query).mockResolvedValue([ev, ev] as any);

		await loadComments(b, 'c1');

		expect(b.findCardAndColumn('c1')!.card.comments).toHaveLength(1);
	});
});

describe('tracker card comments', () => {
	const ISSUE_ID = 'f'.repeat(64);
	const OPENER = 'c'.repeat(64);
	const tracked = { kind: 1621, eventId: ISSUE_ID, relay: 'wss://git.example', author: OPENER };
	const setup = (publishState?: 'encrypted') => {
		const b = new Board({ id: 'b1', name: 'B', author: OWNER, ...(publishState ? { publishState } : {}) });
		const col = new Column({ id: 'col', name: 'C' });
		col.addCard({ id: 'c1', heading: 'H', author: OWNER, tracked });
		b.addColumn(col);
		return { b, card: b.findCardAndColumn('c1')!.card }; // addColumn copies the column
	};

	beforeEach(() => {
		localStorage.clear();
		vi.mocked(query).mockReset();
		publishOrQueue.mockReset();
	});

	it('also reads the issue comments, on the git relays', async () => {
		const { b } = setup();
		vi.mocked(query).mockResolvedValue([{ id: 'e1', kind: 1111, pubkey: OPENER, created_at: 100, content: 'on issue', tags: [] }] as any);

		await loadComments(b, 'c1');

		const [filters, opts] = vi.mocked(query).mock.calls[0] as any[];
		expect(filters).toContainEqual({ kinds: [1111], '#E': [ISSUE_ID] });
		expect(filters).toContainEqual({ kinds: [1], '#e': [ISSUE_ID] });
		expect(opts.relays).toEqual(expect.arrayContaining(['wss://git.example', 'wss://relay.ngit.dev']));
		expect(b.findCardAndColumn('c1')!.card.comments!.map((c) => c.text)).toEqual(['on issue']);
	});

	it('publishes a new comment onto the issue, unsealed', async () => {
		const { b, card } = setup();
		card.comments = [{ id: 'cm1', text: 'hi', author: OWNER, createdAt: new Date().toISOString() } as any];
		const nostr = new NostrIntegration();
		nostr.ready = true;

		await nostr.publishComment(b, 'c1', 'cm1');

		const event = publishOrQueue.mock.calls[0][0];
		expect(event.kind).toBe(1111);
		expect(event.tags).toContainEqual(['E', ISSUE_ID, 'wss://git.example', OPENER]);
		expect(event.tags).toContainEqual(['K', '1621']);
		expect(event.tags).toContainEqual(['P', OPENER]);
		expect(event.tags.some((t: string[]) => t[0] === 'A')).toBe(false);
	});

	it('keeps comments on an encrypted board on the card', () => {
		const { b, card } = setup('encrypted');
		expect(commentIssue(b, card)).toBeUndefined();
	});
});
