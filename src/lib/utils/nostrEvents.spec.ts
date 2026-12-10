// src/lib/utils/nostrEvents.spec.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { 
    boardToNostrEvent,
    nostrEventToBoard,
    cardToNostrEvent, 
    createCommentEvent,
    createIssueCommentEvent, 
    nostrEventToCard,
    createBoardNaddr,
    resolveAuthorIdentifier,
    resolveScopedShortlink,
    shortlinkAuthorSegment,
    createBoardNaddrUrl,
    decodeBoardNaddr,
    slugifyBoardName,
    createShortlinkEvent,
    createDeletionEvent,
    resolveShortlink,
    resolveShortlinkBySlug,
    clearShortlinkCache,
    cacheShortlink,
    EVENT_KINDS,
    isLegacyBoardEvent,
    isLegacyCardEvent,
    foldCardEvents,
    trackerCardId
} from './nostrEvents.js';
import { Card, Board } from '../classes/BoardModel.js';
import { query } from '$lib/nostr/pool';
import * as nip19 from 'nostr-tools/nip19';

vi.mock('$lib/nostr/pool', () => ({ query: vi.fn() }));

describe('nostrEvents - Card Serialization', () => {
    
    describe('cardToNostrEvent', () => {
        it('should include image tag when card has image', () => {
            const card = new Card({
                heading: 'Test Card',
                image: 'https://example.com/image.jpg'
            });
            
            const event = cardToNostrEvent(
                card,
                'Column Name',
                0,
                '30301:author:board-id'
            );
            
            const imageTag = event.tags.find(t => t[0] === 'image');
            expect(imageTag).toBeDefined();
            expect(imageTag?.[1]).toBe('https://example.com/image.jpg');
        });
        
        it('should include name tag when card has authorName', () => {
            const card = new Card({
                heading: 'Test Card',
                authorName: 'Johan Amos Comenius'
            });
            
            const event = cardToNostrEvent(
                card,
                'Column Name',
                0,
                '30301:author:board-id'
            );
            
            const nameTag = event.tags.find(t => t[0] === 'name');
            expect(nameTag).toBeDefined();
            expect(nameTag?.[1]).toBe('Johan Amos Comenius');
        });
    });
    
    describe('nostrEventToCard - Round-Trip', () => {
        it('should drop non-http(s) links from r tags', () => {
            const card = nostrEventToCard({
                kind: 30302, id: 'e1', pubkey: 'pk', sig: 's', created_at: 1, content: '',
                tags: [
                    ['d', 'card-1'], ['title', 'T'],
                    ['r', 'javascript:alert(1)', 'bad'],
                    ['r', 'data:text/html,<script>', 'bad2'],
                    ['r', 'https://example.com', 'ok'],
                    ['r', 'HTTP://example.org', 'ok2'],
                ],
            } as any);
            expect(card.links?.map(l => l.url)).toEqual(['https://example.com', 'HTTP://example.org']);
        });

        it('should preserve image in round-trip', () => {
            const card = new Card({
                heading: 'Test Card',
                image: 'https://example.com/image.jpg'
            });
            
            const event = cardToNostrEvent(
                card,
                'Column Name',
                0,
                '30301:author:board-id'
            );
            
            // Mock event mit id und pubkey
            const signed = { ...event, id: 'event-123', pubkey: 'pubkey-123', sig: 'sig' };
            
            const deserializedCard = nostrEventToCard(signed);
            
            expect(deserializedCard.image).toBe('https://example.com/image.jpg');
        });
        
        it('should preserve authorName in round-trip', () => {
            const card = new Card({
                heading: 'Test Card',
                authorName: 'Johan Amos Comenius'
            });
            
            const event = cardToNostrEvent(
                card,
                'Column Name',
                0,
                '30301:author:board-id'
            );
            
            const signed = { ...event, id: 'event-123', pubkey: 'pubkey-123', sig: 'sig' };
            
            const deserializedCard = nostrEventToCard(signed);
            
            expect(deserializedCard.authorName).toBe('Johan Amos Comenius');
        });
        
        it('should preserve attendees in round-trip', () => {
            const card = new Card({
                heading: 'Test Card',
                author: 'author-pubkey',
                attendees: ['attendee1', 'attendee2']
            });
            
            const event = cardToNostrEvent(
                card,
                'Column Name',
                0,
                '30301:author:board-id'
            );
            
            const signed = { ...event, id: 'event-123', pubkey: 'author-pubkey', sig: 'sig' };
            
            const deserializedCard = nostrEventToCard(signed);
            
            expect(deserializedCard.attendees).toBeDefined();
            expect(deserializedCard.attendees?.length).toBe(2);
            expect(deserializedCard.attendees).toContain('attendee1');
            expect(deserializedCard.attendees).toContain('attendee2');
        });
    });
});

describe('nostrEvents - Comment Events', () => {
    const A1 = 'a'.repeat(64);

    it('comment is NIP-22', () => {
        const ref = `30302:${A1}:c1`;
        const e = createCommentEvent('hi', ref, 'evid');
        expect(e.kind).toBe(1111);
        expect(e.content).toBe('hi');
        expect(e.tags).toEqual([['A', ref], ['K', '30302'], ['P', A1], ['a', ref], ['e', 'evid'], ['k', '30302'], ['p', A1]]);
    });

    it('omits e when cardEventId is empty and P/p when the author is unknown', () => {
        const e = createCommentEvent('hi', '30302:unknown:c1', '');
        expect(e.tags).toEqual([['A', '30302:unknown:c1'], ['K', '30302'], ['a', '30302:unknown:c1'], ['k', '30302']]);
    });
});

describe('nostrEvents - naddr Link Generation', () => {
    const testBoardId = 'test-board-123';
    const testAuthorPubkey = 'a'.repeat(64); // 64-char hex pubkey
    const testRelays = ['wss://relay.damus.io', 'wss://nos.lol'];

    describe('createBoardNaddr', () => {
        it('should create a valid naddr string', () => {
            const naddr = createBoardNaddr(testBoardId, testAuthorPubkey);
            
            expect(naddr).toBeDefined();
            expect(naddr).toMatch(/^naddr1[a-z0-9]+$/);
        });

        it('should create naddr with relay hints', () => {
            const naddr = createBoardNaddr(testBoardId, testAuthorPubkey, testRelays);
            
            expect(naddr).toBeDefined();
            expect(naddr).toMatch(/^naddr1[a-z0-9]+$/);
            // naddr with relays should be longer
            const naddrWithoutRelays = createBoardNaddr(testBoardId, testAuthorPubkey);
            expect(naddr.length).toBeGreaterThan(naddrWithoutRelays.length);
        });

        it('should filter out invalid relay URLs', () => {
            const mixedRelays = ['wss://valid.relay', 'http://invalid', '', 'wss://another.valid'];
            const naddr = createBoardNaddr(testBoardId, testAuthorPubkey, mixedRelays);
            
            // Should still create a valid naddr
            expect(naddr).toMatch(/^naddr1[a-z0-9]+$/);
        });
    });

    describe('createBoardNaddrUrl', () => {
        it('should create a URL path starting with /cardsboard/', () => {
            const url = createBoardNaddrUrl(testBoardId, testAuthorPubkey);
            
            expect(url).toMatch(/^\/cardsboard\/naddr1[a-z0-9]+$/);
        });

        it('should include relay hints in URL', () => {
            const url = createBoardNaddrUrl(testBoardId, testAuthorPubkey, testRelays);
            
            expect(url).toMatch(/^\/cardsboard\/naddr1[a-z0-9]+$/);
        });
    });

    describe('decodeBoardNaddr', () => {
        it('should decode a valid naddr and return board info', () => {
            const naddr = createBoardNaddr(testBoardId, testAuthorPubkey, testRelays);
            const decoded = decodeBoardNaddr(naddr);
            
            expect(decoded).not.toBeNull();
            expect(decoded?.identifier).toBe(testBoardId);
            expect(decoded?.pubkey).toBe(testAuthorPubkey);
            expect(decoded?.kind).toBe(30301);
        });

        it('should include relay hints in decoded result', () => {
            const naddr = createBoardNaddr(testBoardId, testAuthorPubkey, testRelays);
            const decoded = decodeBoardNaddr(naddr);
            
            expect(decoded?.relays).toBeDefined();
            expect(decoded?.relays).toContain('wss://relay.damus.io');
            expect(decoded?.relays).toContain('wss://nos.lol');
        });

        it('should return null for invalid naddr', () => {
            const decoded = decodeBoardNaddr('invalid-naddr');
            expect(decoded).toBeNull();
        });

        it('should return null for empty string', () => {
            const decoded = decodeBoardNaddr('');
            expect(decoded).toBeNull();
        });

        it('should handle naddr with naddr1 prefix from URL', () => {
            const naddr = createBoardNaddr(testBoardId, testAuthorPubkey);
            // Simulate extracting from URL path
            const fromUrl = `/cardsboard/${naddr}`.split('/').pop()!;
            const decoded = decodeBoardNaddr(fromUrl);
            
            expect(decoded).not.toBeNull();
            expect(decoded?.identifier).toBe(testBoardId);
        });
    });

    describe('round-trip encoding/decoding', () => {
        it('should preserve board data through encode/decode cycle', () => {
            const originalBoardId = 'my-kanban-board';
            const originalAuthor = 'b'.repeat(64);
            const originalRelays = ['wss://relay1.example.com', 'wss://relay2.example.com'];
            
            const naddr = createBoardNaddr(originalBoardId, originalAuthor, originalRelays);
            const decoded = decodeBoardNaddr(naddr);
            
            expect(decoded?.identifier).toBe(originalBoardId);
            expect(decoded?.pubkey).toBe(originalAuthor);
            expect(decoded?.relays).toEqual(originalRelays);
        });

        it('should work with special characters in board ID', () => {
            const specialBoardId = 'board-with-special-chars_123';
            
            const naddr = createBoardNaddr(specialBoardId, testAuthorPubkey);
            const decoded = decodeBoardNaddr(naddr);
            
            expect(decoded?.identifier).toBe(specialBoardId);
        });
    });
});


describe('nostrEvents - Shortlink', () => {
    
    describe('slugifyBoardName', () => {
        it('should convert simple names to lowercase slug', () => {
            expect(slugifyBoardName('My Board')).toBe('my-board');
        });

        it('should handle German umlauts', () => {
            expect(slugifyBoardName('Über die Brücke')).toBe('ueber-die-bruecke');
        });

        it('should handle ß', () => {
            expect(slugifyBoardName('Große Straße')).toBe('grosse-strasse');
        });

        it('should remove diacritical marks', () => {
            expect(slugifyBoardName('Café résumé')).toBe('cafe-resume');
        });

        it('should replace special characters with hyphens', () => {
            expect(slugifyBoardName('Board: Test (v2) #1')).toBe('board-test-v2-1');
        });

        it('should collapse multiple hyphens', () => {
            expect(slugifyBoardName('A --- B')).toBe('a-b');
        });

        it('should remove leading and trailing hyphens', () => {
            expect(slugifyBoardName('--hello--')).toBe('hello');
        });

        it('should truncate to 48 characters', () => {
            const longName = 'A'.repeat(100);
            expect(slugifyBoardName(longName).length).toBeLessThanOrEqual(48);
        });

        it('should handle empty string', () => {
            expect(slugifyBoardName('')).toBe('');
        });

        it('should handle numbers', () => {
            expect(slugifyBoardName('Board 42')).toBe('board-42');
        });
    });

    describe('createShortlinkEvent', () => {

        it('should create event with correct kind', () => {
            const event = createShortlinkEvent(
                'my-slug',
                'naddr1abc123',
                'board-id',
                'author-pubkey',
                'My Board'
            );

            expect(event.kind).toBe(EVENT_KINDS.SHORTLINK);
        });

        it('should set d-tag to slug', () => {
            const event = createShortlinkEvent(
                'projekt-x',
                'naddr1abc123',
                'board-id',
                'author-pubkey',
                'Projekt X'
            );

            const dTag = event.tags.find(t => t[0] === 'd');
            expect(dTag).toBeDefined();
            expect(dTag?.[1]).toBe('projekt-x');
        });

        it('should set r-tag to naddr', () => {
            const naddr = 'naddr1qqs8vxfmpwqq5x7czsfy8';
            const event = createShortlinkEvent(
                'my-slug',
                naddr,
                'board-id',
                'author-pubkey',
                undefined
            );

            const rTag = event.tags.find(t => t[0] === 'r');
            expect(rTag).toBeDefined();
            expect(rTag?.[1]).toBe(naddr);
        });

        it('should set a-tag with board address', () => {
            const event = createShortlinkEvent(
                'my-slug',
                'naddr1abc',
                'board-123',
                'pubkey-abc',
                'Title'
            );

            const aTag = event.tags.find(t => t[0] === 'a');
            expect(aTag).toBeDefined();
            expect(aTag?.[1]).toBe(`${EVENT_KINDS.BOARD}:pubkey-abc:board-123`);
        });

        it('should include title tag when provided', () => {
            const event = createShortlinkEvent(
                'my-slug',
                'naddr1abc',
                'board-id',
                'author',
                'Mein Board Titel'
            );

            const titleTag = event.tags.find(t => t[0] === 'title');
            expect(titleTag).toBeDefined();
            expect(titleTag?.[1]).toBe('Mein Board Titel');
        });

        it('should not include title tag when undefined', () => {
            const event = createShortlinkEvent(
                'my-slug',
                'naddr1abc',
                'board-id',
                'author',
                undefined
            );

            const titleTag = event.tags.find(t => t[0] === 'title');
            expect(titleTag).toBeUndefined();
        });

        it('should set content to naddr', () => {
            const naddr = 'naddr1qqs8vxfmpwqq5x7czsfy8';
            const event = createShortlinkEvent(
                'my-slug',
                naddr,
                'board-id',
                'author',
                undefined
            );

            expect(event.content).toBe(naddr);
        });
    });

    describe('resolveShortlink', () => {

        it('should resolve slug via r-tag', async () => {
            const expectedNaddr = createBoardNaddr('board-1', 'c'.repeat(64));
            vi.mocked(query).mockResolvedValue([{
                    tags: [['d', 'my-slug'], ['r', expectedNaddr]],
                    content: 'fallback-content',
                }] as any);

            const result = await resolveShortlink('my-slug', 'author-pub');
            expect(result).toBe(expectedNaddr);
            expect(query).toHaveBeenCalledWith({
                kinds: [EVENT_KINDS.SHORTLINK],
                authors: ['author-pub'],
                '#d': ['my-slug']
            });
        });

        it('should fallback to content when no r-tag', async () => {
            const fallback = createBoardNaddr('board-2', 'c'.repeat(64));
            vi.mocked(query).mockResolvedValue([{
                    tags: [['d', 'my-slug']],
                    content: fallback,
                }] as any);

            const result = await resolveShortlink('my-slug', 'author-pub');
            expect(result).toBe(fallback);
        });

        it('should return null when event not found', async () => {
            vi.mocked(query).mockResolvedValue([]);

            const result = await resolveShortlink('nonexistent', 'author-pub');
            expect(result).toBeNull();
        });

        it('should return null when event has no r-tag and empty content', async () => {
            vi.mocked(query).mockResolvedValue([{
                    tags: [['d', 'my-slug']],
                    content: '',
                }] as any);

            const result = await resolveShortlink('my-slug', 'author-pub');
            expect(result).toBeNull();
        });
    });

    describe('author-scoped shortlinks (/b/<autor>/<slug>)', () => {
        const PK = 'd'.repeat(64);

        it('resolves npub and hex author segments without network', async () => {
            expect(await resolveAuthorIdentifier(PK)).toBe(PK);
            expect(await resolveAuthorIdentifier(nip19.npubEncode(PK))).toBe(PK);
            expect(await resolveAuthorIdentifier('not-an-id')).toBeNull();
        });

        it('only queries the given author and ignores non-naddr targets', async () => {
            vi.mocked(query).mockResolvedValue([
                { created_at: 2, tags: [['d', 's'], ['r', 'https://evil.example']], content: '' }
            ] as any);
            expect(await resolveScopedShortlink(PK, 's')).toBeNull();
            expect(query).toHaveBeenLastCalledWith({ kinds: [EVENT_KINDS.SHORTLINK], authors: [PK], '#d': ['s'] });
        });

        it('accepts a link to another author\'s board (editor-made links) and takes the newest', async () => {
            const older = createBoardNaddr('old', 'e'.repeat(64));
            const newer = createBoardNaddr('new', 'e'.repeat(64));
            vi.mocked(query).mockResolvedValue([
                { created_at: 1, tags: [['r', older]], content: '' },
                { created_at: 5, tags: [['r', newer]], content: '' }
            ] as any);
            expect(await resolveScopedShortlink(nip19.npubEncode(PK), 's')).toBe(newer);
        });

        it('builds the author segment from verified NIP-05, else npub', () => {
            expect(shortlinkAuthorSegment(PK, '_@edufeed.org')).toBe('edufeed.org');
            expect(shortlinkAuthorSegment(PK, 'Laoc@edufeed.org')).toBe('laoc@edufeed.org');
            expect(shortlinkAuthorSegment(PK)).toBe(nip19.npubEncode(PK));
        });
    });

    describe('resolveShortlinkBySlug', () => {
        const PK_A = 'a'.repeat(64);
        const PK_B = 'b'.repeat(64);
        const PK_C = 'c'.repeat(64);
        const naddrOf = (pk: string, id = 'board-1') => createBoardNaddr(id, pk);
        const ev = (pubkey: string, target: string, created_at: number, withR = true) => ({
            tags: withR ? [['d', 'slug'], ['r', target]] : [['d', 'slug']],
            content: target,
            pubkey,
            created_at,
        });

        beforeEach(() => {
            clearShortlinkCache();
        });

        it('should resolve slug without author', async () => {
            vi.mocked(query).mockResolvedValue([ev(PK_A, naddrOf(PK_A), 1000)] as any);

            const result = await resolveShortlinkBySlug('slug');
            expect(result).toEqual({ naddr: naddrOf(PK_A), authorPubkey: PK_A });
        });

        it('should return null when no events found', async () => {
            vi.mocked(query).mockResolvedValue([]);

            const result = await resolveShortlinkBySlug('nonexistent', 0);
            expect(result).toBeNull();
        });

        it('should pick latest valid event (Last-Write-Wins)', async () => {
            vi.mocked(query).mockResolvedValue([
                ev(PK_A, naddrOf(PK_A), 1000),
                ev(PK_B, naddrOf(PK_B), 3000),
                ev(PK_C, naddrOf(PK_C), 2000),
            ] as any);

            const result = await resolveShortlinkBySlug('slug');
            expect(result).toEqual({ naddr: naddrOf(PK_B), authorPubkey: PK_B });
        });

        it('should ignore newer events pointing to a board of another author (hijack)', async () => {
            vi.mocked(query).mockResolvedValue([
                ev(PK_A, naddrOf(PK_A), 1000),
                ev(PK_B, naddrOf(PK_A, 'other-board'), 5000), // B claims A's board
                ev(PK_C, 'https://evil.example', 6000), // not an naddr
            ] as any);

            const result = await resolveShortlinkBySlug('slug', 0);
            expect(result).toEqual({ naddr: naddrOf(PK_A), authorPubkey: PK_A });
        });

        it('should return null when only invalid events exist', async () => {
            vi.mocked(query).mockResolvedValue([ev(PK_B, naddrOf(PK_A), 5000)] as any);

            expect(await resolveShortlinkBySlug('slug', 0)).toBeNull();
        });

        it('should fallback to content when no r-tag', async () => {
            vi.mocked(query).mockResolvedValue([ev(PK_A, naddrOf(PK_A), 1000, false)] as any);

            const result = await resolveShortlinkBySlug('slug');
            expect(result).toEqual({ naddr: naddrOf(PK_A), authorPubkey: PK_A });
        });

        it('should ignore invalid cache entries', async () => {
            cacheShortlink('slug', naddrOf(PK_A), PK_B);
            vi.mocked(query).mockResolvedValue([]);

            expect(await resolveShortlinkBySlug('slug', 0)).toBeNull();
        });
    });
});

describe('nostrEvents - builders return unsigned templates', () => {
    it('createDeletionEvent has kind, created_at and no signature fields', () => {
        const ev = createDeletionEvent('30302:pk:card-1', true, 'bye', 'evt-1');
        expect(ev.kind).toBe(5);
        expect(typeof ev.created_at).toBe('number');
        expect(ev).not.toHaveProperty('sig');
        expect(ev).not.toHaveProperty('id');
        expect(ev.tags).toContainEqual(['e', 'evt-1']);
    });
});

describe('nostrEvents - Board event v2', () => {
  const OWNER = 'a'.repeat(64);
  const M1 = 'b'.repeat(64);
  it('board v2: empty content, alt, one t per tag, no owner p-tag', () => {
    const b = new Board({ id: 'b1', name: 'N', description: 'desc', author: OWNER, maintainers: [M1], tags: ['x', 'y'] });
    const e = boardToNostrEvent(b);
    expect(e.content).toBe('');
    expect(e.tags).toContainEqual(['alt', 'Kanban board: N']);
    expect(e.tags.filter(t => t[0] === 't')).toEqual([['t', 'x'], ['t', 'y']]);
    expect(e.tags.filter(t => t[0] === 'p')).toEqual([['p', M1]]);
    expect(e.tags.some(t => t[0] === 'a')).toBe(false);
  });
  it('board parse: owner is event.pubkey; legacy owner p-tag and multi-value t are tolerated', () => {
    const p = nostrEventToBoard({ kind: 30301, pubkey: OWNER, created_at: 1, id: 'i', sig: 's', content: 'legacy desc',
      tags: [['d', 'b1'], ['title', 'N'], ['p', OWNER], ['p', M1], ['t', 'x', 'y'], ['t', 'z']] });
    expect(p.author).toBe(OWNER);
    expect(p.maintainers).toEqual([M1]);
    expect(p.tags).toEqual(['x', 'y', 'z']);
    expect(p.description).toBe('legacy desc');
  });
  it('board parse: foreign board without p-tags has owner pubkey and no maintainers', () => {
    const p = nostrEventToBoard({ kind: 30301, pubkey: OWNER, created_at: 1, id: 'i', sig: 's', content: '',
      tags: [['d', 'b1'], ['title', 'N'], ['col', 'todo', 'To Do', '0']] });
    expect(p.author).toBe(OWNER);
    expect(p.maintainers).toEqual([]);
  });
});

describe('nostrEvents - Card event v2', () => {
  const OWNER = 'a'.repeat(64);
  const A1 = 'c'.repeat(64);
  const A2 = 'd'.repeat(64);
  it('card v2 tags', () => {
    const c = new Card({ id: 'c1', heading: 'H', content: 'body', author: A1, attendees: [A2], labels: ['l1'],
      links: [{ id: 'x', url: 'https://e.org', title: 'T' }] });
    const e = cardToNostrEvent(c, 'In Progress', 3, `30301:${OWNER}:b1`);
    expect(e.content).toBe('');
    for (const t of [['s', 'In Progress'], ['alt', 'Kanban card: H'], ['u', 'https://e.org', 'T'],
                     ['p', A2], ['t', 'l1'], ['author', A1], ['description', 'body']])
      expect(e.tags).toContainEqual(t);
    for (const name of ['col_label', 'label', 'r', 'comment-count'])
      expect(e.tags.some(t => t[0] === name)).toBe(false);
    expect(e.tags.filter(t => t[0] === 'p').every(t => t.length === 2)).toBe(true);
  });
  it('card v2 archived tombstone', () => {
    const e = cardToNostrEvent(new Card({ id: 'c1', heading: 'H' }), 'Done', 0, `30301:${OWNER}:b1`, { archived: true });
    expect(e.tags).toContainEqual(['archived', '1']);
    expect(e.tags).toContainEqual(['binned']); // Kanbanstr
    expect(nostrEventToCard({ ...e, pubkey: OWNER, id: 'i', sig: 's' }).archived).toBe(true);
  });
  it('reads either tombstone tag', () => {
    const parse = (extra: string[][]) => nostrEventToCard({ kind: 30302, pubkey: OWNER, created_at: 5, id: 'i', sig: 's',
      content: '', tags: [['d', 'c1'], ...extra] }).archived;
    expect(parse([['binned']])).toBe(true);
    expect(parse([['archived', '1']])).toBe(true);
    expect(parse([])).toBe(false);
  });
  it('parses a Kanbanstr card', () => {
    const p = nostrEventToCard({ kind: 30302, pubkey: A1, created_at: 5, id: 'i', sig: 's', content: '',
      tags: [['d', 'c9'], ['title', 'K'], ['description', 'd'], ['s', 'To Do'], ['rank', '10'],
             ['u', 'https://a.b'], ['p', A2], ['zap', A2], ['t', 'bug'], ['a', `30301:${OWNER}:b1`]] });
    expect(p).toMatchObject({ id: 'c9', heading: 'K', columnName: 'To Do', rank: 10, author: A1,
      attendees: [A2], labels: ['bug'], archived: false, isTracker: false, boardRef: `30301:${OWNER}:b1` });
    expect(p.links?.[0].url).toBe('https://a.b');
  });
  it('parses a legacy card and picks the 30301 a-tag', () => {
    const p = nostrEventToCard({ kind: 30302, pubkey: A1, created_at: 5, id: 'i', sig: 's', content: 'old body',
      tags: [['d', 'c1'], ['title', 'L'], ['a', '30142:x:y'], ['a', `30301:${OWNER}:b1`], ['s', 'col-uuid'],
             ['col_label', 'Doing'], ['label', 'l1'], ['r', 'https://e.org', 'T'], ['p', A1, '', 'author'], ['k', '30142']] });
    expect(p).toMatchObject({ columnName: 'col-uuid', labels: ['l1'], boardRef: `30301:${OWNER}:b1`,
      content: 'old body', isTracker: true });
    expect(p.links?.[0]).toMatchObject({ url: 'https://e.org', title: 'T' });
  });
});

describe('nostrEvents - legacy markers (migration)', () => {
    const PK = 'f'.repeat(64);
    const ev = (kind: number, tags: string[][], content = '') =>
        ({ kind, pubkey: PK, id: 'x', sig: 's', created_at: 1, tags, content }) as any;
    const v2Board = [['d', 'b'], ['title', 'B'], ['p', 'a'.repeat(64)], ['t', 'x'], ['t', 'y']];

    it('board: v2 is not legacy', () => {
        expect(isLegacyBoardEvent(ev(30301, v2Board))).toBe(false);
    });
    it('board: non-empty content is legacy', () => {
        expect(isLegacyBoardEvent(ev(30301, v2Board, 'desc'))).toBe(true);
    });
    it('board: owner p tag is legacy', () => {
        expect(isLegacyBoardEvent(ev(30301, [...v2Board, ['p', PK]]))).toBe(true);
    });
    it('board: multi-value t tag is legacy', () => {
        expect(isLegacyBoardEvent(ev(30301, [['d', 'b'], ['t', 'x', 'y']]))).toBe(true);
    });

    const v2Card = [['d', 'c'], ['s', 'Todo'], ['t', 'l'], ['u', 'https://x', 'X']];
    it('card: v2 is not legacy', () => {
        expect(isLegacyCardEvent(ev(30302, v2Card))).toBe(false);
    });
    it.each(['col_label', 'label', 'r'])('card: %s tag is legacy', (name) => {
        expect(isLegacyCardEvent(ev(30302, [...v2Card, [name, 'v']]))).toBe(true);
    });
});

describe('issue tracker cards', () => {
    const HEX = 'e'.repeat(64);
    const issue = { kind: 1621, eventId: HEX, relay: 'wss://r' };
    const trackerEvent = () => {
        const card = new Card({ id: 'c1', heading: 'Bug', content: 'body', labels: ['x'], tracked: issue });
        return { ...cardToNostrEvent(card, 'Todo', 0, '30301:pk:b1'), id: 'x', pubkey: 'pk', sig: '' };
    };
    const tagNames = (e: { tags: string[][] }) => e.tags.map(t => t[0]);

    it('writes k, e, title, alt and no description or t tags', () => {
        const e = trackerEvent();
        expect(e.tags).toContainEqual(['k', '1621']);
        expect(e.tags).toContainEqual(['e', HEX, 'wss://r']);
        expect(e.tags).toContainEqual(['title', 'Bug']);
        expect(e.tags).toContainEqual(['alt', 'Git issue: Bug']);
        expect(tagNames(e)).not.toContain('description');
        expect(tagNames(e)).not.toContain('t');
    });
    it('parses tracked from k 1621 + e', () => {
        const c = nostrEventToCard(trackerEvent());
        expect(c.tracked).toEqual(issue);
        expect(c.isTracker).toBe(true);
    });
    it('no tracked for k other than 1621 or without e', () => {
        const base = { id: 'x', pubkey: 'pk', kind: 30302, created_at: 1, content: '', sig: '' };
        const other = nostrEventToCard({ ...base, tags: [['d', 'c'], ['k', '1'], ['e', 'e1']] });
        const noE = nostrEventToCard({ ...base, tags: [['d', 'c'], ['k', '1621'], ['a', '30617:pk:r']] });
        expect(other.tracked).toBeUndefined();
        expect(other.isTracker).toBe(true);
        expect(noE.tracked).toBeUndefined();
        expect(noE.isTracker).toBe(true);
    });
    it('parses k=1618 and k=1617 tracker cards', () => {
        const base = { id: 'x', pubkey: 'pk', kind: 30302, created_at: 1, content: '', sig: '' };
        expect(nostrEventToCard({ ...base, tags: [['d', 'c'], ['k', '1618'], ['e', HEX]] }).tracked).toEqual({ kind: 1618, eventId: HEX });
        expect(nostrEventToCard({ ...base, tags: [['d', 'c'], ['k', '1617'], ['e', HEX]] }).tracked).toEqual({ kind: 1617, eventId: HEX });
    });
    it('ignores k=30023 cards as trackers', () => {
        const base = { id: 'x', pubkey: 'pk', kind: 30302, created_at: 1, content: '', sig: '' };
        expect(nostrEventToCard({ ...base, tags: [['d', 'c'], ['k', '30023'], ['e', HEX]] }).tracked).toBeUndefined();
    });
    it('alt says Pull request for a 1618 card', () => {
        const card = new Card({ id: 'c1', heading: 'Add', tracked: { kind: 1618, eventId: HEX } });
        expect(cardToNostrEvent(card, 'Todo', 0, '30301:pk:b1').tags).toContainEqual(['alt', 'Pull request: Add']);
    });
    it('createIssueCommentEvent sets K/k to the tracked kind', () => {
        const e = createIssueCommentEvent('hi', { eventId: HEX, kind: 1618 });
        expect(e.tags).toContainEqual(['K', '1618']);
        expect(e.tags).toContainEqual(['k', '1618']);
        expect(createIssueCommentEvent('hi', { eventId: HEX }).tags).toContainEqual(['K', '1621']);
    });
    it('no tracked for a non-hex e value', () => {
        const base = { id: 'x', pubkey: 'pk', kind: 30302, created_at: 1, content: '', sig: '' };
        const c = nostrEventToCard({ ...base, tags: [['d', 'c'], ['k', '1621'], ['e', 'nothex']] });
        expect(c.tracked).toBeUndefined();
        expect(c.isTracker).toBe(true);
    });
    it('board repo tags round-trip and the event has no a tag', () => {
        const board = new Board({ id: 'b1', name: 'B', author: 'pk', repos: [{ coord: '30617:pk:repo', relay: 'wss://r' }, { coord: '30617:pk:other' }] });
        const e = boardToNostrEvent(board);
        expect(e.tags).toContainEqual(['repo', '30617:pk:repo', 'wss://r']);
        expect(e.tags).toContainEqual(['repo', '30617:pk:other']);
        expect(tagNames(e)).not.toContain('a');
        const back = nostrEventToBoard({ ...e, id: 'x', pubkey: 'pk', sig: '' });
        expect(back.repos).toEqual([{ coord: '30617:pk:repo', relay: 'wss://r' }, { coord: '30617:pk:other' }]);
    });
    it('a foreign version without ts, k, e inherits k and e', () => {
        const own = { ...trackerEvent(), id: 'a', created_at: 1000 };
        own.tags = own.tags.map(t => (t[0] === 'ts' ? ['ts', '1000000'] : t));
        const foreign = { id: 'b', pubkey: 'm', kind: 30302, created_at: 2000, content: '', sig: '', tags: [['d', 'c1'], ['title', 'T2']] };
        const [w] = foldCardEvents([own, foreign]);
        expect(w.tags).toContainEqual(['k', '1621']);
        expect(w.tags).toContainEqual(['e', HEX, 'wss://r']);
    });
    it('trackerCardId joins board and issue id', () => {
        expect(trackerCardId('b1', 'e1')).toBe('b1-e1');
    });
});

describe('untrusted tag values', () => {
  const base = { id: 'e', pubkey: 'p'.repeat(64), sig: 's', content: '' };
  const evil = 'x);position:fixed;inset:0;background:url(https://evil/p.png';

  it('drops a colour that is not a plain token (it ends up in a style attribute)', () => {
    const card = nostrEventToCard({ ...base, kind: 30302, created_at: 1, tags: [['d', 'c'], ['color', evil]] } as any);
    expect(card.color).toBeUndefined();
    const board = nostrEventToBoard({ ...base, kind: 30301, created_at: 1, tags: [['d', 'b'], ['col', 'c1', 'A', '0', evil], ['col', 'c2', 'B', '1', 'blue-2']] } as any);
    expect(board.columns!.map(c => c.color)).toEqual([undefined, 'blue-2']);
  });

  it('a ts far ahead of created_at does not win the fold', () => {
    const v = (id: string, created_at: number, ts: number) =>
      ({ ...base, id, kind: 30302, created_at, tags: [['d', 'c'], ['ts', String(ts)]] }) as any;
    const skewed = v('skewed', 1000, 9_999_999_999_000); // clock far ahead
    const later = v('later', 2000, 2_000_000);
    expect(foldCardEvents([skewed, later]).map(e => e.id)).toEqual(['later']);
    expect(nostrEventToCard(skewed).updatedAtMs).toBe(1_001_000);
  });
});
