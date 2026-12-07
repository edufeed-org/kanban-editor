// src/lib/stores/boardstore/nostr.ts
// Nostr-Integration und Event-Publishing

import type { Board, Card, Comment } from '../../classes/BoardModel.js';
import {
    cardToNostrEvent,
    createCommentEvent,
    createDeletionEvent,
    EVENT_KINDS
} from '../../utils/nostrEvents.js';
import { getTargetRelays } from '../../utils/relaySelection.js';
import { getSyncManager } from '../syncManager.svelte.js';
import { settingsStore } from '../settingsStore.svelte.js';
import { BoardStorage } from './storage.js';
import { getCurrentPubkeyOrNull, hasCurrentPubkey } from './nostr/auth.js';
import { loadProcessedDeletions } from './nostr/deletionEventsCache.js';
import { capDeletionMs, unixSecondsToMs, unknownTimestampToMs } from './nostr/time.js';
import { cancelPending, dropPendingPublish, pendingPublishes, publishOncePerSecond, seenCreatedAt } from './nostr/publishClock.js';
import { boardToNostrEvent, cardEventTimeMs, foldCardEvents } from '../../utils/nostrEvents.js';
import {
    loadComments as loadCommentsImpl,
    buildCardRef,
    stopAllCommentSubscriptions as stopAllCommentSubscriptionsImpl,
    subscribeToComments as subscribeToCommentsImpl
} from './nostr/comments.js';
import {
    publishBoard as publishBoardImpl,
    deleteBoard as deleteBoardImpl,
    publishSnapshot as publishSnapshotImpl
} from './nostr/publish.js';
import { subscribeToUpdates as subscribeToUpdatesImpl } from './nostr/subscriptions.js';
import type { EventTemplate, NostrEvent } from 'nostr-tools';
import type { Subscription } from 'rxjs';
import { query } from '$lib/nostr/pool';
import { toast } from 'svelte-sonner';
import { isBoardTombstoned } from './deletedBoards.js';
import { PermissionChecks } from '../../utils/permissionCheck.js';

/**
 * The tags of a stored card tombstone template, or null when it is not one: kind 30302, empty content, exactly one
 * `d` = the address id, `a` = the board ref, `title` (<= 500 chars), `s` (<= 200), `rank` (integer), tombstone tags
 * present. Rebuilt from that minimum plus our own `alt`; everything else in the template is ignored.
 */
function recoveredTombstoneTags(template: EventTemplate, id: string, boardRef: string): string[][] | null {
    if (template.kind !== EVENT_KINDS.CARD || template.content !== '') return null;
    const one = (name: string) => {
        const found = template.tags.filter((t) => t[0] === name);
        return found.length === 1 ? found[0][1] : undefined;
    };
    const [title, s, rank] = [one('title'), one('s'), one('rank')];
    const tombstone = template.tags.some((t) => (t[0] === 'archived' && t[1] === '1') || (t[0] === 'binned' && t.length === 1));
    if (one('d') !== id || one('a') !== boardRef || !tombstone) return null;
    if (typeof title !== 'string' || title.length > 500 || typeof s !== 'string' || s.length > 200 || !/^-?\d{1,9}$/.test(rank ?? '')) return null;
    return [['d', id], ['a', boardRef], ['title', title], ['alt', `Kanban card: ${title}`], ['s', s], ['rank', rank!], ['archived', '1'], ['binned']];
}

/** Signer address part for the publish clock; '' before auth init (publishOrQueue then skips anyway). */
function signerPubkey(): string {
    try { return getCurrentPubkeyOrNull() ?? ''; } catch { return ''; }
}

export class NostrIntegration {
    /** Set by initialize(); the guards below keep their pre-init behaviour */
    public ready = false;
    private boardSubscription: Subscription | null = null;
    private activeBoardSubscriptionKey: string | null = null;
    private commentSubscriptions = new Map<string, any>(); // cardId -> { sub: Subscription, ... }

    // ⚡ NEU (v2.0): Event-Deduplication für Event-Driven Architecture
    private processedEvents = new Set<string>();
    
    // ⚡ NEU (v2.0): Deletion-Timestamp-Tracking für Out-of-Order Events
    private cardDeletionTimestamps = new Map<string, number>();
    private boardDeletionTimestamps = new Map<string, number>();

    private processedDeletionEvents = new Set<string>();

    /** Boards whose fetched 30301 event is pre-v2; consumed by the owner migration, never persisted */
    public legacyBoardIds = new Set<string>();

    private stopAllCommentSubscriptions(): void {
        stopAllCommentSubscriptionsImpl(this.commentSubscriptions);
    }

    /**
     * Initialisiert Nostr Integration
     */
    public async initialize(onBoardLoad?: () => Promise<void>): Promise<void> {
        this.ready = true;

        this.processedDeletionEvents = loadProcessedDeletions();

        try {
            if (hasCurrentPubkey() && onBoardLoad) {
                await onBoardLoad();
            } else {
            }
        } catch (error) {
            console.warn('[NostrIntegration] ⚠️ Error during initial Nostr loading:', error);
        }
    }

    /**
     * Lädt Boards des aktuellen Users aus Nostr
     * @returns number of the user's board events on the relay (0: the relay has none), or null when not loaded
     *          (not ready, no pubkey, relay not reached, error)
     */
    public async loadBoardsFromNostr(
        currentBoard: Board,
        onBoardsLoaded: (boardIds: string[], shouldSwitchBoard: boolean, newBoard?: Board) => void
    ): Promise<number | null> {
        if (!this.ready) {
            console.log('[NostrIntegration] ℹ️ Nostr not initialized, skip loadBoardsFromNostr');
            return null;
        }

        const pubkey = getCurrentPubkeyOrNull();

        if (!pubkey) {
            console.log('[NostrIntegration] ℹ️ No pubkey available, skipping Nostr board loading');
            return null;
        }

        try {
            const startTime = Date.now();
            console.log('[NostrIntegration] 🛰️ Fetching boards from Nostr for pubkey:', pubkey);

            // no `since`: the relay keeps one event per board, and an old board must still load on a new device
            const boardFilter = { kinds: [30301], authors: [pubkey] };

            const boardEvents = await query(boardFilter, { requireRelay: true });
            
            if (boardEvents.length === 0) {
                console.log('[NostrIntegration] ℹ️ No boards found on Nostr for current user');
                return 0;
            }

            const loadedBoardIds: string[] = [];
        
            const relayBoardIds = new Set<string>();
            
            const { nostrEventToBoard, isLegacyBoardEvent } = await import('../../utils/nostrEvents.js');
            const { Board: BoardClass } = await import('../../classes/BoardModel.js');
            
            const boardProcessingPromises = boardEvents.map(async (event) => {
                if (event.kind !== 30301) return null;

                try {
                    seenCreatedAt(`30301:${pubkey}:${event.tags.find((t) => t[0] === 'd')?.[1]}`, event.created_at);
                    const deletedTag = event.tags.find((t: any) => t[0] === 'deleted' && t[1] === 'true');
                    if (deletedTag) {
                        return null;
                    }

                    const boardProps = nostrEventToBoard(event);
                    const board = new BoardClass(boardProps);

                    if (isBoardTombstoned(board.id)) {
                        return null;
                    }

                    relayBoardIds.add(board.id);
                    if (isLegacyBoardEvent(event)) this.legacyBoardIds.add(board.id);
                    else this.legacyBoardIds.delete(board.id);

                    const storageKey = `kanban-${board.id}`;
                    const existingRaw = typeof window !== 'undefined'
                        ? window.localStorage.getItem(storageKey)
                        : null;

                    let acceptRemote = true;
                    if (existingRaw) {
                        try {
                            const existing = JSON.parse(existingRaw);
                            
                            // 🔥 FIX: Berücksichtige AUCH lastAccessedAt beim Timestamp-Vergleich!
                            const localTs = existing.lastAccessedAt
                                ? unknownTimestampToMs(existing.lastAccessedAt)
                                : existing.updatedAt
                                    ? unknownTimestampToMs(existing.updatedAt)
                                    : existing.createdAt
                                        ? unknownTimestampToMs(existing.createdAt)
                                        : 0;
                            
                            const remoteTs = event.created_at ? unixSecondsToMs(event.created_at) : Date.now();
                            if (localTs && localTs > remoteTs) {
                                acceptRemote = false;
                            }
                        } catch {
                            acceptRemote = true;
                        }
                    }

                    if (!acceptRemote) {
                        return { boardId: board.id, needsStorage: false };
                    }

                    const context = board.getContextData(true) as any;
                    const remoteCreated = event.created_at
                        ? new Date(unixSecondsToMs(event.created_at)).toISOString()
                        : context.createdAt || new Date().toISOString();
                    context.createdAt = context.createdAt || remoteCreated;
                    context.updatedAt = context.updatedAt || remoteCreated;

                    // 🔴 CRITICAL: Board-Events (30301) enthalten KEINE Cards.
                    // Beim Schreiben des Board-Kontexts darf der lokale Card-State NICHT überschrieben werden.
                    // → Wir übernehmen deshalb vorhandene Cards pro Column-ID aus dem lokalen Storage.
                    if (existingRaw) {
                        try {
                            const existing = JSON.parse(existingRaw);
                            const existingColumns = Array.isArray(existing?.columns) ? existing.columns : [];

                            const cardsByColumnId = new Map<string, any[]>();
                            for (const col of existingColumns) {
                                if (col?.id && Array.isArray(col.cards)) {
                                    cardsByColumnId.set(col.id, col.cards);
                                }
                            }

                            if (Array.isArray(context.columns)) {
                                context.columns = context.columns.map((col: any) => {
                                    const existingCards = cardsByColumnId.get(col?.id) ?? [];
                                    const hasIncomingCards = Array.isArray(col?.cards) && col.cards.length > 0;

                                    return {
                                        ...col,
                                        cards: hasIncomingCards ? col.cards : existingCards,
                                    };
                                });
                            }

                            // Best-effort: Preserve lastAccessedAt/flags if present locally
                            if (context.lastAccessedAt === undefined && existing?.lastAccessedAt !== undefined) {
                                context.lastAccessedAt = existing.lastAccessedAt;
                            }
                            if (context.hasUnseenChanges === undefined && existing?.hasUnseenChanges !== undefined) {
                                context.hasUnseenChanges = existing.hasUnseenChanges;
                            }
                        } catch {
                            // ignore merge errors; we prefer keeping remote metadata over failing the whole load
                        }
                    }

                    return { 
                        boardId: board.id, 
                        needsStorage: true, 
                        storageKey, 
                        context 
                    };
                } catch (err) {
                    console.error('[NostrIntegration] ❌ Failed to import Nostr board event:', err);
                    return null;
                }
            });
            
            // ⚡ Wait for all boards to be processed in parallel
            const processedBoards = await Promise.all(boardProcessingPromises);
            
            // ⚡ Batch localStorage operations
            if (typeof window !== 'undefined') {
                for (const result of processedBoards) {
                    if (!result) continue;
                    
                    loadedBoardIds.push(result.boardId);
                    
                    if (result.needsStorage && result.storageKey && result.context) {
                        // ✅ Anti-Resurrection: Double-check vor dem Write
                        if (!isBoardTombstoned(result.boardId)) {
                            window.localStorage.setItem(result.storageKey, JSON.stringify(result.context));
                        }
                    }
                }
            } else {
                for (const result of processedBoards) {
                    if (result) {
                        loadedBoardIds.push(result.boardId);
                    }
                }
            }
            

            // MRU-Heuristik: Neuestes Board wählen wenn aktuelles Board anonym ist
            const currentIsAnonymous = !currentBoard.author || currentBoard.author === 'anonymous';
            
            if (currentIsAnonymous && loadedBoardIds.length > 0 && typeof window !== 'undefined') {
                // ⚡ OPTIMIZATION: Parallele Verarbeitung für Timestamp-Vergleich
                const boardDataPromises = loadedBoardIds.map(async (id) => {
                    const raw = window.localStorage.getItem(`kanban-${id}`);
                    if (!raw) return null;
                    
                    try {
                        const data = JSON.parse(raw);
                        const ts = data.updatedAt
                            ? unknownTimestampToMs(data.updatedAt)
                            : data.createdAt
                                ? unknownTimestampToMs(data.createdAt)
                                : 0;
                        return { id, ts, data };
                    } catch {
                        return null;
                    }
                });
                
                const boardData = (await Promise.all(boardDataPromises)).filter(b => b !== null);
                
                if (boardData.length > 0) {
                    // Find board with highest timestamp
                    const best = boardData.reduce((prev, curr) => 
                        curr.ts > prev.ts ? curr : prev
                    );
                    
                    try {
                        const newBoard = BoardStorage.reconstructBoard(best.data);
                        onBoardsLoaded(loadedBoardIds, true, newBoard);
                        console.log('[NostrIntegration] ✅ Switched active board to newest Nostr board:', best.id);
                        return boardEvents.length;
                    } catch (err) {
                        console.warn('[NostrIntegration] ⚠️ Failed to switch active board to Nostr board:', err);
                    }
                }
            }

            onBoardsLoaded(loadedBoardIds, false);
            return boardEvents.length;
        } catch (error) {
            console.error('[NostrIntegration] ❌ Error while loading boards from Nostr:', error);
            return null;
        }
    }

    /**
     * Lädt alle Cards für ein bestimmtes Board vom Relay
     * 
     * ⚠️ WICHTIG: Wird beim initialen Board-Load aufgerufen, um alle existierenden Cards zu laden
     * Tombstone winners reach `onCardLoaded` too, with `archived: true`, after the live cards.
     */
    public async loadCardsForBoard(
        board: Board,
        onCardLoaded: (cardProps: any) => boolean
    ): Promise<{ legacyCardIds: string[] }> {
        if (!this.ready) {
            console.log('[NostrIntegration] ℹ️ Nostr not initialized, skip loadCardsForBoard');
            return { legacyCardIds: [] };
        }

        const pubkey = getCurrentPubkeyOrNull();

        if (!pubkey) {
            console.log('[NostrIntegration] ℹ️ No pubkey, skip loadCardsForBoard');
            return { legacyCardIds: [] };
        }

        // Cards referenzieren Boards via `a`-Tag: `30301:<author>:<d>`.
        // In der Praxis kann (v.a. nach localStorage Reset / Shared-Board) die lokale `board.author`
        // temporär fehlen oder inkonsistent sein. Daher laden wir defensiv über beide Kandidaten:
        // - canonical owner (board.author)
        // - aktueller Nutzer (pubkey)
        const boardRefAuthors = Array.from(
            new Set([board.author, pubkey].filter((v): v is string => typeof v === 'string' && v.length > 0))
        );

        if (boardRefAuthors.length === 0) {
            console.log('[NostrIntegration] ℹ️ No boardRef authors available, skip loadCardsForBoard');
            return { legacyCardIds: [] };
        }

        try {
            const boardRefs = boardRefAuthors.map((author) => `30301:${author}:${board.id}`);
            
            const cardFilter = {
                kinds: [30302],
				'#a': boardRefs
            };

            // Relays cap a reply (newest first): page back with `until` until a page brings nothing new.
            // shortcut: a first page under 100 events counts as complete, drop the check if a relay caps lower
            const byId = new Map<string, NostrEvent>();
            for (let until: number | undefined; ; ) {
                const page = await query(until === undefined ? cardFilter : { ...cardFilter, until });
                const fresh = page.filter((e) => !byId.has(e.id));
                for (const e of fresh) byId.set(e.id, e);
                if (fresh.length === 0 || (until === undefined && page.length < 100)) break;
                until = Math.min(...[...byId.values()].map((e) => e.created_at));
            }
            const cardEvents = [...byId.values()];

            if (cardEvents.length === 0) {
                console.log('[NostrIntegration] ℹ️ No cards found on Nostr for board:', board.id);
                return { legacyCardIds: [] };
            }

            console.log('[NostrIntegration] 🃏 Found', cardEvents.length, 'card(s) on relay for board:', board.name);
            for (const e of cardEvents) {
                if (e.pubkey === pubkey) seenCreatedAt(`30302:${pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1]}`, e.created_at);
            }

            // ⚡ RELAY FILTERT GELÖSCHTE CARDS: Keine lokale Deletion-Tracking mehr nötig!
            const { nostrEventToCard, visibleCardEvents, isLegacyCardEvent, inheritOwnTags, localCardTags } = await import('../../utils/nostrEvents.js');

            // 🔒 Same rule as the live card handler: only owner + maintainers (applied before the fold)
            const { visible, archived } = visibleCardEvents(
                cardEvents,
                // a board without an owner only takes the current user's cards
                (pk) => (board.author ? board.isMaintainer(pk) : pk === pubkey)
            );

            // Only winners the store accepted count: a stale legacy version that lost the fold, a hidden
            // archive/tracker or a card the store rejects is never republished and would re-trigger migration.
            const legacyCardIds: string[] = [];
            const legacyCards = new Set<object>();

            const parse = (cardEvent: NostrEvent) => {
                try {
                    const cardProps = nostrEventToCard(cardEvent);
                    // Validiere dass Card zum Board gehört (akzeptiere beide möglichen boardRefs)
                    return cardProps.boardRef && boardRefs.includes(cardProps.boardRef) ? cardProps : null;
                } catch (err) {
                    console.error('[NostrIntegration] ❌ Failed to deserialize card event:', err);
                    return null;
                }
            };

            const processedCards = visible.map((fetched) => {
                // The owner's own edit in a foreign client leaves no `ts` version on the relay: fall back to this device's copy
                const local = board.findCardAndColumn(fetched.tags.find((t) => t[0] === 'd')?.[1] ?? '')?.card;
                const cardEvent = local ? inheritOwnTags(fetched, localCardTags(local)) : fetched;
                const cardProps = parse(cardEvent);
                // A legacy card placed only by the first-column fallback is shown but never migrated there
                const resolved = cardProps && (board.findColumnByStatus(cardProps.columnName) ?? board.findColumnByStatus(cardProps.legacyColumnName));
                if (resolved && isLegacyCardEvent(cardEvent)) legacyCards.add(cardProps);
                return cardProps;
            });

            // ⚡ CRITICAL: Sortiere Cards nach rank VOR dem Einfügen!
            // query() liefert Events ohne garantierte Reihenfolge.
            // Ohne Sortierung hängt die Card-Reihenfolge davon ab, welcher Relay
            // zuerst antwortet → unterschiedliche Reihenfolge auf verschiedenen Browsern.
            const validCards = processedCards.filter((c): c is NonNullable<typeof c> => c !== null);
            validCards.sort((a, b) => {
                const rankA = (a as any).rank ?? Number.MAX_SAFE_INTEGER;
                const rankB = (b as any).rank ?? Number.MAX_SAFE_INTEGER;
                return rankA - rankB;
            });
            
            let loadedCount = 0;
            for (const cardProps of validCards) {
                if (onCardLoaded(cardProps) && legacyCards.has(cardProps)) legacyCardIds.push(cardProps.id!);
                loadedCount++;
            }

            // Tombstone winners go to the store, which removes an older local copy. The deletion time
            // also makes the live subscription skip older versions it replays.
            for (const tombstone of archived.map(parse)) {
                if (!tombstone) continue;
                // Keyed per board: a maintainer of this board must not suppress a card id on another board
                const key = `${board.id}:${tombstone.id}`;
                const ms = capDeletionMs(unknownTimestampToMs(tombstone.updatedAt));
                if (ms > (this.cardDeletionTimestamps.get(key) ?? 0)) this.cardDeletionTimestamps.set(key, ms);
                onCardLoaded(tombstone);
            }

            console.log('[NostrIntegration] ✅ Finished loading cards for board:', board.name, `(${loadedCount} loaded in parallel)`);
            return { legacyCardIds };
        } catch (error) {
            console.error('[NostrIntegration] ❌ Error while loading cards from Nostr:', error);
            return { legacyCardIds: [] };
        }
    }

    /**
     * Subscribed zu Board-, Card- und Deletion-Updates
     * 
     * ⚡ v2.0: Event-Driven Architecture mit Store-Referenz
     * 
     * ⚠️ WICHTIG: Für kollaborative Boards - empfange Events von ALLEN Teilnehmern!
     * - Board-Events (Kind 30301): Von author + maintainers
     * - Card-Events (Kind 30302): Alle mit #a-Tag auf dieses Board
     * - Deletion-Events (Kind 5): Alle gelöschten Boards/Cards
     */
    public subscribeToUpdates(
        currentBoard: Board,
        boardStore: any
    ): void {
        if (!this.ready) {
            console.log('[NostrIntegration] ℹ️ Nostr not initialized, skip subscribe');
            return;
        }

        const pubkey = getCurrentPubkeyOrNull();

        if (!pubkey) {
            console.log('[NostrIntegration] ℹ️ No pubkey available, skip board subscription');
            return;
        }

        // Idempotency-Guard: subscribeToNostrUpdates() wird an mehreren Stellen aufgerufen
        // (z.B. initializeNostr + loadBoard + UI). Wenn Board+User gleich bleiben, dürfen
        // wir NICHT jedes Mal dispose+resubscribe ausführen, sonst gibt es mehrfache
        // Subscriptions + unnötige Catch-up Replays.
        // maintainers are part of the key: they scope the deletion filter and the card authorization
        const maintainersKey = [...(currentBoard.maintainers || [])].sort().join(',');
        const subscriptionKey = `${pubkey}|${currentBoard.id}|${currentBoard.author || ''}|${maintainersKey}`;
        if (this.boardSubscription && this.activeBoardSubscriptionKey === subscriptionKey) {
            return;
        }

        // Stoppe ALLE existierenden Subscriptions (inkl. shared/follower/comment)
        this.dispose();

        this.boardSubscription = subscribeToUpdatesImpl({
            pubkey,
            currentBoard,
            boardStore,
            processedEvents: this.processedEvents,
            processedDeletionEvents: this.processedDeletionEvents,
            cardDeletionTimestamps: this.cardDeletionTimestamps,
            boardDeletionTimestamps: this.boardDeletionTimestamps,
        });

        this.activeBoardSubscriptionKey = subscriptionKey;
    }

    /**
     * Publiziert Board zu Nostr
     * @returns Event-ID des publizierten Events oder null bei Fehler
     */
    public async publishBoard(board: Board, opts?: { recovered?: boolean }): Promise<string | null> {
        if (!this.ready) return null;
        const address = `30301:${signerPubkey()}:${board.id}`;
        return (await publishOncePerSecond(address, () => boardToNostrEvent(board), (e) => publishBoardImpl(board, e, opts?.recovered))) ?? null;
    }

    /**
     * Publiziert Card zu Nostr
     * 
     * s-Tag: Column-Name (NIP-100 v2)
     * - rank: Position in der Spalte
     */
    public async publishCard(board: Board, cardId: string, opts?: { archived?: boolean; freshCreatedAt?: boolean; recovered?: boolean }): Promise<void> {
        if (!this.ready) return;

        try {
            const atRequest = board.findCardAndColumn(cardId);
            if (!atRequest) {
                console.warn(`⚠️ Card ${cardId} not found for publishing`);
                return;
            }
            const requestRank = atRequest.column.cards.indexOf(atRequest.card);
            let card = atRequest.card;

            // Built when the publish runs (now, or deferred to the next second). A deleted card (tombstone)
            // is no longer on the board then: fall back to the card and position at request time.
            const build = () => {
                const now = board.findCardAndColumn(cardId) ?? atRequest;
                card = now.card;
                // ⚠️ FIX: rank ist die Position der Karte IN der Spalte (nicht columnIndex!)
                const rank = now === atRequest ? requestRank : now.column.cards.indexOf(now.card);
                // ⚠️ FIX: boardRef muss Kind 30301 sein (nicht 30302!)
                const boardRef = `30301:${board.author || 'unknown'}:${board.id}`;
                const event = cardToNostrEvent(card, board.statusFor(now.column), rank, boardRef, opts);
                if (opts?.freshCreatedAt) event.created_at = Math.floor(Date.now() / 1000);
                return event;
            };
            const address = `30302:${signerPubkey()}:${cardId}`;
            await publishOncePerSecond(address, build, (event) => this.sendCard(board, card, event, opts?.recovered));
        } catch (error) {
            console.error(`❌ Error publishing card ${cardId}:`, error);
        }
    }

    /**
     * Republishes the deferred publishes a previous page of this browser recorded but never sent (reload or close
     * inside the one-second wait). Only the signer's own addresses; others stay stored. A record may be days old, so
     * the relay decides first: not reached → every record kept for the next start; a version of the address or a
     * kind 5 of ours (address or its board) newer than the record's `after` → record dropped, nothing published.
     * Otherwise built from the current local state when the board/card still exists, else (a deleted card: its
     * tombstone) from the stored template. created_at is now and above the stamp the previous page already used.
     * Resolves once every surviving record's event is built and handed to the publish path (not when it reached
     * the relay), so the caller can run its relay load afterwards without racing it.
     */
    private recovering: Promise<void> | null = null;
    public recoverPendingPublishes(
        findBoard: (boardId: string) => Board | null,
        publishOwnBoard: (board: Board) => Promise<unknown> | null
    ): Promise<void> {
        this.recovering ??= this.recover(findBoard, publishOwnBoard).finally(() => (this.recovering = null));
        return this.recovering;
    }

    /** Records are untrusted (localStorage): a board only as its owner via `publishOwnBoard`, cards only with edit rights. */
    private async recover(findBoard: (boardId: string) => Board | null, publishOwnBoard: (board: Board) => Promise<unknown> | null): Promise<void> {
        const me = signerPubkey();
        if (!this.ready || !me) return;
        const records = pendingPublishes(me).map((r) => {
            const [kind, , id] = r.address.split(':');
            const boardRef = kind === '30301' ? r.address : r.template.tags.find((t) => t[0] === 'a')?.[1];
            return { ...r, kind, id, boardRef, boardId: kind === '30301' ? id : boardRef?.split(':')[2] };
        });
        if (records.length === 0) return;

        let onRelay: NostrEvent[];
        try {
            onRelay = await query([
                { kinds: [30301, 30302], authors: [me], '#d': records.map((r) => r.id) },
                { kinds: [5], authors: [me], '#a': [...new Set(records.flatMap((r) => [r.address, `30301:${me}:${r.boardId}`, r.boardRef ?? '']))].filter(Boolean) }
            ], { requireRelay: true });
        } catch (error) {
            console.warn('[NostrIntegration] relay not reached, deferred publishes kept for the next start:', error);
            return;
        }
        // after every await: another account may have logged in; the records stay for `me`
        const switched = () => signerPubkey() !== me;
        if (switched()) return;
        const covers = (e: NostrEvent, r: (typeof records)[number]) => e.kind === 5
            ? e.tags.some(([n, v]) => n === 'a' && (v === r.address || (v?.startsWith('30301:') && v.split(':')[2] === r.boardId)))
            : `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1]}` === r.address;

        const fresh = records.filter((r) => {
            if (!onRelay.some((e) => e.pubkey === me && e.created_at > r.after && covers(e, r))) return true;
            dropPendingPublish(r.address); // published or deleted since: the record is stale
            return false;
        });
        // Wait for the second after the newest stamp: every publish below then fires at once, i.e. its event is
        // built from the local state now, before the caller's relay load can overwrite that state
        const wait = (Math.max(0, ...fresh.map((r) => r.after)) + 1) * 1000 - Date.now();
        if (fresh.length && wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        if (switched()) return;

        for (const { address, template, after, kind, id, boardId } of fresh) {
            const failed = (error: unknown) => console.warn(`[NostrIntegration] recovering ${address} failed:`, error);
            try {
                seenCreatedAt(address, after);
                const board = boardId ? findBoard(boardId) : null;
                // board deleted since: republishing would resurrect it
                if (!board) { dropPendingPublish(address); continue; }
                // handed over without awaiting the relay; a publish removes the record itself
                let started: Promise<unknown> | null;
                if (kind === '30301') {
                    started = publishOwnBoard(board); // null: refused (not the owner, duplicate names)
                } else if (!PermissionChecks.canEditCard(board.getUserRole(me))) {
                    started = null;
                } else if (board.findCardAndColumn(id)) {
                    started = this.publishCard(board, id, { freshCreatedAt: true, recovered: true });
                } else {
                    const tags = recoveredTombstoneTags(template, id, `30301:${board.author}:${board.id}`);
                    // routed by the board (sendCard: published board → published, else private), never the stored template
                    const stub: Pick<Card, 'id' | 'publishState' | 'eventId'> = { id, publishState: 'private' };
                    started = tags && publishOncePerSecond(
                        address,
                        () => ({ kind: EVENT_KINDS.CARD, content: '', tags: tags.map((t) => [...t]), created_at: Math.floor(Date.now() / 1000) }),
                        (event) => this.sendCard(board, stub, event, true)
                    );
                }
                if (started) started.catch(failed);
                else dropPendingPublish(address);
            } catch (error) {
                failed(error);
            }
        }
    }

    /**
     * After the owner removed a maintainer their copies stop counting, and every card whose newest version they wrote
     * would fall back to an older one (a card they deleted would come back). The owner republishes those versions
     * under their own key: same tags, so `author` still names the creator and `ts` stays the edit time.
     * Returns how many versions were republished. Throws when no relay is reached.
     */
    public async adoptCardVersions(board: Board, removed: string): Promise<number> {
        const me = signerPubkey();
        if (!this.ready || !me || me !== board.author || removed === me) return 0;
        const boardRef = `30301:${board.author}:${board.id}`;
        const dTag = (e: NostrEvent) => e.tags.find((t) => t[0] === 'd')?.[1];
        const theirs = await query({ kinds: [EVENT_KINDS.CARD], authors: [removed], '#a': [boardRef] }, { requireRelay: true });
        const ids = [...new Set(theirs.map(dTag).filter((d): d is string => !!d))];
        if (ids.length === 0) return 0;

        // shortcut: one query, assumes the relay returns every copy of these cards; page it like loadCardsForBoard if boards grow past that
        const copies = await query({ kinds: [EVENT_KINDS.CARD], '#d': ids, '#a': [boardRef] }, { requireRelay: true });
        const allowed = new Set([board.author, ...(board.maintainers ?? []), removed]);
        // Republishing signs their tags at the owner's address 30302:<owner>:<d>, which has no board in it: a `d` the owner
        // already uses on another board, or a second `a` tag, would let the removed person overwrite or move that card.
        const mine = await query({ kinds: [EVENT_KINDS.CARD], authors: [me], '#d': ids }, { requireRelay: true });
        const usedElsewhere = new Set(mine.filter((e) => e.tags.some((t) => t[0] === 'a' && t[1] !== boardRef)).map(dTag));
        const winners = foldCardEvents(copies.filter((e) => allowed.has(e.pubkey))).filter((e) =>
            e.pubkey === removed &&
            !usedElsewhere.has(dTag(e)) &&
            e.tags.filter((t) => t[0] === 'a').every((t) => t[1] === boardRef));

        for (const winner of winners) {
            const id = dTag(winner)!;
            const tags = [...winner.tags.filter((t) => t[0] !== 'ts').map((t) => [...t]), ['ts', String(cardEventTimeMs(winner))]];
            const stub: Pick<Card, 'id' | 'publishState' | 'eventId'> = { id, publishState: 'private' };
            await publishOncePerSecond(
                `30302:${me}:${id}`,
                () => ({ kind: EVENT_KINDS.CARD, content: winner.content, tags, created_at: Math.floor(Date.now() / 1000) }),
                (event) => this.sendCard(board, stub, event, true)
            );
        }
        return winners.length;
    }

    /** `recovered`: started by recovery, may return after the relay load replaced `board`: nothing is saved then. */
    private async sendCard(board: Board, card: Pick<Card, 'id' | 'publishState' | 'eventId'>, event: EventTemplate, recovered = false): Promise<void> {
        try {
            // ⚡ WICHTIG: Card erbt publishState vom Board!
            // Wenn Board öffentlich ist, soll Card auch auf öffentlichen Relays landen.
            // Card-eigener publishState wird nur als Fallback verwendet.
            const effectivePublishState = board.publishState === 'published' 
                ? 'published' 
                : (card.publishState || 'private');
            const normalizedState = effectivePublishState as 'published' | 'private';
            
            const targetRelays = getTargetRelays({
                publishState: normalizedState,
                privatePublishingMode: settingsStore.settings.privatePublishingMode,
                relaysPublic: settingsStore.settings.relaysPublic,
                relaysPrivate: settingsStore.settings.relaysPrivate
            });

            const syncManager = getSyncManager();
            const publishedEvent = await syncManager.publishOrQueue(
                event, 
                'card', 
                'normal',
                normalizedState,
                targetRelays
            );

            // ⚡ NEU: Event-ID erfassen nach erfolgreichem Publish!
            if (publishedEvent?.id && !recovered) {
                card.eventId = publishedEvent.id;
                
                // ⚡ KRITISCH: Speichere eventId SOFORT zu localStorage!
                const { BoardStorage } = await import('./storage.js');
                await BoardStorage.saveBoard(board);
            }
        } catch (error) {
            console.error(`❌ Error publishing card ${card.id}:`, error);
        }
    }

    /**
     * Publiziert ALLE Cards eines Boards auf öffentliche Relays.
     * 
     * ⚠️ WICHTIG: Wird aufgerufen wenn ein Board auf "published" gesetzt wird.
     * Cards müssen auf öffentlichen Relays sein, damit das Board für andere sichtbar ist.
     * 
     * @param board - Das Board dessen Cards republiziert werden sollen
     * @param targetRelays - Optional: Spezifische Relays (z.B. Edufeed-Relays)
     * @returns Promise<number> - Anzahl erfolgreich publizierter Cards
     */
    public async publishAllCardsToPublicRelays(
        board: Board, 
        targetRelays?: string[]
    ): Promise<number> {
        if (!this.ready) {
            console.warn('[NostrIntegration] ⚠️ Nostr not initialized - cannot publish cards');
            return 0;
        }

        // Wenn keine spezifischen Relays angegeben, nutze öffentliche Relays
        const relays = targetRelays ?? getTargetRelays({
            publishState: 'published',
            privatePublishingMode: settingsStore.settings.privatePublishingMode,
            relaysPublic: settingsStore.settings.relaysPublic,
            relaysPrivate: settingsStore.settings.relaysPrivate
        });

        if (relays.length === 0) {
            console.warn('[NostrIntegration] ⚠️ No public relays configured - cannot publish cards publicly');
            toast.warning('Keine öffentlichen Relays konfiguriert', {
                description: 'Cards können nicht veröffentlicht werden. Bitte konfiguriere öffentliche Relays in den Einstellungen.',
                duration: 5000
            });
            return 0;
        }

        console.log(`[NostrIntegration] 📤 Publishing all cards of board ${board.id} to public relays:`, relays);

        let successCount = 0;
        const syncManager = getSyncManager();

        for (const column of board.columns) {
            for (const card of column.cards) {
                try {
                    const rank = column.cards.indexOf(card);
                    const boardRef = `30301:${board.author || 'unknown'}:${board.id}`;

                    const event = cardToNostrEvent(card, board.statusFor(column), rank, boardRef);

                    const publishedEvent = await syncManager.publishOrQueue(
                        event,
                        'card',
                        'normal',
                        'published', // ⚡ Force published state for public relay targeting
                        relays
                    );

                    if (publishedEvent?.id) {
                        card.eventId = publishedEvent.id;
                        successCount++;
                        console.log(`[NostrIntegration] ✅ Card ${card.id} published to public relays`);
                    }
                } catch (error) {
                    console.error(`[NostrIntegration] ❌ Error publishing card ${card.id}:`, error);
                }
            }
        }

        // Board nach Publish speichern (für eventIds)
        if (successCount > 0) {
            await BoardStorage.saveBoard(board);
            console.log(`[NostrIntegration] 📤 Published ${successCount} cards to public relays`);
        }

        return successCount;
    }

    /**
     * Publiziert Comment zu Nostr
     */
    public async publishComment(board: Board, cardId: string, commentId: string): Promise<void> {
        if (!this.ready) return;

        try {
            const result = board.findCardAndColumn(cardId);
            if (!result) {
                console.warn(`⚠️ Card ${cardId} not found for comment publishing`);
                return;
            }

            const { card } = result;
            const comment = card.comments?.find(c => c.id === commentId);
            if (!comment) {
                console.warn(`⚠️ Comment ${commentId} not found`);
                return;
            }

            // IMPORTANT: publisher and subscriber must use the exact same cardRef string.
            const cardRef = buildCardRef(board, cardId, card.author);
            if (!cardRef) {
                console.warn(`⚠️ No hex pubkey for card ${cardId}; comment stays local`);
                return;
            }

            // Set status to 'syncing' before publishing
            comment.syncStatus = 'syncing';

            // IMPORTANT: `e`-tag must reference the actual Nostr event id of the card (not the d-tag)
            const event = createCommentEvent(comment.text, cardRef, card.eventId || '');
            const publishState = card.publishState || 'private';
            const normalizedState = publishState as 'published' | 'private';
            
            const targetRelays = getTargetRelays({
                publishState: normalizedState,
                privatePublishingMode: settingsStore.settings.privatePublishingMode,
                relaysPublic: settingsStore.settings.relaysPublic,
                relaysPrivate: settingsStore.settings.relaysPrivate
            });

            const syncManager = getSyncManager();
            const publishedEvent = await syncManager.publishOrQueue(
                event, 
                'comment', 
                'normal',
                normalizedState,
                targetRelays
            );

            // publishOrQueue returns the signed event only when it was published immediately
            if (publishedEvent?.id) {
                comment.eventId = publishedEvent.id;
                comment.syncStatus = 'synced';
                
                // Persist to localStorage
                BoardStorage.saveBoard(board);
                
                console.log(`✅ Comment ${commentId} published with eventId: ${publishedEvent.id}`);
            } else {
                // If eventId not available, mark as failed
                comment.syncStatus = 'failed';
                console.warn(`⚠️ Comment ${commentId} published but eventId not available`);
            }
        } catch (error) {
            console.error(`❌ Error publishing comment:`, error);
            
            // Mark as failed on error
            const result = board.findCardAndColumn(cardId);
            if (result) {
                const comment = result.card.comments?.find(c => c.id === commentId);
                if (comment) {
                    comment.syncStatus = 'failed';
                    BoardStorage.saveBoard(board);
                }
            }
        }
    }

    /**
     * ⚡ NEU: Löscht einen Comment auf Nostr (Kind 5 Deletion Event)
     * Wird bei kaskadierender Card-Löschung aufgerufen
     */
    public async deleteComment(comment: Comment, card: Card): Promise<void> {
        if (!this.ready) {
            console.warn('[NostrIntegration] deleteComment: Nostr nicht initialisiert');
            return;
        }

        // Nur published comments (mit eventId) können auf Nostr gelöscht werden
        if (!comment.eventId) {
            console.log(`[NostrIntegration] ⏭️ Comment ${comment.id} ist lokal, keine Nostr-Löschung nötig`);
            return;
        }

        try {
            console.log(`[NostrIntegration] 🗑️ Deleting comment on Nostr: ${comment.text.substring(0, 50)}... (${comment.eventId})`);

            // Erstelle Deletion Event (Kind 5)
            // Comments sind reguläre Events (Kind 1), nicht replaceable
            const deletionEvent = createDeletionEvent(
                comment.eventId, // Event-ID des Comments
                false, // isReplaceableEvent = false für Kind 1
                `Comment deleted`,
                comment.eventId // Actual event ID
            );

            // Bestimme Target-Relays basierend auf Card's publishState
            const publishState = card.publishState || 'private';
            const normalizedState = publishState as 'published' | 'private';
            
            const targetRelays = getTargetRelays({
                publishState: normalizedState,
                privatePublishingMode: settingsStore.settings.privatePublishingMode,
                relaysPublic: settingsStore.settings.relaysPublic,
                relaysPrivate: settingsStore.settings.relaysPrivate
            });

            const syncManager = getSyncManager();
            await syncManager.publishOrQueue(
                deletionEvent,
                'comment',
                'high', // Hohe Priorität für Löschungen
                normalizedState,
                targetRelays
            );

            console.log(`✅ Comment deletion event queued for ${targetRelays.length} relay(s)`);
        } catch (error) {
            console.error(`❌ Error deleting comment on Nostr:`, error);
        }
    }

    /**
     * Loads comments for a specific card from Nostr relays
     * Fetches Kind 1 events with #a tag referencing the card, merges with local comments
     * 
     * **🔄 Retry-Mechanismus:** Wenn die Card noch nicht im Board gefunden wird (z.B. weil sie noch vom Relay geladen wird),
     * wird der Load-Vorgang automatisch bis zu 5x mit 500ms Verzögerung erneut versucht.
     * 
     * @param board - Board containing the card
     * @param cardId - ID of the card to load comments for
     * @param retryCount - Interner Parameter für Retry-Logik (nicht von außen setzen!)
     * 
     * @example
     * ```typescript
     * await nostrIntegration.loadComments(board, 'card-123');
     * // Fetches all Kind 1 events with #a: ['30302:author:card-123']
     * // Merges with local comments in card.comments
     * // Persists merged state to localStorage
     * ```
     */
    public async loadComments(board: Board, cardId: string, retryCount = 0): Promise<void> {
        if (!this.ready) {
            console.debug('[NostrIntegration] loadComments: Nostr not initialized (will retry when ready)');
            return;
        }
        return loadCommentsImpl(board, cardId, retryCount);
    }

    /**
     * ⚡ Phase 3B: Abonniert Live-Updates für Kommentare einer Karte
     * 
     * Erstellt eine persistente Subscription für alle Kind 1 Events, die auf diese Card referenzieren.
     * Neue Kommentare werden automatisch mit bestehenden gemerged und triggern UI-Updates.
     * 
     * **🔄 Retry-Mechanismus:** Wenn die Card noch nicht im Board gefunden wird (z.B. weil sie noch vom Relay geladen wird),
     * wird die Subscription automatisch bis zu 5x mit 500ms Verzögerung erneut versucht.
     * 
     * @param board - Das Board mit der Card
     * @param cardId - Die ID der Card
     * @param onUpdate - Callback der nach jedem neuen Kommentar aufgerufen wird (z.B. triggerUpdate() für UI refresh)
     * @param retryCount - Interner Parameter für Retry-Logik (nicht von außen setzen!)
     * @returns Cleanup-Funktion zum Beenden der Subscription (und ggf. laufender Retries)
     * 
     * @example
     * ```typescript
     * // In CardDetailsDialog.svelte:
     * let unsubscribe: () => void;
     * onMount(() => {
     *     unsubscribe = boardStore.subscribeToComments(card.id);
     * });
     * onDestroy(() => {
     *     unsubscribe?.();
     * });
     * ```
     */
    public subscribeToComments(board: Board, cardId: string, onUpdate?: () => void, retryCount = 0): () => void {
        if (!this.ready) {
            console.debug('[NostrIntegration] subscribeToComments: Nostr not initialized (normal during app startup)');
            return () => {};
        }
        return subscribeToCommentsImpl(
            this.processedEvents,
            this.commentSubscriptions,
            board,
            cardId,
            onUpdate,
            retryCount
        );
    }

    /**
     * Löscht ein Board auf Nostr durch Senden eines NIP-09 Deletion Events
     * @param board - Board das gelöscht werden soll
     */
    public async deleteBoard(board: Board): Promise<void> {
        if (!this.ready) {
            console.warn('[NostrIntegration] deleteBoard: Nostr nicht initialisiert');
            return;
        }
        // a deferred publish would go out after the kind 5 and outlive the delete
        const me = signerPubkey();
        if (!board.author || board.author === me) {
            cancelPending(`30301:${me}:${board.id}`);
            for (const card of board.getAllCards()) cancelPending(`30302:${me}:${card.id}`);
        }
        return deleteBoardImpl(board);
    }

    // ============================================================================
    // BOARD SNAPSHOTS (Kind 30303) - Phase 1.5 Board Versioning
    // ============================================================================

    /**
     * 🔖 Creates and publishes a manual snapshot of the current board state
     * 
     * Snapshot events (Kind 30303) are NON-REPLACEABLE, meaning each snapshot
     * is a permanent record that can be referenced later for rollback.
     * 
     * @param board - The current board instance to snapshot
     * @param label - User-provided label/description for this version
     * @param reason - Why this snapshot was created (default: 'manual')
     * @returns The event ID of the published snapshot, or null if failed
     * 
     * Event Structure:
     * ```
     * {
     *   kind: 30303,
     *   tags: [
     *     ["a", "30301:pubkey:board-id"],  // Reference to board
     *     ["v", "label"],                   // User label
     *     ["r", "manual"],                  // Reason
     *     ["t", "1699123456"]               // Timestamp
     *   ],
     *   content: "{...board JSON...}"
     * }
     * ```
     */
    public async publishSnapshot(
        board: Board,
        label: string,
        reason: 'manual' | 'auto_save' | 'before_import' | 'before_restore' = 'manual'
    ): Promise<string | null> {
        if (!this.ready) {
            console.error('[NostrIntegration] ❌ Nostr not initialized for snapshot');
            return null;
        }
        return publishSnapshotImpl(board, label, reason);
    }

    /**
     * 🔍 Loads all snapshots for a specific board from Nostr relays
     * 
     * @param boardId - The board's d-tag ID
     * @param boardAuthor - The board owner's pubkey
     * @returns Array of BoardSnapshot objects sorted by timestamp (newest first)
     */
    public async loadSnapshots(
        boardId: string,
        boardAuthor: string
    ): Promise<Array<{
        id: string;
        label: string;
        timestamp: number;
        reason: string;
        cardCount: number;
        columnCount: number;
        createdBy: string;
        boardData: any;
    }>> {
        if (!this.ready) {
            console.error('[NostrIntegration] ❌ Nostr not initialized for loading snapshots');
            return [];
        }

        try {
            // Build filter for Kind 30303 events referencing this board
            const aTagValue = `30301:${boardAuthor}:${boardId}`;
            
            const filter = {
                kinds: [EVENT_KINDS.SNAPSHOT],
                '#a': [aTagValue],
            };

            console.log(`🔍 [NostrIntegration] Loading snapshots for board ${boardId}...`);
            console.log(`🔍 [NostrIntegration] Filter:`, filter);
            
            // Default relays include the private ones (the pool connects lazily, no connected-only filtering)
            const events = await query(filter);
            
            console.log(`🔍 [NostrIntegration] Found ${events.length} snapshot event(s)`);
            
            return this.parseSnapshotEvents(events);
            
        } catch (error) {
            console.error('[NostrIntegration] ❌ Failed to load snapshots:', error);
            return [];
        }
    }
    
    /**
     * Helper to parse snapshot events into structured data
     */
    private parseSnapshotEvents(events: NostrEvent[]): Array<{
        id: string;
        label: string;
        timestamp: number;
        reason: string;
        cardCount: number;
        columnCount: number;
        createdBy: string;
        boardData: any;
    }> {
        const snapshots: Array<{
            id: string;
            label: string;
            timestamp: number;
            reason: string;
            cardCount: number;
            columnCount: number;
            createdBy: string;
            boardData: any;
        }> = [];

        for (const event of events) {
            try {
                // Parse tags
                const vTag = event.tags.find((t: string[]) => t[0] === 'v');
                const rTag = event.tags.find((t: string[]) => t[0] === 'r');
                const tTag = event.tags.find((t: string[]) => t[0] === 't');
                
                const label = vTag ? vTag[1] : 'Unnamed snapshot';
                const reason = rTag ? rTag[1] : 'manual';
                const timestamp = tTag ? parseInt(tTag[1], 10) : (event.created_at || 0);
                
                // Parse board data from content
                let boardData: any = {};
                let cardCount = 0;
                let columnCount = 0;
                
                if (event.content) {
                    try {
                        boardData = JSON.parse(event.content);
                        columnCount = boardData.columns?.length || 0;
                        cardCount = boardData.columns?.reduce(
                            (sum: number, col: any) => sum + (col.cards?.length || 0), 
                            0
                        ) || 0;
                    } catch (parseError) {
                        console.warn('[NostrIntegration] ⚠️ Failed to parse snapshot content:', parseError);
                    }
                }
                
                snapshots.push({
                    id: event.id || `snapshot-${timestamp}`,
                    label,
                    timestamp,
                    reason,
                    cardCount,
                    columnCount,
                    createdBy: event.pubkey,
                    boardData,
                });
            } catch (eventError) {
                console.warn('[NostrIntegration] ⚠️ Failed to process snapshot event:', eventError);
            }
        }

        // Sort by timestamp (newest first)
        snapshots.sort((a, b) => b.timestamp - a.timestamp);
        
        console.log(`✅ [NostrIntegration] Parsed ${snapshots.length} snapshot(s)`);
        
        return snapshots;
    }

    /**
     * 🔖 Fetches a specific snapshot by its label
     * 
     * @param boardId - The board's d-tag ID  
     * @param boardAuthor - The board owner's pubkey
     * @param label - The exact label to search for
     * @returns The matching snapshot or null if not found
     */
    public async fetchSnapshotByLabel(
        boardId: string,
        boardAuthor: string,
        label: string
    ): Promise<{
        id: string;
        label: string;
        timestamp: number;
        boardData: any;
    } | null> {
        const snapshots = await this.loadSnapshots(boardId, boardAuthor);
        return snapshots.find(s => s.label === label) || null;
    }

    /**
     * 🔍 Fetches a specific snapshot by its event ID
     * 
     * @param snapshotId - The Nostr event ID of the snapshot
     * @returns The snapshot data or null if not found
     */
    public async fetchSnapshotById(
        snapshotId: string
    ): Promise<{
        id: string;
        label: string;
        timestamp: number;
        reason: string;
        boardData: any;
    } | null> {
        if (!this.ready) {
            console.error('[NostrIntegration] ❌ Nostr not initialized');
            return null;
        }

        try {
            const [event] = await query({ ids: [snapshotId] });
            
            if (!event) {
                console.warn(`[NostrIntegration] ⚠️ Snapshot ${snapshotId} not found`);
                return null;
            }

            const vTag = event.tags.find((t: string[]) => t[0] === 'v');
            const rTag = event.tags.find((t: string[]) => t[0] === 'r');
            const tTag = event.tags.find((t: string[]) => t[0] === 't');
            
            let boardData = {};
            if (event.content) {
                try {
                    boardData = JSON.parse(event.content);
                } catch {
                    console.warn('[NostrIntegration] ⚠️ Failed to parse snapshot content');
                }
            }

            return {
                id: event.id || snapshotId,
                label: vTag ? vTag[1] : 'Unnamed',
                timestamp: tTag ? parseInt(tTag[1], 10) : (event.created_at || 0),
                reason: rTag ? rTag[1] : 'manual',
                boardData,
            };
            
        } catch (error) {
            console.error('[NostrIntegration] ❌ Failed to fetch snapshot by ID:', error);
            return null;
        }
    }

    /**
     * Cleanup
     */
    public dispose(): void {
        this.boardSubscription?.unsubscribe();
        this.boardSubscription = null;
        this.activeBoardSubscriptionKey = null;

        this.stopAllCommentSubscriptions();
    }
}
