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
import type { PublishState } from '$lib/stores/settingsStore.svelte';
import { settingsStore } from '$lib/stores/settingsStore.svelte';
import { authStore } from '$lib/stores/authStore.svelte';
import { seal } from '$lib/nostr/sealed';

// Encrypted boards: sealed right before signing, so a queued template never goes out in plaintext
const sealIfEncrypted = (t: EventTemplate, state?: PublishState) => (state === 'encrypted' ? seal(t) : Promise.resolve(t));

// ============================================================================
// TYPES
// ============================================================================

export interface QueuedEvent {
  id: string;
  /** Account that queued the entry; replay waits until this account is logged in again */
  pubkey?: string;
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
  hasRelaySigner: boolean;
}

export interface SyncConfig {
  backoffMultiplier?: number;
  baseDelayMs?: number;
  maxQueueSize?: number;
  syncIntervalMs?: number;
}

/** Publish failed after signing: carries the signed event so the queue never re-signs it */
class SignedPublishError extends Error {
  constructor(public signed: NostrEvent, cause: unknown) {
    super('Publish failed after signing', { cause });
  }
}

const MAX_RETRY_DELAY_MS = 5 * 60_000;

export class SyncManager {
  private isOnline = $state(typeof window !== 'undefined' ? navigator.onLine : true);
  private isSyncing = $state(false);
  private eventQueue = $state<QueuedEvent[]>([]);
  private lastSyncTime = $state<number | undefined>(undefined);
  private nextRetryTime = $state<number | undefined>(undefined);
  private inflightPublishes: Map<string, Promise<NostrEvent>> = new Map();
  private config: Required<SyncConfig>;
  private syncIntervalId: NodeJS.Timeout | undefined;
  
  
  // ⚡ CRITICAL: Tracke eigene publizierte Events (Echo-Prevention)
  // Key: Event-ID, Value: Timestamp wann getrackt
  private myPublishedEvents = $state(new Set<string>());
  
  // ✅ FIX: Make status a $derived instead of a getter for Svelte 5 reactivity
  public status = $derived.by((): SyncStatus => {
    return {
      isOnline: this.isOnline,
      isSyncing: this.isSyncing,
      queuedEvents: this.eventQueue.length,
      lastSyncTime: this.lastSyncTime,
      nextRetryTime: this.nextRetryTime,
      hasRelaySigner: !!currentSigner(),
    };
  });


  constructor(config: SyncConfig = {}) {
    this.config = {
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
  }

  public async publishOrQueue(event: EventTemplate | NostrEvent, type: 'board' | 'card' | 'comment', priority: 'high' | 'normal' | 'low' = 'normal', publishState?: PublishState, targetRelays?: string[]): Promise<NostrEvent | undefined> {
    // the requesting account, taken now: signing may end the session (key mismatch) before the event is queued
    const pubkey = authStore.getPubkey() ?? undefined;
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
          const signed = await this.signAndPublish(event, targetRelays, publishState);
          this.lastSyncTime = Date.now();
          return signed; // signed event with ID
        } catch (error) {
          console.warn('[SyncManager] Publish failed, will queue:', error);
          // signed: queue the signed copy (no second prompt, no other account); template only if signing failed
          const toQueue = error instanceof SignedPublishError ? error.signed : event;
          await this.queueEvent(toQueue, type, priority, publishState, targetRelays, pubkey);
          return undefined;
        }
      } else {
        const reason = !this.isOnline ? 'offline' : 'no signer';
        console.log(`[SyncManager] ${reason.toUpperCase()} - queueing ${type} event`);
        await this.queueEvent(event, type, priority, publishState, targetRelays, pubkey);
        return undefined;
      }
    } catch (error) {
      console.error('[SyncManager] Unexpected error in publishOrQueue:', error);
      await this.queueEvent(event, type, priority, publishState, targetRelays, pubkey);
      return undefined;
    }
  }

  /**
   * Signs once (so echo tracking has the id before relays can echo it back and retries
   * don't re-sign), then publishes with retry. Queued legacy events may be signed or unsigned.
   */
  private async signAndPublish(event: EventTemplate | NostrEvent, targetRelays?: string[], publishState?: PublishState): Promise<NostrEvent> {
    const inflightKey = JSON.stringify(event);
    const inflight = this.inflightPublishes.get(inflightKey);
    if (inflight) return inflight;
    const publishPromise = (async (): Promise<NostrEvent> => {
      // Legacy unsigned queue entries may lack created_at and carry empty id/pubkey/sig: sign a clean template
      const signed: NostrEvent = 'sig' in event && event.sig
        ? (event as NostrEvent)
        : await sign(await sealIfEncrypted({ kind: event.kind, tags: event.tags, content: event.content, created_at: event.created_at || Math.floor(Date.now() / 1000) }, publishState));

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
          if (attempt === maxAttempts - 1) throw new SignedPublishError(signed, err);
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


  private async queueEvent(event: EventTemplate | NostrEvent, type: 'board' | 'card' | 'comment', priority: 'high' | 'normal' | 'low', publishState?: PublishState, targetRelays?: string[], pubkey = authStore.getPubkey() ?? undefined): Promise<void> {
    const queuedEvent: QueuedEvent = {
      id: crypto.randomUUID(),
      pubkey,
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
    const currentPubkey = authStore.getPubkey();
    for (const queuedEvent of queueSnapshot) {
      // queued by another account: keep it until that account is back, never sign it as someone else
      if (queuedEvent.pubkey && queuedEvent.pubkey !== currentPubkey) continue;
      try {
        const currentIdx = this.eventQueue.findIndex(e => e.id === queuedEvent.id);
        if (currentIdx === -1) continue;
        const rawEvent = JSON.parse(queuedEvent.event);
        console.log(`[SyncManager] Publishing queued ${queuedEvent.type} event (attempt ${queuedEvent.retries + 1})`);
        await this.signAndPublish(rawEvent, queuedEvent.targetRelays, queuedEvent.publishState);
        this.removeFromQueue(queuedEvent.id);
        successCount++;
        console.log(`[SyncManager] Event synced`);
      } catch (error) {
        console.error('[SyncManager] Sync failed for event:', error);
        const idx = this.eventQueue.findIndex(e => e.id === queuedEvent.id);
        if (idx >= 0) {
          // never drop: a failed event stays queued and is retried (user data must not be lost silently)
          const currentEvent = this.eventQueue[idx];
          const updatedEvent = { ...currentEvent, retries: currentEvent.retries + 1 };
          const updatedQueue = [...this.eventQueue];
          updatedQueue[idx] = updatedEvent;
          this.eventQueue = updatedQueue;
          const delayMs = Math.min(
            Math.pow(this.config.backoffMultiplier, updatedEvent.retries) * this.config.baseDelayMs,
            MAX_RETRY_DELAY_MS
          );
          this.nextRetryTime = Date.now() + delayMs;
          console.log(`[SyncManager] Next retry in ${delayMs}ms (attempt ${updatedEvent.retries + 1})`);
          this.saveQueueToStorage();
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

  private removeFromQueue(id: string): void {
    this.eventQueue = this.eventQueue.filter(e => e.id !== id);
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

  public dispose(): void {
    if (this.syncIntervalId) clearInterval(this.syncIntervalId);
  }


  private saveQueueToStorage(): void {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    try {
      const queueData = this.eventQueue.map(e => ({
        id: e.id,
        pubkey: e.pubkey,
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
        // entries persisted before ids existed get one now
        this.eventQueue = JSON.parse(stored).map((e: QueuedEvent) => ({ ...e, id: e.id ?? crypto.randomUUID() }));
        console.log(`[SyncManager] Loaded ${this.eventQueue.length} queued events from storage`);
      }
    } catch (error) {
      console.error('[SyncManager] Failed to load queue from storage:', error);
      this.eventQueue = [];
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
