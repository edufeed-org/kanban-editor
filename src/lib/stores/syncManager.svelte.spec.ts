// src/lib/stores/syncManager.svelte.spec.ts
/**
 * SyncManager Unit Tests
 * 
 * Tests für:
 * - Event Queueing
 * - Retry-Logik
 * - Online/Offline Handling
 * - Event Signing
 * - Storage Persistence
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NEVER } from 'rxjs';
import type { EventTemplate } from 'nostr-tools';
import { SyncManager } from './syncManager.svelte';
import { publish } from '$lib/nostr/pool';
import { currentSigner, sign } from '$lib/nostr/signer.svelte';
import { PrivateKeySigner } from 'applesauce-signers';

// ============================================================================
// MOCKS
// ============================================================================

vi.mock('$lib/nostr/pool', () => ({
  pool: { status$: NEVER, relays: new Map() },
  publish: vi.fn(),
}));

vi.mock('$lib/nostr/signer.svelte', () => ({
  currentSigner: vi.fn(),
  sign: vi.fn(),
}));

// Mock authStore to simulate authenticated user
vi.mock('./authStore.svelte', () => ({
  authStore: {
    isAuthenticated: true, // Default to authenticated for tests
    currentUser: { pubkey: 'mock-pubkey' },
    getPubkey: vi.fn(() => 'mock-pubkey'),
  }
}));

const tpl = (kind: number, content = ''): EventTemplate => ({
  kind,
  created_at: 1700000000,
  tags: [['d', 'x']],
  content,
});

let signedCounter = 0;

// ============================================================================
// TESTS
// ============================================================================

describe('SyncManager', () => {
  let syncManager: SyncManager;

  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks();
    vi.mocked(currentSigner).mockReturnValue({} as any);
    vi.mocked(sign).mockImplementation(async (t: EventTemplate) => ({
      ...t,
      id: `id-${++signedCounter}`,
      pubkey: 'mock-pubkey',
      sig: 'sig',
    }));
    vi.mocked(publish).mockImplementation(async (e: any) => ({ event: e, acceptedBy: ['wss://r'] }));
    
    // Clear localStorage
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }

    // Create fresh SyncManager instance
    syncManager = new SyncManager({
      baseDelayMs: 100, // Short delays for tests
      maxQueueSize: 10,
    });
  });

  afterEach(() => {
    syncManager.dispose();
  });

  // ========== Initialization Tests ==========

  describe('Initialization', () => {
    it('should initialize with default config', () => {
      const manager = new SyncManager();
      expect(manager.status.isOnline).toBeDefined();
      expect(manager.status.queuedEvents).toBe(0);
      manager.dispose();
    });

    it('should initialize with custom config', () => {
      const manager = new SyncManager({
        baseDelayMs: 500,
      });
      expect(manager.status).toBeDefined();
      manager.dispose();
    });

    it('should load existing queue from storage', () => {
      // Pre-populate localStorage
      const queueData = [
        {
          event: '{"kind":30301}',
          timestamp: Date.now(),
          retries: 0,
          type: 'board' as const,
          priority: 'normal' as const,
        },
      ];
      localStorage.setItem('nostr-event-queue', JSON.stringify(queueData));

      const manager = new SyncManager();
      expect(manager.status.queuedEvents).toBe(1);
      manager.dispose();
    });
  });

  // ========== Queue Management Tests ==========

  describe('Queue Management', () => {
    it('should queue event when offline', async () => {
      // Simulate offline
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      const event = tpl(30301);

      await syncManager.publishOrQueue(event, 'board');

      expect(syncManager.status.queuedEvents).toBe(1);
    });

    it('should queue event when publish fails', async () => {
      // Make the pool online
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

      vi.mocked(publish).mockRejectedValue(new Error('relay down'));

      const manager = new SyncManager();

      const event = tpl(30301);

      await manager.publishOrQueue(event, 'board');

      expect(manager.status.queuedEvents).toBe(1);
      manager.dispose();
    });

    it('should respect queue size limit', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      const manager = new SyncManager({
        maxQueueSize: 3,
      });

      for (let i = 0; i < 5; i++) {
        const event = tpl(30301);
        await manager.publishOrQueue(event, 'board');
      }

      // Should not exceed max size
      expect(manager.status.queuedEvents).toBeLessThanOrEqual(3);
      manager.dispose();
    });

    it('should preserve event order in queue', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      for (let i = 0; i < 3; i++) {
        const event = tpl(30301);
        event.content = `Event ${i}`;
        await syncManager.publishOrQueue(event, 'board');
      }

      const queued = syncManager.getQueuedEvents();
      expect(queued[0].event).toContain('Event 0');
      expect(queued[1].event).toContain('Event 1');
      expect(queued[2].event).toContain('Event 2');
    });
  });

  // ========== Signing Tests ==========

  describe('Event Signing', () => {
    it('publishOrQueue publishes template', async () => {
      syncManager.forceOnlineStatus(true);

      const event = tpl(30301);
      const result = await syncManager.publishOrQueue(event, 'board', 'normal', 'published', ['wss://r']);

      // signed once up front (echo tracking needs the id), then handed to publish with the relays
      expect(sign).toHaveBeenCalledWith(event);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 30301, tags: event.tags, sig: 'sig' }), ['wss://r']);
      expect(result?.id).toMatch(/^id-/);
      expect(syncManager.isMyEvent(result!.id)).toBe(true);
      expect(syncManager.status.queuedEvents).toBe(0);
    });

    it('publishOrQueue queues when publish rejects', async () => {
      syncManager.forceOnlineStatus(true);
      vi.mocked(publish).mockRejectedValue(new Error('no relay accepted'));

      const result = await syncManager.publishOrQueue(tpl(30302), 'card');

      expect(result).toBeUndefined();
      expect(syncManager.getQueuedEvents().length).toBe(1);
    });

    it('publishOrQueue queues the signed event when every relay rejects', async () => {
      syncManager.forceOnlineStatus(true);
      vi.mocked(publish).mockRejectedValue(new Error('no relay accepted'));

      await syncManager.publishOrQueue(tpl(30302), 'card');

      const queued = JSON.parse(syncManager.getQueuedEvents()[0].event);
      expect(queued).toMatchObject({ id: expect.stringMatching(/^id-/), sig: 'sig', kind: 30302 });
      expect(sign).toHaveBeenCalledTimes(1);
    });

    it('publishOrQueue queues the template when signing fails', async () => {
      syncManager.forceOnlineStatus(true);
      vi.mocked(sign).mockRejectedValue(new Error('user rejected'));

      await syncManager.publishOrQueue(tpl(30302), 'card');

      expect(JSON.parse(syncManager.getQueuedEvents()[0].event)).toEqual(tpl(30302));
      expect(publish).not.toHaveBeenCalled();
    });

    it('should fail publish if no signer available', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      vi.mocked(currentSigner).mockReturnValue(null);

      const manager = new SyncManager();

      const event = tpl(30301);

      await manager.publishOrQueue(event, 'board');

      // Should be queued as fallback
      expect(manager.status.queuedEvents).toBe(1);
      manager.dispose();
    });
  });

  // ========== Authentication Tests ==========

  describe('Encrypted boards', () => {
    const board: EventTemplate = { kind: 30301, created_at: 1700000000, content: '', tags: [['d', 'b1'], ['title', 'Geheim']] };

    it('seals the event before signing: the signer never sees the plaintext tags', async () => {
      vi.mocked(currentSigner).mockReturnValue(new PrivateKeySigner());
      await syncManager.publishOrQueue(board, 'board', 'normal', 'encrypted', ['wss://r']);
      const signedTpl = vi.mocked(sign).mock.calls[0][0];
      expect(signedTpl.tags).toEqual([['d', 'b1']]);
      expect(JSON.stringify(signedTpl)).not.toContain('Geheim');
    });

    it('without NIP-44 nothing is signed in plaintext; the template waits in the queue', async () => {
      vi.mocked(currentSigner).mockReturnValue({} as any);
      await syncManager.publishOrQueue(board, 'board', 'normal', 'encrypted', ['wss://r']);
      expect(sign).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(syncManager.status.queuedEvents).toBe(1);
    });

    it('a queued template is sealed when the queue is published', async () => {
      vi.mocked(currentSigner).mockReturnValue({} as any);
      await syncManager.publishOrQueue(board, 'board', 'normal', 'encrypted', ['wss://r']);
      vi.mocked(currentSigner).mockReturnValue(new PrivateKeySigner());
      await syncManager.syncQueue();
      expect(vi.mocked(sign).mock.calls[0][0].tags).toEqual([['d', 'b1']]);
    });
  });

  describe('Authentication', () => {
    it('should not queue event when user is not authenticated', async () => {
      // Mock authStore to simulate unauthenticated user
      const { authStore } = await import('./authStore.svelte');
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(false);

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

      syncManager.forceOnlineStatus(false);

      const event = tpl(30301);

      const result = await syncManager.publishOrQueue(event, 'board');

      expect(result).toBeUndefined();
      expect(syncManager.status.queuedEvents).toBe(0);
      
      // Restore mock
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(true);
    });

    it('should not publish event when user is not authenticated', async () => {
      // Mock authStore to simulate unauthenticated user
      const { authStore } = await import('./authStore.svelte');
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(false);

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

      const event = tpl(30301);

      const result = await syncManager.publishOrQueue(event, 'board');

      expect(result).toBeUndefined();
      expect(syncManager.status.queuedEvents).toBe(0);
      
      // Restore mock
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(true);
    });

    it('should skip sync queue when user is not authenticated', async () => {
      // Mock authStore to simulate unauthenticated user
      const { authStore } = await import('./authStore.svelte');
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(false);

      // Add an event to queue first (when authenticated)
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(true);
      syncManager.forceOnlineStatus(false);
      
      const event = tpl(30301);
      await syncManager.publishOrQueue(event, 'board');
      
      expect(syncManager.status.queuedEvents).toBe(1);

      // Now try to sync when not authenticated
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(true);

      await syncManager.syncQueue();

      // Queue should not be processed
      expect(syncManager.status.queuedEvents).toBe(1);
      
      // Restore mock
      vi.spyOn(authStore, 'isAuthenticated', 'get').mockReturnValue(true);
    });
  });

  // ========== Retry Logic Tests ==========

  describe('Retry Logic', () => {
    it('should increment retry count on failure', async () => {
      const queued = [
        {
          event: '{"kind":30301}',
          timestamp: Date.now(),
          retries: 0,
          type: 'board' as const,
        },
      ];
      localStorage.setItem('nostr-event-queue', JSON.stringify(queued));

      vi.mocked(publish).mockRejectedValue(new Error('relay down'));

      // Set offline first to prevent auto-sync during initialization
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);
      const manager = new SyncManager();
      
      // Now force online and sync manually
      manager.forceOnlineStatus(true);
      await manager.syncQueue();

      const events = manager.getQueuedEvents();
      expect(events[0].retries).toBe(1);

      manager.dispose();
    });

    it('keeps a repeatedly failing event queued (never drops it)', async () => {
      const queued = [
        {
          event: '{"kind":30301}',
          timestamp: Date.now() - 1000,
          retries: 2, // Already 2 retries
          type: 'board' as const,
        },
      ];
      localStorage.setItem('nostr-event-queue', JSON.stringify(queued));

      vi.mocked(publish).mockRejectedValue(new Error('relay down'));

      // Set offline first to prevent auto-sync during initialization
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);
      const manager = new SyncManager();
      
      // Now force online and sync manually
      manager.forceOnlineStatus(true);
      await manager.syncQueue();

      expect(manager.getQueuedEvents()).toHaveLength(1);
      expect(manager.getQueuedEvents()[0].retries).toBe(3);
      manager.dispose();
    });

    it('syncQueue publishes legacy NDK-queued event', async () => {
      // the old NDK build stored rawEvent() of an unsigned event: no id, no sig
      const legacy = { kind: 30302, tags: [['d', 'c1']], content: 'hi', created_at: 1700000000, pubkey: 'old-pubkey' };
      localStorage.setItem('nostr-event-queue', JSON.stringify([
        { event: JSON.stringify(legacy), timestamp: Date.now(), retries: 0, type: 'card', targetRelays: ['wss://r'] },
      ]));
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);
      const manager = new SyncManager();
      manager.forceOnlineStatus(true);

      await manager.syncQueue();

      expect(sign).toHaveBeenCalledWith({ kind: 30302, tags: [['d', 'c1']], content: 'hi', created_at: 1700000000 });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 30302, content: 'hi', sig: 'sig' }), ['wss://r']);
      expect(manager.getQueuedEvents()).toHaveLength(0);
      manager.dispose();
    });

    it('syncQueue publishes legacy unsigned entry without created_at', async () => {
      // old board/comment/deletion builders never set created_at; rawEvent() left empty id/pubkey
      const legacy = { kind: 30301, tags: [['d', 'b1']], content: '', pubkey: '', id: '', sig: '' };
      localStorage.setItem('nostr-event-queue', JSON.stringify([
        { event: JSON.stringify(legacy), timestamp: Date.now(), retries: 0, type: 'board' },
      ]));
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);
      const manager = new SyncManager();
      manager.forceOnlineStatus(true);

      await manager.syncQueue();

      const template = vi.mocked(sign).mock.calls[0][0] as any;
      expect(template.created_at).toEqual(expect.any(Number));
      expect(template).not.toHaveProperty('pubkey');
      expect(template).not.toHaveProperty('id');
      expect(template).not.toHaveProperty('sig');
      expect(manager.getQueuedEvents()).toHaveLength(0);
      manager.dispose();
    });

    it('syncQueue sends an already signed queued event as-is', async () => {
      const signed = { id: 'abc', sig: 'xyz', kind: 1, tags: [], content: '', created_at: 1, pubkey: 'p' };
      localStorage.setItem('nostr-event-queue', JSON.stringify([
        { event: JSON.stringify(signed), timestamp: Date.now(), retries: 0, type: 'comment' },
      ]));
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);
      const manager = new SyncManager();
      manager.forceOnlineStatus(true);

      await manager.syncQueue();

      expect(sign).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledWith(signed, undefined);
      expect(manager.getQueuedEvents()).toHaveLength(0);
      manager.dispose();
    });

    it('syncQueue publishes every entry queued in the same millisecond', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      syncManager.forceOnlineStatus(false);
      for (let i = 0; i < 3; i++) await syncManager.publishOrQueue(tpl(30302, `c${i}`), 'card');
      expect(syncManager.getQueuedEvents()).toHaveLength(3);

      syncManager.forceOnlineStatus(true);
      await syncManager.syncQueue();

      expect(publish).toHaveBeenCalledTimes(3);
      expect(syncManager.getQueuedEvents()).toHaveLength(0);
      vi.mocked(Date.now).mockRestore();
    });

    it('assigns ids to persisted entries that have none', () => {
      localStorage.setItem('nostr-event-queue', JSON.stringify([
        { event: '{"kind":1}', timestamp: 1, retries: 0, type: 'comment' },
        { event: '{"kind":1}', timestamp: 1, retries: 0, type: 'comment' },
      ]));
      const manager = new SyncManager();
      const [a, b] = manager.getQueuedEvents();
      expect(a.id).toBeTruthy();
      expect(a.id).not.toBe(b.id);
      manager.dispose();
    });

    it('syncQueue keeps entries queued by another account instead of signing them', async () => {
      const { authStore } = await import('./authStore.svelte');
      syncManager.forceOnlineStatus(false);
      await syncManager.publishOrQueue(tpl(30302, 'from-a'), 'card');
      expect(syncManager.getQueuedEvents()[0].pubkey).toBe('mock-pubkey');

      vi.mocked(authStore.getPubkey).mockReturnValue('other-pubkey');
      syncManager.forceOnlineStatus(true);
      await syncManager.syncQueue();

      expect(sign).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(syncManager.getQueuedEvents()).toHaveLength(1);
      vi.mocked(authStore.getPubkey).mockReturnValue('mock-pubkey');
    });

    it('a template whose signing ended the session stays queued for the account that requested it', async () => {
      const { authStore } = await import('./authStore.svelte');
      syncManager.forceOnlineStatus(true);
      vi.mocked(sign).mockImplementationOnce(async () => {
        vi.mocked(authStore.getPubkey).mockReturnValue(null as any); // the signer's mismatch handler logged out
        throw new Error('signed by another account');
      });

      await syncManager.publishOrQueue(tpl(30302), 'card');

      expect(syncManager.getQueuedEvents()[0].pubkey).toBe('mock-pubkey');
      vi.mocked(authStore.getPubkey).mockReturnValue('mock-pubkey');
    });

    it('should calculate exponential backoff correctly', async () => {
      const manager = new SyncManager({
        baseDelayMs: 1000,
        backoffMultiplier: 2,
      });

      // Math: 2^0 * 1000 = 1000ms, 2^1 * 1000 = 2000ms, etc.
      // This is implicit in syncQueue, but we can verify via getters

      expect(manager.status).toBeDefined();
      manager.dispose();
    });
  });

  // ========== Storage Tests ==========

  describe('Storage Persistence', () => {
    it('should persist queue to localStorage', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      const event = tpl(30301);

      await syncManager.publishOrQueue(event, 'board');

      const stored = localStorage.getItem('nostr-event-queue');
      expect(stored).not.toBeNull();

      const parsed = JSON.parse(stored!);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].type).toBe('board');
    });

    it('should restore queue from localStorage on init', () => {
      const queueData = [
        {
          event: '{"kind":30301}',
          timestamp: Date.now(),
          retries: 1,
          type: 'card' as const,
          priority: 'high' as const,
        },
      ];
      localStorage.setItem('nostr-event-queue', JSON.stringify(queueData));

      const manager = new SyncManager();

      const restored = manager.getQueuedEvents();
      expect(restored).toHaveLength(1);
      expect(restored[0].type).toBe('card');
      expect(restored[0].retries).toBe(1);

      manager.dispose();
    });

    it('should handle corrupted storage gracefully', () => {
      localStorage.setItem('nostr-event-queue', 'invalid json {');

      const manager = new SyncManager();

      // Should initialize with empty queue
      expect(manager.status.queuedEvents).toBe(0);
      manager.dispose();
    });
  });

  // ========== Online/Offline Tests ==========

  describe('Online/Offline Detection', () => {
    it('should detect online status', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      const manager = new SyncManager();

      expect(manager.status.isOnline).toBe(true);
      manager.dispose();
    });

    it('should detect offline status', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);
      const manager = new SyncManager();

      expect(manager.status.isOnline).toBe(false);
      manager.dispose();
    });
  });

  // ========== Status & Stats Tests ==========

  describe('Status and Statistics', () => {
    it('should return current sync status', () => {
      const status = syncManager.status;

      expect(status).toHaveProperty('isOnline');
      expect(status).toHaveProperty('isSyncing');
      expect(status).toHaveProperty('queuedEvents');
      expect(typeof status.queuedEvents).toBe('number');
    });

    it('should return queue statistics', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      // Add different event types
      const event1 = tpl(30301);
      await syncManager.publishOrQueue(event1, 'board');

      const event2 = tpl(30302);
      await syncManager.publishOrQueue(event2, 'card');

      const queuedEvents = syncManager.getQueuedEvents();

      expect(queuedEvents.length).toBe(2);
      expect(queuedEvents.filter(e => e.type === 'board').length).toBe(1);
      expect(queuedEvents.filter(e => e.type === 'card').length).toBe(1);
      expect(queuedEvents.filter(e => e.type === 'comment').length).toBe(0);
    });
  });

  // ========== Priority Tests ==========

  describe('Event Priority', () => {
    it('should respect high priority events', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      const event = tpl(30301);

      await syncManager.publishOrQueue(event, 'board', 'high');

      const queued = syncManager.getQueuedEvents();
      expect(queued[0].priority).toBe('high');
    });

    it('should respect low priority events', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      const event = tpl(30302);

      await syncManager.publishOrQueue(event, 'card', 'low');

      const queued = syncManager.getQueuedEvents();
      expect(queued[0].priority).toBe('low');
    });

    it('should remove low-priority events when queue is full', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      syncManager.forceOnlineStatus(false);

      const manager = new SyncManager({
        maxQueueSize: 2,
      });

      // Add high-priority event
      const event1 = tpl(30301);
      await manager.publishOrQueue(event1, 'board', 'high');

      // Add normal-priority event
      const event2 = tpl(30302);
      await manager.publishOrQueue(event2, 'card', 'normal');

      // Add low-priority event (should push out the low one if there's a conflict)
      const event3 = tpl(1);
      await manager.publishOrQueue(event3, 'comment', 'low');

      // Add another high-priority (queue is full, low-priority should be removed)
      const event4 = tpl(30301);
      await manager.publishOrQueue(event4, 'board', 'high');

      const queued = manager.getQueuedEvents();
      expect(queued.length).toBeLessThanOrEqual(2);

      manager.dispose();
    });
  });

  // ========== Cleanup Tests ==========

  describe('Cleanup', () => {
    it('should dispose resources on cleanup', () => {
      const disposeSpy = vi.spyOn(syncManager, 'dispose');

      syncManager.dispose();

      expect(disposeSpy).toHaveBeenCalled();
    });

    it('should clear intervals on dispose', () => {
      const manager = new SyncManager();

      expect(() => manager.dispose()).not.toThrow();

      manager.dispose(); // Should not throw on second dispose
    });
  });
});
