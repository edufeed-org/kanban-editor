// src/lib/stores/syncManager.svelte.ts
/**
 * SyncManager - Offline-First Event Queue mit Nostr Signing
 *
 * Responsibilities:
 * - Event queueing (offline fallback)
 * - Event signing with Nostr signer
 * - Retry/backoff for transient relay-connect failures
 * - Prevent duplicate concurrent publishes of identical events
 * - Persist queue to localStorage
 */


import type { EventTemplate, NostrEvent } from 'nostr-tools';
import { pool, publish } from '$lib/nostr/pool';
import { currentSigner, sign } from '$lib/nostr/signer.svelte';
import type { Subscription } from 'rxjs';
import type { PublishState } from '$lib/stores/settingsStore.svelte';
import { settingsStore } from '$lib/stores/settingsStore.svelte';
import { authStore } from '$lib/stores/authStore.svelte';

// ============================================================================
// TYPES
// ============================================================================

export interface QueuedEvent {
  id?: string;
  event: string;
  timestamp: number;
  retries: number;
  type: 'board' | 'card' | 'comment';
  priority?: 'high' | 'normal' | 'low';
  publishState?: PublishState;
  targetRelays?: string[];
}

export interface SyncStatus {
  isOnline: boolean;
  isSyncing: boolean;
  queuedEvents: number;
  lastSyncTime?: number;
  nextRetryTime?: number;
  connectedRelays: number;
  totalRelays: number;
  hasRelaySigner: boolean;
}

export interface SyncConfig {
  maxRetries?: number;
  backoffMultiplier?: number;
  baseDelayMs?: number;
  maxQueueSize?: number;
  syncIntervalMs?: number;
}

export class SyncManager {
  private isOnline = $state(typeof window !== 'undefined' ? navigator.onLine : true);
  private isSyncing = $state(false);
  private eventQueue = $state<QueuedEvent[]>([]);
  private lastSyncTime = $state<number | undefined>(undefined);
  private nextRetryTime = $state<number | undefined>(undefined);
  private inflightPublishes: Map<string, Promise<NostrEvent>> = new Map();
  private config: Required<SyncConfig>;
  private syncIntervalId: NodeJS.Timeout | undefined;
  private retryTimeoutId: NodeJS.Timeout | undefined;
  private statusSub: Subscription | undefined;
  
  // ✅ REACTIVE TRACKING: Public $state for Topbar to track changes
  // Changed from private to public so $derived in Topbar can depend on these
  public lastConnectedCount = $state(-1);  // -1 = not yet initialized, will trigger first log
  public lastTotalCount = $state(-1);
  
  // 🔥 NEW: Add a simple counter that increments on EVERY status change
  // This ensures Svelte sees the change even if the actual values are the same
  public statusChangeCounter = $state(0);
  
  // ⚡ CRITICAL: Tracke eigene publizierte Events (Echo-Prevention)
  // Key: Event-ID, Value: Timestamp wann getrackt
  private myPublishedEvents = $state(new Set<string>());
  
  // ✅ FIX: Make status a $derived instead of a getter for Svelte 5 reactivity
  public status = $derived.by((): SyncStatus => {
    // ✅ CRITICAL: Read triggers to create reactive dependency!
    // The interval updates lastConnectedCount/lastTotalCount directly
    // Reading them here creates the dependency chain
    const connectedRelays = this.lastConnectedCount;
    const totalRelays = this.lastTotalCount;
    const changeCounter = this.statusChangeCounter; // ← Force re-computation
    
    return {
      isOnline: this.isOnline,
      isSyncing: this.isSyncing,
      queuedEvents: this.eventQueue.length,
      lastSyncTime: this.lastSyncTime,
      nextRetryTime: this.nextRetryTime,
      connectedRelays, // ← From $state trigger!
      totalRelays,     // ← From $state trigger!
      hasRelaySigner: !!currentSigner(),
    };
  });


  constructor(config: SyncConfig = {}) {
    this.config = {
      maxRetries: config.maxRetries ?? 3,
      backoffMultiplier: config.backoffMultiplier ?? 2,
      baseDelayMs: config.baseDelayMs ?? 1000,
      maxQueueSize: config.maxQueueSize ?? 1000,
      syncIntervalMs: config.syncIntervalMs ?? 30000,
    };
    this.loadQueueFromStorage();
    this.setupListeners();
    if (this.isOnline && this.eventQueue.length > 0) {
      this.syncQueue();
    }
    this.startPeriodicSync();
    this.startRelayStatusMonitoring();
  }

  public async publishOrQueue(event: EventTemplate | NostrEvent, type: 'board' | 'card' | 'comment', priority: 'high' | 'normal' | 'low' = 'normal', publishState?: PublishState, targetRelays?: string[]): Promise<NostrEvent | undefined> {
    try {
      if (!authStore.isAuthenticated) {
        console.log(`[SyncManager] User not authenticated - skipping Nostr publishing/queueing for ${type} event`);
        return undefined;
      }

      if (targetRelays !== undefined && targetRelays.length === 0) {
        console.log(`[SyncManager] Local-only mode - skipping Nostr publishing for ${type} event`);
        return undefined;
      }
      if (this.isOnline && currentSigner()) {
        try {
          console.log(`[SyncManager] Online - attempting to publish ${type} event immediately`);
          if (targetRelays && targetRelays.length > 0) {
            console.log(`[SyncManager] Using ${targetRelays.length} target relay(s) for PublishState: ${publishState}`);
          }
          const signed = await this.signAndPublish(event, targetRelays);
          this.lastSyncTime = Date.now();
          return signed; // signed event with ID
        } catch (error) {
          console.warn('[SyncManager] Publish failed, will queue:', error);
          await this.queueEvent(event, type, priority, publishState, targetRelays);
          return undefined;
        }
      } else {
        const reason = !this.isOnline ? 'offline' : 'no signer';
        console.log(`[SyncManager] ${reason.toUpperCase()} - queueing ${type} event`);
        await this.queueEvent(event, type, priority, publishState, targetRelays);
        return undefined;
      }
    } catch (error) {
      console.error('[SyncManager] Unexpected error in publishOrQueue:', error);
      await this.queueEvent(event, type, priority, publishState, targetRelays);
      return undefined;
    }
  }

  /**
   * Signs once (so echo tracking has the id before relays can echo it back and retries
   * don't re-sign), then publishes with retry. Queued legacy events may be signed or unsigned.
   */
  private async signAndPublish(event: EventTemplate | NostrEvent, targetRelays?: string[]): Promise<NostrEvent> {
    const inflightKey = JSON.stringify(event);
    const inflight = this.inflightPublishes.get(inflightKey);
    if (inflight) return inflight;
    const publishPromise = (async (): Promise<NostrEvent> => {
      const signed: NostrEvent = 'sig' in event && event.sig ? (event as NostrEvent) : await sign(event);

      // Validation: deletion events can only delete the signer's own events
      if (signed.kind === 5) {
        const targetAuthor = signed.tags.find(tag => tag[0] === 'a')?.[1]?.split(':')[1];
        if (targetAuthor && signed.pubkey !== targetAuthor) {
          console.warn(`[SyncManager] DELETION AUTH MISMATCH: event pubkey ${signed.pubkey} != target author ${targetAuthor} - relay will likely reject`);
        }
      }

      // Echo prevention: track id before the relay can send it back
      this.myPublishedEvents.add(signed.id);

      const urls = targetRelays && targetRelays.length > 0 ? [...targetRelays] : undefined;
      const maxAttempts = 3;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          await publish(signed, urls);
          return signed;
        } catch (err) {
          console.warn(`[SyncManager] publish attempt ${attempt + 1} failed:`, err);
          if (attempt === maxAttempts - 1) throw err;
          await new Promise(res => setTimeout(res, 500 * Math.pow(2, attempt)));
        }
      }
      throw new Error('Failed to publish after retries');
    })();
    this.inflightPublishes.set(inflightKey, publishPromise);
    try {
      return await publishPromise;
    } finally {
      this.inflightPublishes.delete(inflightKey);
    }
  }


  private async queueEvent(event: EventTemplate | NostrEvent, type: 'board' | 'card' | 'comment', priority: 'high' | 'normal' | 'low', publishState?: PublishState, targetRelays?: string[]): Promise<void> {
    const queuedEvent: QueuedEvent = {
      event: JSON.stringify(event),
      timestamp: Date.now(),
      retries: 0,
      type,
      priority,
      publishState,
      targetRelays,
    };
    
    // Check queue size limit
    if (this.eventQueue.length >= this.config.maxQueueSize) {
      // Remove oldest low-priority event, or oldest normal-priority if no low-priority exists
      const lowPriorityIdx = this.eventQueue.findIndex(e => e.priority === 'low');
      if (lowPriorityIdx !== -1) {
        console.warn(`[SyncManager] Queue full - removing oldest low-priority event`);
        this.eventQueue = this.eventQueue.filter((_, idx) => idx !== lowPriorityIdx);
      } else {
        const normalPriorityIdx = this.eventQueue.findIndex(e => !e.priority || e.priority === 'normal');
        if (normalPriorityIdx !== -1) {
          console.warn(`[SyncManager] Queue full - removing oldest normal-priority event`);
          this.eventQueue = this.eventQueue.filter((_, idx) => idx !== normalPriorityIdx);
        } else {
          console.warn(`[SyncManager] Queue full with all high-priority events - removing oldest`);
          this.eventQueue = this.eventQueue.slice(1);
        }
      }
    }
    
    this.eventQueue = [...this.eventQueue, queuedEvent];
    console.log(`[SyncManager] Queued event; queue size now ${this.eventQueue.length}`);
    this.saveQueueToStorage();
  }

  public async syncQueue(): Promise<void> {
    console.log(`[SyncManager] syncQueue called - isOnline: ${this.isOnline}, isSyncing: ${this.isSyncing}, hasSigner: ${!!currentSigner()}, isAuthenticated: ${authStore.isAuthenticated}`);
    if (this.isSyncing || !this.isOnline || !currentSigner() || !authStore.isAuthenticated) {
      const reason = this.isSyncing ? 'already syncing' : !this.isOnline ? 'offline' : !currentSigner() ? 'no signer' : 'user not authenticated';
      console.log(`[SyncManager] Sync skipped - ${reason}`);
      return;
    }
    this.isSyncing = true;
    console.log(`[SyncManager] Starting sync - ${this.eventQueue.length} events to process`);
    const queueSnapshot = [...this.eventQueue];
    let successCount = 0;
    for (const queuedEvent of queueSnapshot) {
      try {
        const currentIdx = this.eventQueue.findIndex(e => e.timestamp === queuedEvent.timestamp);
        if (currentIdx === -1) continue;
        const rawEvent = JSON.parse(queuedEvent.event);
        console.log(`[SyncManager] Publishing queued ${queuedEvent.type} event (attempt ${queuedEvent.retries + 1})`);
        await this.signAndPublish(rawEvent, queuedEvent.targetRelays);
        this.removeFromQueue(queuedEvent.timestamp);
        successCount++;
        console.log(`[SyncManager] Event synced`);
      } catch (error) {
        console.error('[SyncManager] Sync failed for event:', error);
        const idx = this.eventQueue.findIndex(e => e.timestamp === queuedEvent.timestamp);
        if (idx >= 0) {
          const currentEvent = this.eventQueue[idx];
          const updatedEvent = { ...currentEvent, retries: currentEvent.retries + 1 };
          if (updatedEvent.retries >= this.config.maxRetries) {
            console.error(`[SyncManager] Event failed ${updatedEvent.retries} times - removing from queue`);
            this.removeFromQueue(queuedEvent.timestamp);
          } else {
            const updatedQueue = [...this.eventQueue];
            updatedQueue[idx] = updatedEvent;
            this.eventQueue = updatedQueue;
            const delayMs = Math.pow(this.config.backoffMultiplier, updatedEvent.retries) * this.config.baseDelayMs;
            this.nextRetryTime = Date.now() + delayMs;
            console.log(`[SyncManager] Next retry in ${delayMs}ms (attempt ${updatedEvent.retries + 1})`);
            this.saveQueueToStorage();
          }
        }
        console.log('[SyncManager] Stopping sync - will retry remaining events on next attempt');
        break;
      }
    }
    this.isSyncing = false;
    this.lastSyncTime = Date.now();
    console.log(`[SyncManager] Sync complete - ${successCount} succeeded, ${this.eventQueue.length} remaining`);
    this.saveQueueToStorage();
  }

  private removeFromQueue(timestamp: number): void {
    this.eventQueue = this.eventQueue.filter(e => e.timestamp !== timestamp);
    this.saveQueueToStorage();
  }

  private setupListeners(): void {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => {
      console.log('[SyncManager] ONLINE - triggering sync');
      this.isOnline = true;
      this.syncQueue();
    });
    window.addEventListener('offline', () => {
      console.log('[SyncManager] OFFLINE - all events will be queued');
      this.isOnline = false;
    });
  }

  private startPeriodicSync(): void {
    if (typeof window === 'undefined') return;
    this.syncIntervalId = setInterval(() => {
      if (this.isOnline && this.eventQueue.length > 0 && !this.isSyncing) {
        console.log('[SyncManager] Periodic sync trigger');
        this.syncQueue();
      }
    }, this.config.syncIntervalMs);
  }

  /** Mirrors pool.status$ into the reactive relay counts the UI reads. */
  private startRelayStatusMonitoring(): void {
    if (typeof window === 'undefined') return;
    this.statusSub = pool.status$.subscribe((statuses) => {
      const all = Object.values(statuses);
      const connected = all.filter(r => r.connected).length;
      if (connected === this.lastConnectedCount && all.length === this.lastTotalCount) return;
      this.lastConnectedCount = connected;
      this.lastTotalCount = all.length;
      this.statusChangeCounter++;
    });
  }

  public dispose(): void {
    if (this.syncIntervalId) clearInterval(this.syncIntervalId);
    if (this.retryTimeoutId) clearTimeout(this.retryTimeoutId);
    this.statusSub?.unsubscribe();
  }


  private saveQueueToStorage(): void {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    try {
      const queueData = this.eventQueue.map(e => ({
        event: e.event,
        timestamp: e.timestamp,
        retries: e.retries,
        type: e.type,
        priority: e.priority || 'normal',
        publishState: e.publishState,
        targetRelays: e.targetRelays,
      }));
      localStorage.setItem('nostr-event-queue', JSON.stringify(queueData));
      console.log(`[SyncManager] Queue persisted (${queueData.length} events)`);
    } catch (error) {
      console.error('[SyncManager] Failed to save queue to storage:', error);
    }
  }

  private loadQueueFromStorage(): void {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    try {
      const stored = localStorage.getItem('nostr-event-queue');
      if (stored) {
        this.eventQueue = JSON.parse(stored);
        console.log(`[SyncManager] Loaded ${this.eventQueue.length} queued events from storage`);
      }
    } catch (error) {
      console.error('[SyncManager] Failed to load queue from storage:', error);
      this.eventQueue = [];
    }
  }

  private priorityScore(priority?: string): number {
    switch (priority) {
      case 'high': return 3;
      case 'low': return 1;
      default: return 2;
    }
  }

  /**
   * ⚡ ECHO-PREVENTION: Prüft ob Event-ID zu eigenen publizierten Events gehört
   * @param eventId Die zu prüfende Event-ID
   * @returns true wenn eigenes Event (→ skip processing!)
   */
  public isMyEvent(eventId: string): boolean {
    return this.myPublishedEvents.has(eventId);
  }

  /**
   * ⚡ CLEANUP: Entfernt Event-ID aus Tracking-Liste (nach erfolgreichem Skip)
   * @param eventId Die Event-ID die aus Tracking entfernt werden soll
   */
  public clearMyEvent(eventId: string): void {
    const deleted = this.myPublishedEvents.delete(eventId);
    if (deleted) {
      console.log(`[SyncManager] 🗑️ Cleared own event tracking: ${eventId.substring(0, 30)}...`);
    }
  }

  public getQueuedEvents(): QueuedEvent[] {
    return [...this.eventQueue];
  }

  public clearQueue(): void {
    console.warn('[SyncManager] Clearing entire queue - this cannot be undone!');
    this.eventQueue = [];
    this.saveQueueToStorage();
  }

  public forceOnlineStatus(online: boolean): void {
    this.isOnline = online;
    console.log(`[SyncManager] Forced online status: ${online}`);
  }

}

let syncManager: SyncManager | null = null;

export function initializeSyncManager(config?: SyncConfig): SyncManager {
  if (!syncManager) syncManager = new SyncManager(config);
  return syncManager;
}

export function getSyncManager(): SyncManager {
  if (!syncManager) throw new Error('SyncManager not initialized! Call initializeSyncManager() first.');
  return syncManager;
}

export function disposeSyncManager(): void {
  if (syncManager) {
    syncManager.dispose();
    syncManager = null;
  }
}

/** Browser-console helper: window.debugNostrStatus() */
export function debugNostrStatus(): void {
  const status = getSyncManager().status;
  console.log('SyncManager:', status);
  console.log('Relays:', pool.relays.size, [...pool.relays.keys()]);
  console.log('AuthStore:', { isAuthenticated: authStore.isAuthenticated, pubkey: authStore.getPubkey()?.substring(0, 16) });
}

if (typeof window !== 'undefined') {
  (window as any).debugNostrStatus = debugNostrStatus;
}
