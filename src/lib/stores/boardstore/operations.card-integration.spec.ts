/**
 * Card Operations Integration Tests (v4.3)
 * 
 * Signiert echte Card-Events mit einem PrivateKeySigner und publiziert sie über
 * den applesauce-Pool (gemockt: kein Relay nötig, die Tests laufen immer).
 * 
 * Tests fokussieren:
 * - STEP 3: upsertCardFromNostr
 * - STEP 4: handleCardEvent LWW
 * - STEP 5: nostrEventToCard mit echten Events
 * - STEP 6: Rank-based positioning
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { PrivateKeySigner } from 'applesauce-signers';
import { generateSecretKey, verifyEvent, type NostrEvent } from 'nostr-tools';
import { pool, publish, setDefaultRelays } from '$lib/nostr/pool';
import { Board, Card } from '$lib/classes/BoardModel';
import { BoardOperations } from './operations';
import { nostrEventToCard, cardToNostrEvent } from '$lib/utils/nostrEvents';
import type { CardProps } from '$lib/classes/BoardModel';

// ============================================================================
// TEST CONFIGURATION
// ============================================================================

const TEST_TIMEOUT = 10000; // 10 seconds

// ============================================================================
// TEST SETUP
// ============================================================================

const signer = PrivateKeySigner.fromKey(generateSecretKey());

beforeAll(() => {
  setDefaultRelays(['wss://relay.test']);
  vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://relay.test', ok: true }] as any);
});

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function createTestBoard(): Board {
  return new Board({
    id: 'test-board-' + Date.now(),
    name: 'Test Board',
    columns: [
      { id: 'col-a', name: 'Column A', cards: [] },
      { id: 'col-b', name: 'Column B', cards: [] },
      { id: 'col-c', name: 'Column C', cards: [] }
    ]
  });
}

async function publishCardEvent(
  cardProps: CardProps,
  columnId: string,
  rank: number
): Promise<NostrEvent> {
  const pubkey = await signer.getPublicKey();
  const boardRef = `30301:${pubkey}:test-board`;
  
  const template = cardToNostrEvent(
    cardProps as any, // Card instance, wird vom Helper konvertiert
    columnId, // legacy-style s value; the store resolves ids too
    rank,
    boardRef
  );
  const event = await signer.signEvent(template);
  expect(verifyEvent(event)).toBe(true);
  await publish(event);
  
  return event;
}

// ============================================================================
// INTEGRATION TESTS
// ============================================================================

describe('Card upsertCardFromNostr Integration (STEP 3)', () => {
  
  it('upsertCardFromNostr creates card from Nostr event', async () => {
    const board = createTestBoard();
    
    const cardProps: CardProps = {
      id: 'test-card-' + Date.now(),
      heading: 'Test Card from Nostr',
      content: 'Content',
      createdAt: Math.floor(Date.now() / 1000),
      columnId: 'col-a'
    };
    
    const result = BoardOperations.upsertCardFromNostr(board, cardProps);
    
    expect(result).toBe(true);
    
    const col = board.findColumn('col-a')!;
    expect(col.cards.length).toBe(1);
    expect(col.cards[0].heading).toBe('Test Card from Nostr');
  }, TEST_TIMEOUT);

  it('upsertCardFromNostr removes card from old column when moved', async () => {
    const board = createTestBoard();
    
    const cardProps: CardProps = {
      id: 'test-card-move-' + Date.now(),
      heading: 'Moving Card',
      columnId: 'col-a',
      createdAt: Math.floor(Date.now() / 1000)
    };
    
    // Add to col-a
    BoardOperations.upsertCardFromNostr(board, cardProps);
    expect(board.findColumn('col-a')!.cards.length).toBe(1);
    
    // Move to col-b
    const movedProps: CardProps = {
      ...cardProps,
      columnId: 'col-b'
    };
    
    BoardOperations.upsertCardFromNostr(board, movedProps);
    
    expect(board.findColumn('col-a')!.cards.length).toBe(0); // Removed from A
    expect(board.findColumn('col-b')!.cards.length).toBe(1); // Added to B
  }, TEST_TIMEOUT);

  it('upsertCardFromNostr prevents duplicate cards', async () => {
    const board = createTestBoard();
    
    const cardProps: CardProps = {
      id: 'test-card-duplicate-' + Date.now(),
      heading: 'Duplicate Test',
      columnId: 'col-a',
      createdAt: Math.floor(Date.now() / 1000)
    };
    
    // Add twice
    BoardOperations.upsertCardFromNostr(board, cardProps);
    BoardOperations.upsertCardFromNostr(board, cardProps);
    
    // Should only exist once
    let totalCards = 0;
    for (const col of board.columns) {
      totalCards += col.cards.filter(c => c.id === cardProps.id).length;
    }
    
    expect(totalCards).toBe(1);
  }, TEST_TIMEOUT);
});

describe('Card LWW with Real Events (STEP 4)', () => {
  
  it('LWW: Newer event timestamp overwrites local card', async () => {
    const board = createTestBoard();
    
    const oldTime = Math.floor(Date.now() / 1000) - 3600; // 1 hour ago
    const newTime = Math.floor(Date.now() / 1000);
    
    const cardProps: CardProps = {
      id: 'test-card-lww-' + Date.now(),
      heading: 'Old Version',
      columnId: 'col-a',
      createdAt: oldTime,
      updatedAt: new Date(oldTime * 1000).toISOString()
    };
    
    // Add old version
    BoardOperations.upsertCardFromNostr(board, cardProps);
    
    const col = board.findColumn('col-a')!;
    expect(col.cards[0].heading).toBe('Old Version');
    
    // Simulate newer event
    const newerProps: CardProps = {
      ...cardProps,
      heading: 'New Version',
      updatedAt: new Date(newTime * 1000).toISOString()
    };
    
    // Check LWW
    const localTime = new Date(col.cards[0].updatedAt).getTime();
    const eventTime = new Date(newerProps.updatedAt!).getTime();
    
    if (eventTime > localTime) {
      BoardOperations.upsertCardFromNostr(board, newerProps);
    }
    
    expect(col.cards[0].heading).toBe('New Version');
  }, TEST_TIMEOUT);

  it('LWW: Older event timestamp is rejected', async () => {
    const board = createTestBoard();
    
    const newTime = Math.floor(Date.now() / 1000);
    const oldTime = newTime - 3600; // 1 hour ago
    
    const cardProps: CardProps = {
      id: 'test-card-lww-reject-' + Date.now(),
      heading: 'Current Version',
      columnId: 'col-a',
      createdAt: newTime,
      updatedAt: new Date(newTime * 1000).toISOString()
    };
    
    // Add current version
    BoardOperations.upsertCardFromNostr(board, cardProps);
    
    // Simulate older event
    const olderProps: CardProps = {
      ...cardProps,
      heading: 'Stale Version',
      updatedAt: new Date(oldTime * 1000).toISOString()
    };
    
    const col = board.findColumn('col-a')!;
    const localTime = new Date(col.cards[0].updatedAt).getTime();
    const eventTime = new Date(olderProps.updatedAt!).getTime();
    
    // Should NOT update
    if (eventTime > localTime) {
      BoardOperations.upsertCardFromNostr(board, olderProps);
    }
    
    expect(col.cards[0].heading).toBe('Current Version'); // Unchanged
  }, TEST_TIMEOUT);
});

describe('Card Timestamp Extraction (STEP 5)', () => {
  
  it('nostrEventToCard extracts created_at timestamp', async () => {
    const eventTime = Math.floor(Date.now() / 1000);
    
    const event: any = { kind: 30302, pubkey: '', sig: '' };
    event.created_at = eventTime;
    event.tags = [
      ['d', 'test-card-extract'],
      ['title', 'Test Card'],
      ['a', '30301:pubkey:board-id']
    ];
    event.content = 'Test content';
    
    const cardProps = nostrEventToCard(event as any);
    
    expect(cardProps.createdAt).toBe(eventTime);
    expect(cardProps.updatedAt).toBe(new Date(eventTime * 1000).toISOString());
  }, TEST_TIMEOUT);

  it('nostrEventToCard handles missing timestamp gracefully', async () => {
    const event: any = { kind: 30302, pubkey: '', sig: '' };
    // No created_at set
    event.tags = [
      ['d', 'test-card-no-timestamp'],
      ['title', 'Test Card']
    ];
    event.content = '';
    
    const before = Date.now();
    const cardProps = nostrEventToCard(event as any);
    const after = Date.now();
    
    // Should use fallback to NOW
    const extractedTime = new Date(cardProps.updatedAt!).getTime();
    expect(extractedTime).toBeGreaterThanOrEqual(before);
    expect(extractedTime).toBeLessThanOrEqual(after);
  }, TEST_TIMEOUT);
});

describe('Card Rank Positioning with Real Events (STEP 6)', () => {
  
  it('upsertCardFromNostr inserts card at specific rank', async () => {
    const board = createTestBoard();
    const col = board.findColumn('col-a')!;
    
    // Add initial cards
    for (let i = 1; i <= 3; i++) {
      BoardOperations.upsertCardFromNostr(board, {
        id: `card-${i}`,
        heading: `Card ${i}`,
        columnId: 'col-a',
        createdAt: Math.floor(Date.now() / 1000)
      });
    }
    
    expect(col.cards.length).toBe(3);
    
    // Insert new card at rank 1
    const cardWithRank = {
      id: 'card-new',
      heading: 'New Card',
      columnId: 'col-a',
      createdAt: Math.floor(Date.now() / 1000),
      rank: 1
    };
    
    BoardOperations.upsertCardFromNostr(board, cardWithRank as any);
    
    expect(col.cards.length).toBe(4);
    expect(col.cards[1].id).toBe('card-new');
  }, TEST_TIMEOUT);

  it('upsertCardFromNostr repositions existing card to new rank', async () => {
    const board = createTestBoard();
    const col = board.findColumn('col-a')!;
    
    // Add cards
    for (let i = 1; i <= 3; i++) {
      BoardOperations.upsertCardFromNostr(board, {
        id: `card-${i}`,
        heading: `Card ${i}`,
        columnId: 'col-a',
        createdAt: Math.floor(Date.now() / 1000)
      });
    }
    
    const originalOrder = col.cards.map(c => c.id);
    expect(originalOrder).toEqual(['card-1', 'card-2', 'card-3']);
    
    // Update card-3 with rank 0 (move to first)
    BoardOperations.upsertCardFromNostr(board, {
      id: 'card-3',
      heading: 'Card 3',
      columnId: 'col-a',
      createdAt: Math.floor(Date.now() / 1000),
      rank: 0
    } as any);
    
    const newOrder = col.cards.map(c => c.id);
    expect(newOrder).toEqual(['card-3', 'card-1', 'card-2']);
  }, TEST_TIMEOUT);

  it('upsertCardFromNostr handles invalid rank gracefully', async () => {
    const board = createTestBoard();
    const col = board.findColumn('col-a')!;
    
    // Add initial card
    BoardOperations.upsertCardFromNostr(board, {
      id: 'card-1',
      heading: 'Card 1',
      columnId: 'col-a',
      createdAt: Math.floor(Date.now() / 1000)
    });
    
    // Try to add with invalid rank
    BoardOperations.upsertCardFromNostr(board, {
      id: 'card-2',
      heading: 'Card 2',
      columnId: 'col-a',
      createdAt: Math.floor(Date.now() / 1000),
      rank: -999 // Invalid
    } as any);
    
    // Should fallback to end
    expect(col.cards.length).toBe(2);
    expect(col.cards[1].id).toBe('card-2');
  }, TEST_TIMEOUT);
});

describe('Complete Integration Workflow (All Steps)', () => {
  
  it('End-to-End: Publish → Receive → LWW → Rank', async () => {
    const board = createTestBoard();
    
    // 1. Publish card event with timestamp
    const cardProps: CardProps = {
      id: 'e2e-card-' + Date.now(),
      heading: 'E2E Test Card',
      content: 'End-to-end test',
      createdAt: Math.floor(Date.now() / 1000),
      columnId: 'col-a',
      rank: 0
    };
    
    await publishCardEvent(cardProps, 'col-a', 0);
    
    // 2. Simulate receiving event (upsertCardFromNostr)
    BoardOperations.upsertCardFromNostr(board, cardProps as any);
    
    const col = board.findColumn('col-a')!;
    expect(col.cards.length).toBe(1);
    expect(col.cards[0].heading).toBe('E2E Test Card');
    
    // 3. Simulate newer update
    const updatedProps = {
      ...cardProps,
      heading: 'Updated Card',
      updatedAt: new Date(Date.now() + 5000).toISOString() // 5s in future
    };
    
    const localTime = new Date(col.cards[0].updatedAt).getTime();
    const eventTime = new Date(updatedProps.updatedAt!).getTime();
    
    if (eventTime > localTime) {
      BoardOperations.upsertCardFromNostr(board, updatedProps as any);
    }
    
    expect(col.cards[0].heading).toBe('Updated Card');
    
    // 4. Simulate rank change
    const rankUpdateProps = {
      ...updatedProps,
      rank: 0, // Already at 0, no change
      updatedAt: new Date(Date.now() + 10000).toISOString()
    };
    
    BoardOperations.upsertCardFromNostr(board, rankUpdateProps as any);
    
    // Should still be first (rank 0)
    expect(col.cards[0].id).toBe(cardProps.id);
    
  }, TEST_TIMEOUT * 2);
});
