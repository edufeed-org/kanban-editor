import { loadIssuesById, loadRepo, publishRole, ISSUE, type Issue, type Repo, type Role } from '$lib/nostr/gitIssues';
import { issueInbox } from './issueInbox.svelte';
import { trackerCardId } from '$lib/utils/nostrEvents';
import { Board, type RepoLink, type Column, type CardProps, type ColumnProps, type BoardProps } from '../classes/BoardModel.js';
import { BoardRole, type BoardShare } from '../types/sharing.js';
import { authStore } from './authStore.svelte.js';
import { settingsStore } from './settingsStore.svelte.js';
import { defaultRelays, hintRelays, query } from '$lib/nostr/pool';
import { initializeSyncManager } from './syncManager.svelte.js';
import { generateDTag } from '../utils/idGenerator.js';
import type { Filter, NostrEvent } from 'nostr-tools';
import type { ParsedCard } from '../utils/nostrEvents.js';
import {
    BoardStorage,
    NostrIntegration,
    BoardOperations,
    ExportImport,
    PasteHandler as BoardPasteHandler,
    BoardSharingOperations,
    type CardItem,
    type UIColumn
} from './boardstore/index.js';
import { pasteHandler } from '$lib/paste/PasteHandler.js';
import { MetadataMigration } from './boardstore/migration.js';
import { relaysFor, snapshotLocalOnlyBoards } from './boardstore/localOnlyBoards.js';
import { canSeal } from '$lib/nostr/sealed';
import { addBoardKeys, newBoardKey } from '$lib/nostr/boardKeys';
import { shareBoardKeys } from './boardstore/boardKeySync.js';
import { PermissionChecks } from '$lib/utils/permissionCheck.js';
import { showEditorPermissionToast } from '$lib/utils/permissionToast.js';
import { toast } from 'svelte-sonner';
import { clearAllBoardTombstones, clearBoardTombstone, isBoardTombstoned } from './boardstore/deletedBoards.js';
import { clearCardTombstone, tombstoneCard } from './boardstore/deletedCards.js';

export type { CardItem, UIColumn };

// ============================================================================
// BOARD STORE (SVELTE 5 RUNES) - REFACTORED
// ============================================================================

/** Newest event matching the filter, or null (stands in for NDK's fetchEvent). */
const fetchLatest = async (filter: Filter, relays?: string[]): Promise<NostrEvent | null> =>
    (await query(filter, { relays })).sort((a, b) => b.created_at - a.created_at)[0] ?? null;

const DEMO_BASELINE_KEY = 'kanban-demo-board-baseline';

export class BoardStore {
    private static BOARDS_LIST_KEY = 'kanban-boards-list';
    
    // Reaktiver State
    private board = $state(this.loadFromStorage());
    private boardIds = $state<string[]>(BoardStorage.loadBoardIds());
    private _columnOrder = $state<string[]>(this.board.columns.map(c => c.id));
    private cachedSharedBoards = $state<Array<{id: string; name: string; description?: string; createdAt: number; updatedAt?: number; lastAccessed?: number; hasUnseenChanges?: boolean; isShared: boolean; userRole: string; author?: string}>>([]); // Cache für geteilte Boards (inkl. author)
    private isLoadingSharedBoards = false; // Loading-Flag (non-reactive to prevent infinite loops in $effect)
    public updateTrigger = $state(0);

	// Non-reactive guard to avoid repeated recovery attempts on spam-clicks.
	private tombstoneRecoveryInFlight = new Set<string>();
    
    // 🚀 NEW: Nostr Ready Signal (prevents race conditions)
    public nostrReady = $state(false);
    
    // Module instances (public for external access to Nostr)
    public nostrIntegration: NostrIntegration;

    constructor() {
        // ✅ NEW (REFACTORING): Run migration FIRST if needed
        if (MetadataMigration.needsMigration()) {
            console.log('🔄 Metadata migration needed - running...');
            MetadataMigration.migrate();
        }
        
        // Initialisiere Nostr-Modul
        this.nostrIntegration = new NostrIntegration();
        
        if (typeof window !== 'undefined') {
            this.initializeBoard();
            this.exposeCurrentBoardIdToWindow();
        }
    }
    
    private initializeBoard(): void {
        const currentBoardId = this.board.id;
        
        // ⚠️ FIX: Don't save placeholder board!
        if (currentBoardId === 'placeholder-board') {
            console.log('📝 Placeholder board active - nicht speichern');
            return;
        }
        
        if (!this.boardIds.includes(currentBoardId)) {
            console.log('🔥 Erstes Laden: Füge Board zur Liste hinzu:', currentBoardId);
            this.boardIds = [...this.boardIds, currentBoardId];
            // BoardStorage.saveBoardIds() removed - deprecated, auto-discovered from localStorage
            this.saveToStorage();
        }
    }

    private showPermissionDeniedToast(description: string, userRole: BoardRole | null): void {
        if (!userRole || userRole === BoardRole.VIEWER) {
            showEditorPermissionToast(description, this.board?.id);
            return;
        }

        toast.error('Fehlende Berechtigung', {
            description
        });
    }
    
    /**
     * ⚡ Öffentliche Methode: Wird nach Login/Logout aufgerufen
     * 
     * Behandelt Demo-Board-Migration und Board-Liste-Aktualisierung
     */
    public async onAuthChanged(): Promise<void> {
        console.log('🔄 Auth status changed - handling board migration');
        
        // ⚡ NEW: Cache für geteilte Boards leeren bei Auth-Änderung
        this.cachedSharedBoards = [];
        this.isLoadingSharedBoards = false;
        
        // Demo board: removed now if the user already has boards here; otherwise only once the relay answered
        // (settleDemoBoardAfterRelayLoad), so a fresh session never creates another default first board
        if (this.getCurrentUserPubkey() && this.getAllBoards().length > 0) this.migrateDemoBoardToRealBoard();
        
        // Board-IDs neu laden (um Demo-Board zu entfernen bei auth)
        this.refreshBoardIds();
        
        // 📋 KRITISCH: Geteilte Boards neu laden nach Auth-Änderung
        // Ohne dies verliert der User nach Refresh alle gefolgten Boards!
        const currentUser = authStore.getPubkey();
        if (currentUser && this.nostrIntegration?.ready) {
            try {
                console.log('📥 Loading shared boards after auth change...');
                await this.loadSharedBoardsAsync(currentUser);
                console.log('✅ Shared boards reloaded');
            } catch (error) {
                console.warn('⚠️ Failed to reload shared boards:', error);
            }
        }
        
        // Update trigger für Board-Liste Reaktivität
        this.triggerUpdate({ publish: false });
        
        console.log('✅ Auth change handled - board migration complete');
    }
    
    /**
     * ⚡ Fix anonymous board author after auth
     * Wird von +layout.svelte aufgerufen nachdem Nostr ready ist
     */
    public fixAnonymousBoardAuthor(): void {
        try {
            if (!authStore || typeof authStore.getPubkey !== 'function') {
                console.log('ℹ️ AuthStore noch nicht initialisiert - skip author fix');
                return;
            }
            
            const pubkey = authStore.getPubkey();
            const isAuth = authStore.isAuthenticated;
            
            if (!isAuth || !pubkey) {
                console.log('ℹ️ User nicht eingeloggt - skip author fix');
                return;
            }
            
            // 🔴 IMPORTANT: maintainers dürfen den Owner (author) NICHT enthalten.
            // Sonst erscheint der Owner im Share-UI doppelt (Owner + Editor) und ist "nicht entfernbar".
            if (this.board.author === 'anonymous' || !this.board.author) {
                this.board.author = pubkey;
            }

            const owner = this.board.author;
            const rawMaintainers = Array.isArray(this.board.maintainers) ? this.board.maintainers : [];
            const normalizedMaintainers = Array.from(
                new Set(rawMaintainers.filter(p => typeof p === 'string' && p && p !== owner))
            );

            // Nur schreiben, wenn sich etwas geändert hat
            const changed =
                (owner === pubkey && (this.board.author === 'anonymous' || !this.board.author)) ||
                normalizedMaintainers.length !== rawMaintainers.length ||
                normalizedMaintainers.some((p, i) => p !== rawMaintainers[i]);

            if (changed) {
                this.board.maintainers = normalizedMaintainers;
                this.saveToStorage();
                console.log('✅ Board-Author/Maintainers normalisiert:', {
                    author: this.board.author,
                    maintainers: this.board.maintainers.length,
                });
            }
        } catch (error) {
            console.warn('⚠️ Fehler beim Fixen des Board-Authors:', error);
        }
    }

    // ============================================================================
    // PUBLIC GETTERS
    // ============================================================================
    
    public get data() {
        this.updateTrigger;
        return this.board;
    }

    public get uiData(): UIColumn[] {
        this.updateTrigger;
        this._columnOrder;
        
        const orderedColumns = this._columnOrder
            .map(id => this.board.columns.find(c => c.id === id))
            .filter(Boolean) as any[];

        return orderedColumns.map(col => ({
            id: col.id,
            name: col.name,
            description: col.description,
            color: col.color,
            items: col.cards.map((card: any) => ({
                id: card.id,
                name: card.heading,
                description: card.content,
                comments: card.comments,
                attendees: card.attendees,
                labels: card.labels,
                links: card.links, // ← ✅ FIXED: Komplettes links Array hinzufügen!
                color: card.color,
                publishState: card.publishState,
                author: card.author,
                authorName: card.authorName,
                image: card.image,
                link: card.links?.[0]?.url,
                tracked: card.tracked,
                columnId: col.id,
                boardId: this.board.id
            }))
        }));
    }

    public get allBoardIds(): string[] {
        return this.boardIds;
    }

    public get boardMeta() {
        this.updateTrigger;
        return {
            id: this.board.id,
            name: this.board.name,
            description: this.board.description,
            publishState: this.board.publishState,
            author: this.board.author,
            createdAt: this.board.createdAt,
            updatedAt: this.board.updatedAt
        };
    }

    public getCurrentBoardMeta() {
        return {
            id: this.board.id,
            name: this.board.name,
            description: this.board.description,
            publishState: this.board.publishState,
            author: this.board.author,
            createdAt: this.board.createdAt,
            updatedAt: this.board.updatedAt
        };
    }

    // ============================================================================
    // STORAGE METHODS (delegiert zu BoardStorage)
    // ============================================================================
    
    private loadFromStorage(): Board {
        snapshotLocalOnlyBoards(); // before any board is created in this session
        const boardIds = BoardStorage.loadBoardIds();
        
        if (boardIds.length === 0) {
            // ⚠️ FIX: Anonymous users should load demo board directly!
            // Authenticated users get placeholder to create their first board
            const currentUserPubkey = this.getCurrentUserPubkey();
            const isAnonymous = !currentUserPubkey;
            
            if (isAnonymous) {
                // Anonymous user: Load demo board directly
                console.log('📝 Keine Boards gefunden - lade Demo-Board für anonymen Benutzer');
                const demoBoardId = 'demo-board';
                let demoBoard = BoardStorage.loadBoard(demoBoardId);
                
                if (!demoBoard) {
                    // Demo board doesn't exist yet - create it
                    demoBoard = this.createDefaultDemoBoard();
                    BoardStorage.saveBoard(demoBoard);
                }
                
                // Check if we should load from configured source
                const sourceAddress = settingsStore.settings.demoBoardSourceAddress;
                if (sourceAddress && (
                    demoBoard.name === '🎯 Demo-Board - Testen Sie die App!' || 
                    demoBoard.name === '⏳ Demo-Board wird geladen...'
                )) {
                    // Set loading placeholder
                    demoBoard.name = '⏳ Demo-Board wird geladen...';
                    demoBoard.description = 'Das Demo-Board wird von der konfigurierten Quelle geladen. Bitte warten Sie einen Moment.';
                    BoardStorage.saveBoard(demoBoard);
                    
                    // Load asynchronously in background
                    this.demoBoardLoadInProgress = true;
                    this.loadDemoBoardFromSourceAsync(sourceAddress).then(loadedBoard => {
                        if (loadedBoard) {
                            BoardStorage.saveBoard(loadedBoard);
                            this.recordDemoBaseline();
                            this.board = loadedBoard;
                            this._columnOrder = loadedBoard.columns.map(c => c.id);
                            this.demoBoardLoadInProgress = false;
                            this.triggerUpdate();
                        } else {
                            this.demoBoardLoadInProgress = false;
                        }
                    }).catch(() => {
                        this.demoBoardLoadInProgress = false;
                    });
                }
                
                return demoBoard;
            } else {
                // Authenticated user: Create placeholder to prompt board creation
                console.log('📝 Keine Boards gefunden - erstelle Platzhalter-Board für authentifizierten Benutzer');
                return this.createWelcomePlaceholder();
            }
        }
        
        const boards = BoardStorage.getAllBoardsMetadata(boardIds);
        
        // This is the SINGLE SOURCE OF TRUTH for board ordering
        console.log('🔍 loadFromStorage() - Available boards sorted by lastAccessed:');
        boards.slice(0, 5).forEach((board, index) => {
            const date = new Date(board.lastAccessed || board.updatedAt || board.createdAt || 0);
            const idPreview = typeof board.id === 'string' ? `${board.id.slice(0, 8)}...` : '(no-id)';
            console.log(`  ${index + 1}. ${board.name} - ${date.toLocaleString()} (${idPreview})`);
        });
        
        if (boards.length > 0) {
            const mostRecentBoardId = boards[0].id;
            const board = BoardStorage.loadBoard(mostRecentBoardId);
            
            if (board) {
                console.log(`✅ Loading first board from sorted list: ${board.name}`);
                return board;
            }
        }
        
        // ⚠️ FIX: This should not happen (boards.length > 0 but couldn't load any)
        // Return placeholder instead of creating default board
        console.log('⚠️ Boards in list but couldn\'t load any - erstelle Platzhalter');
        return new Board({
            id: 'placeholder-board',
            name: 'Willkommen',
            description: 'Erstellen Sie Ihr erstes Board oder laden Sie die Demo',
            author: 'anonymous',
            columns: []
        });
    }

    /** The authenticated user's empty state ("Willkommen"), never saved while unmodified (saveToStorage). */
    private createWelcomePlaceholder(): Board {
        const placeholder = new Board({
            id: 'placeholder-board',
            name: 'Willkommen',
            description: 'Erstellen Sie Ihr erstes Board',
            author: this.getCurrentUserPubkey() || 'anonymous',
            columns: []
        });
        // Add default columns for tests compatibility
        placeholder.addColumn({ name: 'To Do', color: 'blue' });
        placeholder.addColumn({ name: 'In Progress', color: 'orange' });
        placeholder.addColumn({ name: 'Done', color: 'green' });
        return placeholder;
    }

    private saveToStorage(): void {
        // ⚠️ FIX: Don't save placeholder board UNLESS it has been modified with real data
        // A pristine placeholder board isn't worth saving, but if it has:
        // - Different name, OR
        // - Maintainers, OR  
        // - Different column structure than default (3 cols: To Do, In Progress, Done)
        // then it's been modified and should be saved
        if (this.board.id === 'placeholder-board' && 
            this.board.name === 'Willkommen' &&
            (!this.board.maintainers || this.board.maintainers.length === 0) &&
            this.board.columns.length === 3 &&
            this.board.columns[0].name === 'To Do' &&
            this.board.columns[1].name === 'In Progress' &&
            this.board.columns[2].name === 'Done') {
            console.log('⏭️ Skipping save for unmodified placeholder board');
            return;
        }
        
        BoardStorage.saveBoard(this.board);
        console.log(`💾 Saved board "${this.board.name}" with lastAccessedAt:`, this.board.lastAccessedAt);
    }

    /**
     * ⚡ PHASE 1: Event-Driven Architecture
     * 
     * Triggert UI-Update + Persistierung, optional Board-Publish (30301).
     * 
     * @param options - { publish?: boolean } - Default: false
     *   - publish: true  → zusätzlich Board-Event (30301) publishen. Nur für Board-Level-Änderungen
     *     (Name/Beschreibung/Spalten/Maintainer/publishState). Karten-Änderungen publishen ihr Card-Event selbst.
     */
    private triggerUpdate(options?: { publish?: boolean }): void {
        // ⚡ FIX: Update board's lastAccessedAt on every modification
        // This ensures the board moves to the top of the list after any change
        this.board.updateLastAccessed();
        
        this.updateTrigger++;
        this.saveToStorage();
        
        if (options?.publish === true) {
            void this.publishBoardAsync();
        }
    }

    // ============================================================================
    // MULTI-BOARD MANAGEMENT
    // ============================================================================
    
    public getAllBoards(): Array<{ id: string; name: string; description?: string; createdAt: number; updatedAt?: number; lastAccessed?: number; hasUnseenChanges?: boolean; author?: string }> {
        // ⚡ KRITISCH: updateTrigger lesen für Reaktivität!
        this.updateTrigger;
        
        // ⚡ BENUTZER-BASIERTE FILTERUNG
        const currentUserPubkey = this.getCurrentUserPubkey();
        const isAnonymous = !currentUserPubkey;
        
        // Anonyme Benutzer: Nur Demo-Board anzeigen
        if (isAnonymous) {
            return this.getDemoBoardsForAnonymousUser();
        }
        
        // ⚡ FIX: Authentifizierte Benutzer - Demo-Board und Placeholder explizit ausschließen
        const filteredBoardIds = this.boardIds.filter(id => id !== 'demo-board' && id !== 'placeholder-board');
        const allBoards = BoardStorage.getAllBoardsMetadata(filteredBoardIds);

        return allBoards.flatMap(board => {
            if (board.id === this.board.id) {
                // Aktuelles Board: Live-Daten statt localStorage
                const live = this.board;
                if (BoardSharingOperations.isBoardHidden(live.id, live.author)) return [];
                if (live.author !== currentUserPubkey && !live.maintainers?.includes(currentUserPubkey!)) return [];
                const createdAt = new Date(live.createdAt).getTime();
                return [{
                    id: live.id,
                    name: live.name,
                    description: live.description,
                    createdAt,
                    updatedAt: live.updatedAt ? new Date(live.updatedAt).getTime() : createdAt,
                    lastAccessed: live.lastAccessedAt ? new Date(live.lastAccessedAt).getTime() : createdAt,
                    hasUnseenChanges: live.hasUnseenChanges,
                    author: live.author
                }];
            }

            let { author, maintainers } = board;
            // Legacy-Boards (author = Anzeigename) braucht die Author-Migration aus reconstructBoard()
            if (!author || !/^[0-9a-f]{64}$/.test(author)) {
                const fullBoard = BoardStorage.loadBoard(board.id);
                if (!fullBoard) return [];
                ({ author, maintainers } = fullBoard);
            }
            // ✅ Leave/Hide Guard: verlassene (oder explizit versteckte) Boards nicht anzeigen (author-scoped).
            if (BoardSharingOperations.isBoardHidden(board.id, author)) return [];
            // Nur Boards, deren Owner oder Maintainer der aktuelle Benutzer ist
            if (author !== currentUserPubkey && !maintainers?.includes(currentUserPubkey!)) return [];
            return [board];
        });
    }

    public createBoard(name: string, description?: string, options?: { columns?: string[]; repos?: RepoLink[]; encrypted?: boolean }): string {
        // never fall back to a readable board when encryption was asked for
        if (options?.encrypted && !canSeal()) throw new Error('Der Signer kann nicht verschlüsseln (NIP-44)');
        const { author, authorName } = this.getAuthorFields();
        const board = new Board({
            name,
            description,
            author,
            authorName: authorName || undefined,
            maintainers: [],
            publishState: options?.encrypted ? 'encrypted' : settingsStore.settings.defaultBoardPublishState,
            repos: options?.repos,
            columns: []
        });

        // encrypted boards get their own key, so they can be shared later
        if (options?.encrypted) this.rotateBoardKey(board);

        (options?.columns ?? settingsStore.settings.defaultColumns).forEach((colName: string) => {
            board.addColumn({
                name: colName,
                color: this.getDefaultColorForColumn(colName)
            });
        });

        BoardStorage.saveBoard(board);
        
        // ⚡ FIX: Duplikate vermeiden! Nur hinzufügen wenn nicht bereits in Liste
        if (!this.boardIds.includes(board.id)) {
            this.boardIds = [...this.boardIds, board.id];
            // BoardStorage.saveBoardIds() removed - deprecated, auto-discovered from localStorage
            console.log(`✅ Board ${board.name} added to list - now visible in sidebar`);
        } else {
            console.warn(`⚠️ Board ${board.id} bereits in boardIds-Liste - DUPLIKAT vermieden`);
        }

        this.board = board;
        this._columnOrder = board.columns.map(c => c.id);
        this.triggerUpdate({ publish: true });
        // my other devices read the board only with its key
        if (board.keyId) void this.deliverBoardKeys([author]);

        console.log(`✅ Neues Board erstellt: ${name}`);
        return board.id;
    }

    public loadBoard(boardId: string, options?: { skipLastAccessed?: boolean }): boolean {
        // ✅ Hard guard: deleted boards must never be loaded or reconstructed.
        // Exception handling: shared boards can end up tombstoned due to stale/invalid deletion events.
        // In that case we try a Nostr revalidation and only keep the tombstone if deletion is confirmed.
        if (isBoardTombstoned(boardId)) {
            const isShared = this.cachedSharedBoards.some(b => b.id === boardId);

            if (isShared && !this.tombstoneRecoveryInFlight.has(boardId)) {
                console.warn(`⛔ loadBoard: Shared Board ${boardId} ist tombstoned – starte Revalidierung...`);
                this.tombstoneRecoveryInFlight.add(boardId);
                this.revalidateSharedBoardTombstone(boardId)
                    .then(result => {
                        if (result === 'recovered') {
                            console.log(`✅ Tombstone revalidiert/entfernt – lade Shared Board ${boardId} erneut`);
                            this.loadBoard(boardId, { skipLastAccessed: true });
                        } else if (result === 'still-deleted') {
                            const before = this.cachedSharedBoards.length;
                            this.cachedSharedBoards = this.cachedSharedBoards.filter(b => b.id !== boardId);
                            if (this.cachedSharedBoards.length !== before) {
                                this.updateTrigger++;
                            }
                        }
                    })
                    .finally(() => {
                        this.tombstoneRecoveryInFlight.delete(boardId);
                    });
            } else {
                console.warn(`⛔ loadBoard: Board ${boardId} ist tombstoned – Skip load/reconstruct`);
            }

            return false;
        }

        let board = BoardStorage.loadBoard(boardId);
        if (!board) {
            // Versuch: Shared Board Rekonstruktion asynchronously (wenn über p-tag entdeckt, aber noch nicht lokal persistiert)
            const isShared = this.cachedSharedBoards.some(b => b.id === boardId);
            if (isShared) {
                console.warn(`⚠️ Shared Board ${boardId} nicht lokal – starte Rekonstruktion...`);
                this.reconstructSharedBoard(boardId).then(success => {
                    if (success) {
                        console.log(`🔁 Rekonstruktion abgeschlossen – lade Board ${boardId} erneut`);
                        this.loadBoard(boardId, { skipLastAccessed: true });
                    } else {
                        console.error(`❌ Rekonstruktion für Shared Board ${boardId} fehlgeschlagen`);
                    }
                });
            } else {
                console.error(`❌ Board ${boardId} nicht gefunden`);
            }
            return false; // Aktueller synchroner Aufruf schlägt fehl; bei Erfolg wird später reload ausgeführt
        }

        this.board = board;
        // No-op guard: Beim Reload kann loadBoard() (z.B. via Nostr bootstrap) erneut für das
        // bereits initial gerenderte Board aufgerufen werden. Wenn die Reihenfolge identisch ist,
        // vermeiden wir ein redundantes Reassign, das sichtbar als "Spalten springen" wirkt.
        const nextOrder = board.columns.map(c => c.id);
        if (
            nextOrder.length !== this._columnOrder.length ||
            !this._columnOrder.every((v, i) => v === nextOrder[i])
        ) {
            this._columnOrder = nextOrder;
        }
        
        // ✅ KRITISCH: Wenn User Viewer ist (aus Follow-Set), zur followers Liste hinzufügen
        // Dies ermöglicht korrekte Viewer-Rolle in getCurrentUserRole()
        const currentUser = authStore.getPubkey();
        if (currentUser) {
            const boardMeta = this.cachedSharedBoards.find(b => b.id === boardId);
            if (boardMeta?.userRole === 'viewer' && !board.followers.includes(currentUser)) {
                console.log(`✅ Adding current user to followers (Follow-Set board)`);
                board.followers.push(currentUser);
            }
        }
        
        // ⚡ NEW (13.11.2025): Update lastAccessed NUR bei manuellem Board-Switch
        // Bei Nostr-Load: skipLastAccessed = true (Race Condition vermeiden!)
        if (!options?.skipLastAccessed) {
            board.updateLastAccessed();
            console.log(`📌 lastAccessed updated: ${board.lastAccessedAt}`);
        } else {
            console.log(`⏭️ Skipped lastAccessed update (Nostr-Load)`);
        }
        
        board.clearChanges();
        
        // ⚡ FIX: Save board to persist lastAccessedAt timestamp
        // This is critical for board ordering after page refresh
        BoardStorage.saveBoard(board);
        
        // ⚡ v4.1: KEIN triggerUpdate() beim Laden!
        // Grund: Wir wollen NICHT zu Nostr publishen beim reinen Laden
        // Aber: updateTrigger++ damit $derived neu berechnet wird
        // UND: saveToStorage() wurde bereits oben aufgerufen via BoardStorage.saveBoard()
        this.updateTrigger++;
        
        console.log(`✅ Board geladen: ${board.name}`);
        
        // Skip Nostr operations for demo boards
        const isDemoBoard = board.id === 'demo-board' || board.author === 'demo' || board.author === '0000000000000000000000000000000000000000000000000000000000000000';
        
        if (!isDemoBoard) {
            // ⚠️ NEU: Lade alle Cards für dieses Board vom Relay (asynchron)
            this.loadCardsFromNostr(board);
            
            // 🔴 KRITISCH: Lade Followers (Viewer) aus NIP-51 Kind 30000 Follow Set Events
            // Dies ist nötig um Viewer-Rollen korrekt zu rekonstruieren nach Reload
            this.loadBoardFollowers().catch(err => {
                console.warn('⚠️ Failed to load board followers:', err);
                // Non-blocking error - board can still be used without followers loaded
            });
        } else {
            console.log('🎯 Demo-Board: Überspringe Nostr-Operationen');
        }
        
        // 🎯 COLLABORATION FIX: Subscription für neues Board neu starten
        // Dies ist wichtig, damit Card-Events für das NEUE Board empfangen werden!
        this.subscribeToNostrUpdates();
        
        return true;
    }

    /**
     * Rekonstruiert ein geteiltes Board aus einem Nostr Event falls es nur im Shared-Cache existiert.
     * Persistiert das Board unter 'kanban-{id}' damit loadBoard() funktioniert und Karten nachgeladen werden können.
     * Rückgabe: true wenn Rekonstruktion erfolgreich oder bereits vorhanden, sonst false.
     */
    private async reconstructSharedBoard(boardId: string): Promise<boolean> {
        // ✅ Hard guard: deleted boards must never be reconstructed from Nostr
        if (isBoardTombstoned(boardId)) {
            console.warn(`⛔ reconstructSharedBoard: Board ${boardId} ist tombstoned – Skip reconstruction`);
            return false;
        }

        // Bereits vorhanden?
        const existing = BoardStorage.loadBoard(boardId);
        if (existing) return true;

        const sharedMeta = this.cachedSharedBoards.find(b => b.id === boardId);
        if (!sharedMeta) return false;

        if (!this.nostrIntegration?.ready) {
            console.warn(`⚠️ Nostr nicht initialisiert – Rekonstruktion von ${boardId} verschoben`);
            return false;
        }

        const author = sharedMeta.author;
        const filter: Filter = author
            ? { kinds: [30301], authors: [author], '#d': [boardId] }
            : { kinds: [30301], '#d': [boardId] };
        try {
            const event = await fetchLatest(filter);
            if (!event) {
                console.warn(`⚠️ Kein Remote-Event für Shared Board ${boardId} gefunden`);
                return false;
            }
            const { nostrEventToBoard } = await import('../utils/nostrEvents.js');
            const boardProps = nostrEventToBoard(event);
            if (!boardProps.id) return false;
            const reconstructed = new Board(boardProps);
            BoardStorage.saveBoard(reconstructed);
            this.refreshBoardIds();
            console.log(`🛠️ Rekonstruiertes Shared Board gespeichert: ${reconstructed.name} (${reconstructed.id})`);
            
            // 🔴 UPDATE: Aktualisiere Board-Metadaten in cachedSharedBoards mit echten Daten
            const cachedIndex = this.cachedSharedBoards.findIndex(b => b.id === boardId);
            if (cachedIndex !== -1) {
                this.cachedSharedBoards[cachedIndex] = {
                    ...this.cachedSharedBoards[cachedIndex],
                    name: reconstructed.name,
                    description: reconstructed.description,
                    updatedAt: reconstructed.updatedAt ? new Date(reconstructed.updatedAt).getTime() : undefined,
                    createdAt: reconstructed.createdAt ? new Date(reconstructed.createdAt).getTime() : Date.now()
                };
                // ⚡ UI aktualisieren ohne Persist/Pub Side-Effects
                this.updateTrigger++;
                console.log(`✅ Board-Metadaten in Cache aktualisiert: ${reconstructed.name}`);
            }
            
            return true;
        } catch (error) {
            console.error(`❌ Fehler bei Rekonstruktion von Shared Board ${boardId}:`, error);
            return false;
        }
    }

    private async revalidateSharedBoardTombstone(
        boardId: string,
        explicitAuthor?: string
    ): Promise<'recovered' | 'still-deleted' | 'unknown'> {
        if (!isBoardTombstoned(boardId)) return 'recovered';

        if (!this.nostrIntegration?.ready) return 'unknown';

        const sharedMeta = this.cachedSharedBoards.find(b => b.id === boardId);
        const author = explicitAuthor || sharedMeta?.author;
        if (!author) return 'unknown';

        try {
            // 1) Latest board event (acts as "board is still alive" signal)
            const boardEvent = await fetchLatest({
                kinds: [30301],
                authors: [author],
                '#d': [boardId]
            });
            if (!boardEvent) return 'still-deleted';

            const boardMs = (boardEvent.created_at || 0) * 1000;

            // 2) Latest deletion event for this board address
            // We scope by authors:[author] to avoid unrelated/malicious deletion events.
            const deletionEvent = await fetchLatest({
                kinds: [5],
                authors: [author],
                '#a': [`30301:${author}:${boardId}`]
            });
            const deletionMs = deletionEvent?.created_at ? deletionEvent.created_at * 1000 : 0;

            // If there's a deletion newer or equal to the latest board event, keep tombstone.
            if (deletionMs && deletionMs >= boardMs) {
                return 'still-deleted';
            }

            // Otherwise: tombstone is stale/false-positive.
            clearBoardTombstone(boardId);
            return 'recovered';
        } catch (error) {
            console.warn('⚠️ Tombstone revalidation failed:', error);
            return 'unknown';
        }
    }

    /**
     * 🔄 Dupliziert ein Board mit allen Spalten und Karten
     * @param boardId Optional - Board ID to duplicate (default: current board)
     * @param newName Optional - Name for duplicated board (default: "Copy of [original name]")
     * @returns Board ID of the newly created board
     */
    public duplicateBoard(boardId?: string, newName?: string): string {
        const sourceBoardId = boardId || this.board.id;
        const sourceBoard = sourceBoardId === this.board.id 
            ? this.board 
            : this.loadBoardById(sourceBoardId);
        
        if (!sourceBoard) {
            console.error('❌ Source board not found:', sourceBoardId);
            toast.error('Board nicht gefunden');
            return '';
        }
        
        const { author, authorName } = this.getAuthorFields();
        const boardName = newName || `Kopie von ${sourceBoard.name}`;
        
        // Create new board with same structure
        const newBoard = new Board({
            name: boardName,
            description: sourceBoard.description,
            author,
            authorName: authorName || undefined,
            maintainers: [], // Don't copy maintainers
            publishState: sourceBoard.publishState,
            columns: []
        });
        
        // Duplicate all columns and cards
        sourceBoard.columns.forEach(column => {
            const newColumn = newBoard.addColumn({
                name: column.name,
                color: column.color
            });
            
            // Duplicate all cards in the column
            column.cards.forEach(card => {
                newColumn.addCard({
                    heading: card.heading,
                    content: card.content,
                    color: card.color,
                    labels: [...(card.labels || [])],
                    links: card.links?.map(link => ({ ...link })) || [],
                    image: card.image,
                    author,
                    authorName: authorName || undefined,
                    publishState: card.publishState
                    // Don't copy comments and attendees
                });
            });
        });
        
        // Save the new board
        BoardStorage.saveBoard(newBoard);
        
        // Add to board list
        if (!this.boardIds.includes(newBoard.id)) {
            this.boardIds = [...this.boardIds, newBoard.id];
            console.log(`✅ Board "${boardName}" duplicated - ID: ${newBoard.id}`);
        }
        
        toast.success('Board erfolgreich dupliziert', {
            description: `"${boardName}" wurde erstellt`
        });
        
        return newBoard.id;
    }

    public deleteBoard(boardId?: string): boolean {
        const idToDelete = boardId || this.board.id;
        const targetBoard = idToDelete === this.board.id ? this.board : BoardStorage.loadBoard(idToDelete);

        // Permission Check gegen das ZIEL-Board, nicht das geöffnete
        const userRole = targetBoard ? targetBoard.getUserRole(authStore.getPubkey() || undefined) : null;
        if (!PermissionChecks.canDeleteBoard(userRole, idToDelete)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, dieses Board zu löschen.', userRole);
            return false; // Silently fail - Permission denied message already shown
        }
        
        if (this.boardIds.length <= 1) {
            console.error('❌ Letztes Board kann nicht gelöscht werden');
            return false;
        }

        // 1. Board-Referenz für Nostr-Löschung
        const boardToDelete = targetBoard;

        // 2. Auf anderes Board wechseln wenn aktuelles Board gelöscht wird
        if (this.board.id === idToDelete) {
            const otherBoardId = this.boardIds.find(id => id !== idToDelete);
            if (otherBoardId) {
                this.loadBoard(otherBoardId);
            }
        }

        // 3. Lokal löschen
        BoardStorage.deleteBoard(idToDelete);
        this.boardIds = this.boardIds.filter(id => id !== idToDelete);
        // BoardStorage.saveBoardIds() removed - deprecated, auto-discovered from localStorage

        console.log(`✅ Board ${idToDelete} lokal gelöscht`);

        // 4. Auf Nostr löschen (asynchron)
        if (boardToDelete) {
            this.nostrIntegration.deleteBoard(boardToDelete);
        }

        return true;
    }

    private loadBoardById(boardId: string): Board | null {
        try {
            const data = BoardStorage.loadBoard(boardId);
            if (!data) return null;
            return BoardStorage.reconstructBoard(data);
        } catch (error) {
            console.error(`❌ Error loading board ${boardId}:`, error);
            return null;
        }
    }

    // ============================================================================
    // NOSTR INTEGRATION (delegiert zu NostrIntegration)
    // ============================================================================
    
    public async initializeNostr(): Promise<void> {
        initializeSyncManager();
        
        await this.nostrIntegration.initialize(async () => {
            await this.loadBoardsFromNostr();
        });
        
        // ✅ KRITISCH: Subscription für Live-Updates SOFORT starten
        // Damit auch ohne Login neue Boards in anderen Browsern sichtbar werden
        this.subscribeToNostrUpdates();
        console.log('[BoardStore] ✅ Live subscription started - ready for multi-browser sync');
        
        // 🚀 Signal that Nostr is ready - components can now safely use Nostr methods
        this.nostrReady = true;
        console.log('[BoardStore] ✅ Nostr ready signal set - components can now use Nostr');
    }

    /** Republishes deferred publishes a reload/close interrupted (see publishClock), unless the relay has newer. */
    public recoverPendingPublishes(): Promise<void> {
        return this.nostrIntegration.recoverPendingPublishes(
            (id) => (id === this.board.id ? this.board : BoardStorage.loadBoard(id)),
            (board) => this.publishRecoveredBoard(board)
        );
    }

    /** A recovered board record: only the owner's own board, through the owner publish (permission + dedupe). null: refused. */
    private publishRecoveredBoard(board: Board): Promise<unknown> | null {
        const me = authStore.getPubkey();
        if (!me || board.author !== me || !PermissionChecks.canPublishBoard(board.getUserRole(me))) return null;
        // Recovery never de-duplicates column names (dedupeColumnNames would start normal card publishes): a board with
        // duplicates is not published here (record dropped); it goes out with the owner's next edit or the legacy migration
        const names = board.columns.map((c) => c.name.trim().toLowerCase());
        // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch set, not UI state
        if (new Set(names).size !== names.length) return null;
        if (board === this.board) return this.publishBoardAndGetEventId({ recovered: true });
        return this.nostrIntegration.publishBoard(board, { recovered: true });
    }

    public async loadBoardsFromNostr(): Promise<void> {
        // First, so its relay check decides and its events are built from local state before the load (and the
        // live subscription after it) can overwrite that state with an older relay version
        await this.recoverPendingPublishes();
        const relayBoards = await this.nostrIntegration.loadBoardsFromNostr(
            this.board,
            (updatedBoardIds: string[], switched: boolean, newBoard?: Board) => {
                // ⚡ FIX: Board IDs NICHT per Merge deduplizieren, sondern aus Storage ableiten.
                // Grund: Storage ist Source-of-Truth (inkl. Tombstones/Filter). Merge kann gelöschte IDs
                // wieder einschleusen und in Kombination mit Refresh/Subscribe zu Feedback-Loops führen.
                this.boardIds = BoardStorage.loadBoardIds();
                console.log(`📋 Board IDs aktualisiert (${this.boardIds.length} boards, storage-derived)`);
                
                // ⚡ NEW (13.11.2025): Lade das Board mit dem neuesten lastAccessedAt
                // NICHT das "erste" Board, um Race Conditions zu vermeiden!
                if (switched && newBoard) {
                    this.board = newBoard;

                    // No-op guard: identische Order soll keinen sichtbaren Re-sort triggern.
                    const nextOrder = newBoard.columns.map(c => c.id);
                    if (
                        nextOrder.length !== this._columnOrder.length ||
                        !this._columnOrder.every((v, i) => v === nextOrder[i])
                    ) {
                        this._columnOrder = nextOrder;
                    }

                    // ⚠️ Nostr-driven Load: UI refresh ja, aber keine Side-Effects (kein lastAccessed/save/publish)
                    this.updateTrigger++;
                } else {
                    // ⚡ FIX: Re-load current board OHNE lastAccessed Update
                    // Das verhindert, dass alle Boards den gleichen Timestamp bekommen
                    const currentId = this.board.id;
                    if (updatedBoardIds.includes(currentId)) {
                        console.log(`✅ Re-loading current board without lastAccessed update: ${currentId}`);
                        this.loadBoard(currentId, { skipLastAccessed: true });
                    } else {
                        // ⚡ Guard: Wenn das aktuelle Board in localStorage existiert, wurde es bewusst
                        // geladen (Viewer-Board via naddr, noch nicht publiziertes eigenes Board, etc.).
                        // Kein Auto-Switch – der User sieht dieses Board absichtlich.
                        //
                        // Tombstoned Boards können hier nicht auftauchen: loadBoard() blockt sie bereits.
                        // Deleted-via-Nostr-Event Boards werden separat via handleDeletionEvent tombstoned.
                        //
                        // Warum NICHT cachedSharedBoards prüfen: onAuthChanged() löscht diesen Cache
                        // beim App-Start → Race Condition mit dem naddr-Page Load.
                        if (BoardStorage.loadBoard(currentId)) {
                            console.log(`✅ loadBoardsFromNostr: Board ${currentId} lokal vorhanden, kein Auto-Switch (Viewer/Foreign Board)`);
                            this.updateTrigger++;
                            return;
                        }

                        // Aktuelles Board wurde gelöscht → Lade das neueste Board
                        const allBoards = this.getAllBoards();
                        if (allBoards.length > 0) {
                            const mostRecent = allBoards.reduce((prev, curr) => {
                                const prevTime = prev.lastAccessed || prev.updatedAt || prev.createdAt || 0;
                                const currTime = curr.lastAccessed || curr.updatedAt || curr.createdAt || 0;
                                
                                // 🔥 FIX: Bei gleichen Timestamps → deterministischer Vergleich via ID!
                                if (currTime === prevTime) {
                                    // Lexikographischer Vergleich: kleinere ID = "neuer" (arbitrary but deterministic)
                                    return curr.id < prev.id ? curr : prev;
                                }
                                
                                return currTime > prevTime ? curr : prev;
                            });
                            console.log(`⚠️ Current board deleted, switching to most recent: ${mostRecent.name}`);
                            this.loadBoard(mostRecent.id, { skipLastAccessed: true });
                        }
                    }
                }
            }
        );
        this.settleDemoBoardAfterRelayLoad(relayBoards);
    }

    /**
     * After a logged-in user's boards were loaded from the relay: the demo board becomes the default first board
     * only when the relay has none of the user's boards. Boards found locally remove it (and switch to one). A relay
     * that was not reached (null) is not "empty": nothing is created, the normal empty state shows and the demo
     * board stays stored, so a later successful load decides. Relay boards that are all deleted are not "none":
     * nothing is created and the demo board goes.
     */
    private settleDemoBoardAfterRelayLoad(relayBoards: number | null): void {
        if (!this.getCurrentUserPubkey() || !BoardStorage.loadBoard('demo-board')) return;
        if (relayBoards === 0 || this.getAllBoards().length > 0) {
            this.migrateDemoBoardToRealBoard();
            return;
        }
        const onDemo = this.board.id === 'demo-board';
        if (relayBoards !== null) this.deleteDemoBoard();
        if (onDemo) {
            // loadFromStorage would pick the still stored demo board
            this.board = relayBoards === null ? this.createWelcomePlaceholder() : this.loadFromStorage();
            this._columnOrder = this.board.columns.map(c => c.id);
        }
        this.updateTrigger++;
    }

    private async loadCardsFromNostr(board: Board): Promise<void> {
        const targetBoardId = board.id;

        const cardLoad = await this.nostrIntegration.loadCardsForBoard(board, (cardProps: any) => {
            // Tracker cards of other kinds than a git issue stay skipped
            if (cardProps.isTracker && !cardProps.tracked) return false;

            try {
                // ⚠️ Wichtig: Card-Loads können asynchron eintreffen.
                // Wenn der User inzwischen das Board gewechselt hat, dürfen wir NICHT in this.board schreiben.
                if (this.board.id !== targetBoardId) {
                    this.upsertCardToBackgroundBoard(targetBoardId, cardProps);
                    return false;
                }

                if (cardProps.archived) {
                    BoardOperations.applyCardTombstone(this.board, cardProps);
                    return false;
                }

                cardProps.columnId = this.board.resolveColumn(cardProps).id;

                // Card via Secondary Action upserten (inkl. Preserve-Comments + Rank + LWW in BoardOperations)
                // true = the card is on this.board (rejected e.g. when tombstoned locally)
                return BoardOperations.upsertCardFromNostr(this.board, cardProps);
            } catch (error) {
                console.error(`❌ Error loading card from Nostr:`, error);
                return false;
            }
        });

        // ⚡ CRITICAL: Finale Sortierung nach rank pro Spalte.
        // Auch wenn loadCardsForBoard die Cards sortiert liefert, kann die
        // splice-Logik in upsertCardFromNostr bei Rank-Lücken oder Duplikaten
        // zu falscher Reihenfolge führen. Daher als Safety-Net nochmal sortieren.
        if (this.board.id === targetBoardId) {
            for (const col of this.board.columns) {
                col.cards.sort((a: any, b: any) => {
                    const rankA = a.rank ?? Number.MAX_SAFE_INTEGER;
                    const rankB = b.rank ?? Number.MAX_SAFE_INTEGER;
                    return rankA - rankB;
                });
            }
        }

        // Nach dem Laden aller Cards: UI aktualisieren (OHNE Nostr-Publishing!)
        // 🔴 Wichtig: Nur wenn wir noch auf dem selben Board sind.
        if (this.board.id === targetBoardId) {
            this.triggerUpdate({ publish: false });
            console.log('✅ Alle Cards vom Relay geladen und synchronisiert');
            void this.refreshTrackedCards();
            // The board flag is consumed here, so only the load that fetched the board event sees it
            const legacyBoard = this.nostrIntegration.legacyBoardIds.delete(targetBoardId);
            if (legacyBoard || cardLoad.legacyCardIds.length > 0) this.migrateLegacyBoard(legacyBoard, cardLoad.legacyCardIds);
        } else {
            console.log('ℹ️ Cards geladen, aber Board wurde gewechselt - kein UI-Update für altes Board');
        }
    }

    /**
     * Owner migration (spec "Migration"): republish the board event if it is legacy, and only the cards
     * whose winning version is legacy. Runs once per active-board load, after the card load; idempotent
     * because the next load's fold sees v2.
     */
    private migrateLegacyBoard(legacyBoard: boolean, legacyCardIds: string[]): void {
        const me = authStore.getPubkey();
        if (!me || this.board.author !== me) return;
        if (!PermissionChecks.canPublishBoard(this.getCurrentUserRole(), this.board.id)) return;
        // Local-only (no target relays): publishing is a no-op, so a bump would only churn edit times on every load
        if (relaysFor(this.board).length === 0) return;

        // Renamed duplicates change the board and republish those columns' cards themselves
        const renamed = this.dedupeColumnNames();
        const cards = legacyCardIds
            .map(id => this.board.findCardAndColumn(id)?.card)
            .filter((c): c is NonNullable<typeof c> => !!c);
        // Fresh ts: the v2 version must win the fold against every legacy version, incl. a maintainer's.
        // Known limit: a maintainer's legacy ts ahead of the owner's clock keeps winning until the clock passes it.
        for (const card of cards) card.update({});
        this.triggerUpdate({ publish: false });

        console.log(`🔁 Migrating board ${this.board.id} to NIP-100 v2 (board: ${legacyBoard || renamed}, ${cards.length} cards)`);
        if (legacyBoard || renamed) this.publishBoardIfOwner();
        if (cards.length > 0) void this.publishCardsBatch(cards.map(c => c.id));
    }

    /**
     * ⚡ EVENT-DRIVEN ARCHITECTURE v2.0
     * Subscribed zu Nostr-Updates (Board, Card, Deletion)
     * 
     * Nutzt die neuen Secondary Actions:
     * - upsertCardFromNostr()
     * - deleteCardFromNostr()
     * - upsertBoardFromNostr()
     */
    public subscribeToNostrUpdates(): void {
        console.log('[BoardStore] 🛰️ Subscribing to Nostr updates (Event-Driven v2.0)');
        
        // ⚡ NEU: Store-Referenz statt Callbacks!
        this.nostrIntegration.subscribeToUpdates(this.board, this);
    }

    // Alias-Methoden für Backward-Kompatibilität
    public async loadBoardsFromNostrForCurrentUser(): Promise<void> {
        await this.loadBoardsFromNostr();
    }

    public subscribeToBoardUpdatesForCurrentUser(): void {
        this.subscribeToNostrUpdates();
    }

    public getCurrentBoardId(): string {
        return this.board.id;
    }

    /**
     * Erzwingt ein Neuladen des aktuell aktiven Boards aus Nostr.
     *
     * Verhalten:
     * - Guard: Nostr muss initialisiert sein (`nostrReady`), und es muss mindestens ein Relay verbunden sein.
     * - Löscht optional den lokalen Cache-Eintrag (`kanban-{boardId}`), damit kein stale localStorage-Stand geladen wird.
     * - Lädt anschließend Boards/Board erneut aus Nostr.
     *
     * Hinweis: Diese Methode ist bewusst Store-zentriert (kein localStorage-Hack in der UI).
     */
    public async forceReloadCurrentBoardFromNostr(options?: {
        clearLocalCache?: boolean;
    }): Promise<void> {
        if (!this.nostrReady) {
            throw new Error('Nostr ist noch nicht initialisiert');
        }

        const boardId = this.board.id;
        const clearLocalCache = options?.clearLocalCache ?? true;

        // Guard: NostrIntegration muss initialisiert sein
        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr ist nicht verfügbar');
        }

        // Guard: Relays konfiguriert (der applesauce-Pool verbindet lazy, daher kein Verbindungszaehler)
        if (defaultRelays().length === 0) {
            throw new Error('Keine Relay-Verbindung verfügbar');
        }

        const storageKey = `kanban-${boardId}`;
        const hasLocalStorage = (() => {
            try {
                return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function';
            } catch {
                return false;
            }
        })();

        const backupJson = hasLocalStorage ? localStorage.getItem(storageKey) : null;

        if (clearLocalCache && hasLocalStorage) {
            localStorage.removeItem(storageKey);
        }

        try {
            // Boards/Board aus Nostr (re-)laden
            await this.loadBoardsFromNostr();

            // Sicherstellen, dass das aktuelle Board erneut geladen wird
            const ok = this.loadBoard(boardId, { skipLastAccessed: true });
            if (!ok) {
                // Shared Boards können nach Cache-Clear erst asynchron via Nostr rekonstruiert werden.
                // In diesem Fall blockieren wir hier deterministisch, statt sofort zu throwen.
                const isShared = this.cachedSharedBoards.some(b => b.id === boardId);
                if (isShared) {
                    const reconstructed = await this.reconstructSharedBoard(boardId);
                    const okAfter = reconstructed && this.loadBoard(boardId, { skipLastAccessed: true });
                    if (!okAfter) {
                        throw new Error('Board konnte nicht aus Nostr geladen werden');
                    }
                } else {
                    throw new Error('Board konnte nicht aus Nostr geladen werden');
                }
            }
        } catch (error) {
            // Fallback: lokalen Cache wiederherstellen, um Datenverlust zu vermeiden
            if (backupJson && hasLocalStorage) {
                localStorage.setItem(storageKey, backupJson);
                this.loadBoard(boardId, { skipLastAccessed: true });
            }
            throw error;
        }
    }

    public findColumn(columnId: string) {
        return this.board.findColumn(columnId);
    }

    // Weitere Backward-Kompatibilität-Methoden
    public addColumn(props: { name: string; color?: string }) {
        const columnId = this.createColumn(props.name, props.color);
        return this.board.findColumn(columnId);
    }

    public addCard(columnId: string, props: Partial<CardProps>): string {
        return this.createCard(columnId, props.heading || 'Neue Karte', props.content);
    }

    public deleteColumnWithCards(columnId: string): void {
        this.deleteColumn(columnId);
    }

    public upsertCard(columnId: string, props: Partial<CardProps> & { heading: string }): string {
        const result = this.board.findCardAndColumn(props.id || '');
        if (result) {
            // Update existing card
            this.editCard(result.card.id, props);
            return result.card.id;
        } else {
            // Create new card
            return this.createCard(columnId, props.heading, props.content);
        }
    }

    public findCardAndColumn(cardId: string) {
        return this.board.findCardAndColumn(cardId);
    }

    public updateCard(cardId: string, updates: Partial<CardProps>): void {
        this.editCard(cardId, updates);
    }

    public removeCard(cardId: string): void {
        this.deleteCard(cardId);
    }

    public filterBoards(query: string): Array<{id: string; name: string; description?: string; createdAt: number; updatedAt?: number; lastAccessed?: number; hasUnseenChanges?: boolean; author?: string}> {
        // ✅ BENUTZER-BASIERTE FILTERUNG: getAllBoards() liefert bereits gefilterte Boards
        const userBoards = this.getAllBoards();
        
        // ✅ 1. FILTER by search query
        const filtered = query 
            ? userBoards.filter(board => {
                const lowerQuery = query.toLowerCase();
                return board.name.toLowerCase().includes(lowerQuery) ||
                    (board.description && board.description.toLowerCase().includes(lowerQuery));
            })
            : userBoards;
        
        // ✅ 2. LIMIT to maxBoardsInSidebar (unless searching)
        // User said: "alle durchsuchbar" - so no limit when query exists
        if (!query) {
            const maxBoards = settingsStore.settings.maxBoardsInSidebar || 10;
            return filtered.slice(0, maxBoards);
        }
        
        return filtered;
    }

    /**
     * ✅ NEUE METHODE: Geteilte Boards filtern (wo User Maintainer oder Follower ist)
     * 
     * Diese Methode lädt Boards aus Nostr Events, bei denen der aktuelle Nutzer
     * als Maintainer (p-tag) oder Follower (NIP-51 Follow Set) hinzugefügt wurde.
     */
    public filterSharedBoards(query: string): Array<{id: string; name: string; description?: string; createdAt: number; updatedAt?: number; lastAccessed?: number; hasUnseenChanges?: boolean; isShared: boolean; userRole: string; author?: string}> {
        // ⚡ KRITISCH: updateTrigger lesen für Reaktivität!
        this.updateTrigger;
        
        const currentUserPubkey = this.getCurrentUserPubkey();
        if (!currentUserPubkey) {
            return []; // Anonyme Nutzer haben keine geteilten Boards
        }
        
        // Verwende gecachte geteilte Boards, aber filtere defensiv:
        // - Tombstones (Owner-Delete) dürfen nie wieder sichtbar werden
        // - Hidden Boards (Leave/Unfollow) dürfen nicht zurückkommen
        // - Self-owned Boards dürfen nicht als "shared" in der Liste auftauchen
        const sharedBoards = this.visibleSharedBoards(currentUserPubkey)
            .filter(b => BoardSharingOperations.isBoardAccepted(b.id, b.author));
        
        // ⚠️ FIXED: Do NOT trigger async loading here!
        // This causes state_unsafe_mutation when called from $derived
        // Use triggerLoadSharedBoards() from component's $effect instead
        
        // ✅ FILTER by search query
        const filtered = query 
            ? sharedBoards.filter(board => {
                const lowerQuery = query.toLowerCase();
                return board.name.toLowerCase().includes(lowerQuery) ||
                    (board.description && board.description.toLowerCase().includes(lowerQuery));
            })
            : sharedBoards;
        
        return filtered;
    }

    private visibleSharedBoards(currentUserPubkey: string) {
        return this.cachedSharedBoards
            .filter(b => !isBoardTombstoned(b.id))
            .filter(b => !BoardSharingOperations.isBoardHidden(b.id, b.author))
            .filter(b => b.author !== currentUserPubkey);
    }

    /** Invitations: boards shared with the user by an owner they have not accepted a board from yet. Newest first. */
    public pendingSharedBoards() {
        this.updateTrigger;
        const currentUserPubkey = this.getCurrentUserPubkey();
        if (!currentUserPubkey) return [];
        return this.visibleSharedBoards(currentUserPubkey)
            .filter(b => !BoardSharingOperations.isBoardAccepted(b.id, b.author))
            .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
    }

    public acceptSharedBoard(boardId: string): void {
        const board = this.cachedSharedBoards.find(b => b.id === boardId);
        if (!board) return;
        BoardSharingOperations.acceptBoard(board.id, board.author);
        this.triggerUpdate({ publish: false });
    }

    public async declineSharedBoard(boardId: string): Promise<void> {
        const board = this.cachedSharedBoards.find(b => b.id === boardId);
        if (!board) return;
        this.cachedSharedBoards = this.cachedSharedBoards.filter(b => b.id !== boardId);
        this.triggerUpdate({ publish: false });
        await BoardSharingOperations.declineBoard(board.id, board.author);
    }

    /**
     * Trigger loading of shared boards (safe to call from $effect)
     * This is a separate method to avoid state mutations in $derived context
     */
    public triggerLoadSharedBoards(): void {
        const currentUserPubkey = this.getCurrentUserPubkey();
        if (!currentUserPubkey) {
            return;
        }
        // Fire-and-forget async loading
        this.loadSharedBoardsAsync(currentUserPubkey);
    }

    /**
     * ⭐ NEU (Board-Sharing v1): Direkter Handler für eingehende Shared Board Events
     * Wird von NostrIntegration.subscribeToUpdates(sharedSub) aufgerufen, wenn ein Board-Event
     * mit p-tag des aktuellen Nutzers eintrifft, dessen Author != aktueller Nutzer ist.
     * Fügt das Board, falls noch nicht vorhanden, zu cachedSharedBoards hinzu und triggert ein UI-Update.
     */
    public handleSharedBoardEvent(eventData: { id: string; name: string; description?: string; createdAt: number; updatedAt?: number; isShared: boolean; userRole: string; author?: string; accepted?: boolean }): void {
        // 🔒 Hard guards: niemals Boards re-injecten, die der User gelöscht/verlassen hat
        if (isBoardTombstoned(eventData.id)) {
            return;
        }

        if (BoardSharingOperations.isBoardHidden(eventData.id, eventData.author)) {
            return;
        }

        const currentUserPubkey = this.getCurrentUserPubkey();
        if (currentUserPubkey && eventData.author === currentUserPubkey) {
            // Eigene Boards dürfen nicht in den Shared-Cache gelangen (sonst Duplikate)
            return;
        }

        // the user opened this board themselves (share link): no invitation step
        if (eventData.accepted) BoardSharingOperations.acceptBoard(eventData.id, eventData.author);

        const exists = this.cachedSharedBoards.some(b => b.id === eventData.id);
        if (!exists) {
            this.cachedSharedBoards = [
                ...this.cachedSharedBoards,
                {
                    id: eventData.id,
                    name: eventData.name,
                    description: eventData.description,
                    createdAt: eventData.createdAt,
                    updatedAt: eventData.updatedAt,
                    lastAccessed: undefined,
                    hasUnseenChanges: false,
                    isShared: true,
                    userRole: eventData.userRole,
                    author: eventData.author
                }
            ];
            // Nur UI Refresh, kein Publish nötig
            this.triggerUpdate({ publish: false });
            console.log(`✨ Shared Board hinzugefügt (auto): ${eventData.name} (${eventData.id})`);
        }
    }

    /**
     * ✅ HELPER: Lädt geteilte Boards asynchron aus Nostr und triggert Update
     * 
     * WICHTIG: Merged mit existierendem Cache statt zu ersetzen!
     * Grund: Boards können via followerSub Events real-time hinzugefügt werden.
     * Wenn wir den Cache ersetzen, verlieren wir diese real-time Boards!
     */
    public async loadSharedBoardsAsync(currentUserPubkey: string): Promise<void> {
        try {
            console.log(`🔍 loadSharedBoardsAsync called with pubkey: ${currentUserPubkey.slice(0, 8)}...`);
            
            if (!this.nostrIntegration.ready) {
                console.warn('⚠️ Nostr nicht verfügbar für Shared Boards Loading');
                return;
            }

            // Verhindere mehrfaches gleichzeitiges Laden
            if (this.isLoadingSharedBoards) {
                console.log('⏸️ Bereits am Laden - überspringe');
                return;
            }
            this.isLoadingSharedBoards = true;

            console.log('📡 Starte Nostr Abfrage für geteilte Boards...');

            // 0️⃣ Cross-Device Leave: Sync Left-Boards Liste (NIP-51) → Hide Registry
            // Damit werden verlassene Boards schon beim Discovery/Load konsequent gefiltert.
            await BoardSharingOperations.syncLeftBoardsFromNostr(currentUserPubkey);
            // accepted on another device: no invitation step here
            await BoardSharingOperations.syncAcceptedBoardsFromNostr(currentUserPubkey);
            
            // 1️⃣ Lade Boards wo User in p-tags ist (OWNER/EDITOR)
            const sharedBoards = await BoardSharingOperations.loadSharedBoardsFromNostr(currentUserPubkey);
            console.log(`✅ p-tags Boards: ${sharedBoards.length}`);
            
            // 2️⃣ Lade Boards aus User's eigenem Follow-Set (VIEWER)
            const followedBoards = await BoardSharingOperations.loadFollowedBoardsFromNostr(currentUserPubkey);
            console.log(`✅ Follow-Set Boards: ${followedBoards.length}`);
            // the user's own follow list: followed means accepted
            for (const board of followedBoards) BoardSharingOperations.acceptBoard(board.id, board.author, false);

            // ⚠️ KRITISCH: Merge mit existierendem Cache, nicht ersetzen!
            // Sonst verlieren wir Boards, die via followerSub Events real-time hinzugefügt wurden
            const boardMap = new Map<string, typeof sharedBoards[0]>();
            
            // Existierende Boards zuerst (prioritär, da sie real-time sind)
            for (const board of this.cachedSharedBoards) {
                boardMap.set(board.id, board);
            }
            
            // Neue Boards aus Nostr hinzufügen (bei Duplikaten gewinnt Cache)
            for (const board of [...sharedBoards, ...followedBoards]) {
                if (!boardMap.has(board.id)) {
                    boardMap.set(board.id, board);
                }
            }
            
            this.cachedSharedBoards = Array.from(boardMap.values());
            
            if (sharedBoards.length > 0 || followedBoards.length > 0 || this.cachedSharedBoards.length > 0) {
                console.log(`📥 Geteilte Boards geladen: ${sharedBoards.length} (p-tags) + ${followedBoards.length} (Follow-Set) = ${this.cachedSharedBoards.length} total`);
                this.triggerUpdate({ publish: false }); // UI Update ohne Nostr Publishing
            }

        } catch (error) {
            console.error('❌ Fehler beim Laden geteilter Boards:', error);
        } finally {
            this.isLoadingSharedBoards = false;
        }
    }

    /**
     * ✅ NEUE METHODE: Verlässt ein geteiltes Board
     * 
     * @param boardId - Board ID
     */
    public async leaveBoard(boardId: string): Promise<void> {
        const currentUserPubkey = this.getCurrentUserPubkey();
        if (!currentUserPubkey) {
            throw new Error('Nutzer nicht authentifiziert');
        }
        
        try {
            const cached = this.cachedSharedBoards.find(b => b.id === boardId);
            await BoardSharingOperations.leaveBoard(boardId, currentUserPubkey, cached?.author);
            
            // Entferne Board aus dem Cache der geteilten Boards
            this.cachedSharedBoards = this.cachedSharedBoards.filter(b => b.id !== boardId);
            
            // Entferne auch aus localStorage falls vorhanden (sollte nicht der Fall sein für geteilte Boards)
            this.boardIds = this.boardIds.filter(id => id !== boardId);
            
            this.triggerUpdate({ publish: false });
            console.log(`✅ Board ${boardId} erfolgreich verlassen`);
            
        } catch (error) {
            console.error('❌ Fehler beim Verlassen des Boards:', error);
            throw error;
        }
    }

    /**
     * ⚡ REFRESH: Board IDs neu aus localStorage laden
     * 
     * Nützlich nach Filter-Fixes oder manuellen localStorage-Änderungen.
     * Ruft loadBoardIds() mit aktualisierter Filter-Logik auf.
     */
    public refreshBoardIds(): void {
        const oldCount = this.boardIds.length;
        this.boardIds = BoardStorage.loadBoardIds();
        const newCount = this.boardIds.length;
        
        console.log(`🔄 Board IDs refreshed: ${oldCount} → ${newCount}`);
        console.log(`   IDs: [${this.boardIds.slice(0, 5).join(', ')}${this.boardIds.length > 5 ? ', ...' : ''}]`);

        // ⚠️ KRITISCH: Refresh ist READ-ONLY.
        // NICHT triggerUpdate() aufrufen, weil das lastAccessedAt updated, speichert und ggf. publisht.
        // Das kann sonst Delete/Restore Feedback-Loops auslösen.
        this.updateTrigger++;
    }

    /**
     * 🧯 Recovery: setzt lokale Sichtbarkeits-Guards zurück.
     * - löscht Hidden/Leave Registry (Shared Boards)
     * - löscht Tombstone Registry (Deleted Boards)
     * - refreshed `boardIds` (aus localStorage-Keys)
     *
     * Hinweis: Das ist bewusst eine manuelle Recovery-Operation.
     */
    public resetBoardVisibilityGuards(): void {
        BoardSharingOperations.clearAllHiddenBoards();
        clearAllBoardTombstones();
        this.refreshBoardIds();
        this.triggerUpdate({ publish: false });
    }

    public updateCurrentBoardMeta(updates: { name?: string; description?: string; publishState?: 'private' | 'published'; tags?: string[]; ccLicense?: string; repos?: RepoLink[] }): void {
        // Permission Check: Kann Benutzer Board-Einstellungen ändern?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canEditBoardMeta(userRole, boardId)) {
            this.showPermissionDeniedToast(
                'Nur der Board-Besitzer kann Name, Beschreibung, Tags, Lizenz und Publish-Status ändern.',
                userRole
            );
            return; // Silently fail - Permission denied message already shown
        }
        
        BoardOperations.updateBoardMetadata(this.board, updates);
        if (updates.publishState !== undefined) {
            BoardOperations.setBoardPublishState(this.board, updates.publishState);
        }
        this.triggerUpdate({ publish: true });
        
        // ⚡ WICHTIG: Wenn Board auf "published" gesetzt wird, müssen alle Cards auch 
        // auf öffentlichen Relays publiziert werden, sonst wird das Board leer angezeigt!
        if (updates.publishState === 'published') {
            console.log('[BoardStore] 🔄 Board set to published via updateCurrentBoardMeta - triggering card publishing...');
            this.publishAllCardsToPublicRelaysAsync();
        }
    }

    public setPublishState(state: 'private' | 'published', { publish = true }: { publish?: boolean } = {}): void {
        // Permission Check: Kann Benutzer Board-Einstellungen ändern?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canEditBoardMeta(userRole, boardId)) {
            this.showPermissionDeniedToast(
                'Nur der Board-Besitzer kann den Publish-Status ändern.',
                userRole
            );
            return; // Silently fail - Permission denied message already shown
        }
        
        BoardOperations.setBoardPublishState(this.board, state);
        this.triggerUpdate({ publish });

        // ⚡ WICHTIG: Wenn Board auf "published" gesetzt wird, müssen alle Cards auch 
        // auf öffentlichen Relays publiziert werden, sonst wird das Board leer angezeigt!
        if (state === 'published') {
            console.log('[BoardStore] 🔄 Board set to published - triggering card publishing...');
            this.publishAllCardsToPublicRelaysAsync();
        }
    }

    /**
     * Publiziert alle Cards des aktuellen Boards auf öffentliche Relays.
     * Wird aufgerufen wenn ein Board auf "published" gesetzt wird.
     */
    private async publishAllCardsToPublicRelaysAsync(): Promise<void> {
        console.log('[BoardStore] 📤 publishAllCardsToPublicRelaysAsync() called');
        
        const cardCount = this.board.columns.reduce((sum, col) => sum + col.cards.length, 0);
        console.log(`[BoardStore] 📤 Board has ${cardCount} cards in ${this.board.columns.length} columns`);
        
        if (cardCount === 0) {
            console.log('[BoardStore] ℹ️ Board has no cards - skipping card publishing');
            return;
        }

        console.log(`[BoardStore] 📤 Publishing ${cardCount} cards to public relays...`);
        
        const publishedCount = await this.nostrIntegration.publishAllCardsToPublicRelays(this.board);
        
        console.log(`[BoardStore] 📤 publishAllCardsToPublicRelays returned: ${publishedCount}`);
        
        if (publishedCount > 0) {
            toast.success(`${publishedCount} Karten veröffentlicht`, {
                description: 'Alle Karten wurden auf öffentlichen Relays publiziert.',
                duration: 4000
            });
        }
    }

    public moveCard(cardId: string, fromColumnId: string, toColumnId: string): void {
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canMoveCard(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu verschieben.', userRole);
            return; // Silently fail - Permission denied message already shown
        }

        if (BoardOperations.moveCard(this.board, cardId, fromColumnId, toColumnId)) {
            // ⚡ Update lastAccessedAt damit Board in Liste nach oben rutscht
            this.board.updateLastAccessed();
            
            // Wir publishen den Move als Card-Event (30302). Board-Publish (30301) ist dafür nicht nötig.
            this.triggerUpdate();
            // ⚠️ CRITICAL: Position (column/rank) ist Teil des Card-Events (30302).
            // Wenn wir hier nur das Board publizieren, kann Reload/Remote-Sync die Move-Position verlieren.
            this.publishCardAsync(cardId);
        }
    }

    private async publishBoardAsync(): Promise<void> {
        // 🔒 Board-Events (Kind 30301) sind parametrized replaceable und werden unter der Signer-Pubkey adressiert.
        // Wenn ein Editor publisht, entsteht ein Fork-Board (30301:<editorPubkey>:<d>) und kann Maintainers/Meta „wegschreiben“.
        // Daher: Board-Publish nur als OWNER (oder Demo-Board).
        await this.publishBoardAndGetEventId();
    }

    /**
     * Publiziert das aktuelle Board zu Nostr und gibt die Event-ID zurück.
     * The one place the owner's board event is published: duplicate column names are made unique here.
     * @returns Event-ID des publizierten Events oder null bei Fehler
     */
    public async publishBoardAndGetEventId(opts?: { recovered?: boolean }): Promise<string | null> {
        if (!PermissionChecks.canPublishBoard(this.getCurrentUserRole(), this.board.id)) return null;
        this.dedupeColumnNames();
        return await this.nostrIntegration.publishBoard(this.board, opts);
    }

    /**
     * Pre-v2 boards may have duplicate column names, but the name is the cards' `s` key. Renames each
     * later duplicate (case-insensitive, trimmed) to "<Name> 2", "<Name> 3"… (first free) and republishes
     * the renamed columns' cards. Returns whether anything changed.
     */
    public dedupeColumnNames(): boolean {
        const key = (name: string) => name.trim().toLowerCase();
        // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch set, not UI state
        const taken = new Set(this.board.columns.map(c => key(c.name)));
        // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch set, not UI state
        const seen = new Set<string>();
        const renamed: Column[] = [];
        for (const column of this.board.columns) {
            if (!seen.has(key(column.name))) {
                seen.add(key(column.name));
                continue;
            }
            const base = column.name.trim();
            let n = 2;
            while (taken.has(key(`${base} ${n}`))) n++;
            column.update({ name: `${base} ${n}` });
            taken.add(key(column.name));
            seen.add(key(column.name));
            renamed.push(column);
        }
        if (renamed.length === 0) return false;
        for (const column of renamed) this.republishColumnCards(column);
        this.triggerUpdate({ publish: false });
        return true;
    }

    public publishBoardIfOwner(): void {
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canPublishBoard(userRole, boardId)) return;
        void this.publishBoardAsync();
    }

    private async publishCardAsync(cardId: string): Promise<void> {
        await this.nostrIntegration.publishCard(this.board, cardId);
    }

    private async publishCommentAsync(cardId: string, commentId: string): Promise<void> {
        await this.nostrIntegration.publishComment(this.board, cardId, commentId);
        // publishComment sets syncStatus on a plain comment object; re-render so the spinner resolves
        this.triggerUpdate();
    }

    // ============================================================================
    // CARD/COLUMN OPERATIONS (delegiert zu BoardOperations)
    // ============================================================================
    
    public createCard(columnId: string, name: string, description?: string, options?: { publish?: boolean }): string {
        // Permission Check: Kann Benutzer Karten erstellen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canCreateCard(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu erstellen.', userRole);
            return ''; // Silently fail - Permission denied message already shown
        }
        
        const { author, authorName } = this.getAuthorFields();
        const cardId = BoardOperations.createCard(
            this.board, 
            columnId, 
            name, 
            description, 
            author,
            authorName || undefined // ← NEU: Display name (null → undefined)
        );
        
        if (cardId) {
            // ⚡ Update lastAccessedAt damit Board in Liste nach oben rutscht
            this.board.updateLastAccessed();

            if (options?.publish === false) {
                this.triggerUpdate({ publish: false });
                return cardId;
            }
            
            this.triggerUpdate();
            this.publishCardAsync(cardId);
        }
        
        return cardId || '';
    }

    /** Places an issue on the board as a tracker card (same permission as creating a card); returns its id. */
    public placeIssue(issue: Issue, columnId: string, repo?: Repo): string {
        if (!PermissionChecks.canCreateCard(this.getCurrentUserRole(), this.board.id)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu erstellen.', this.getCurrentUserRole());
            return '';
        }
        const id = trackerCardId(this.board.id, issue.id);
        if (this.board.columns.some(c => c.cards.some(k => k.tracked?.eventId === issue.id))) return id;
        const column = this.board.findColumn(columnId);
        if (!column) return '';
        // a card deleted earlier carries the same id: lift the local tombstone, the new publish is newer than the relay one
        clearCardTombstone(this.board.id, id);
        const { author, authorName } = this.getAuthorFields();
        const relay = repo?.relays.find(r => !defaultRelays().includes(r));
        column.addCard({
            id, heading: issue.subject, content: issue.body, labels: issue.labels, author, authorName: authorName || undefined,
            tracked: { kind: issue.kind, eventId: issue.id, relay, repo: issue.repo, repoName: repo?.name, author: issue.pubkey, status: issue.status, assignees: issue.assignees, reviewers: issue.reviewers, maintainers: repo?.trusted }
        });
        this.board.updateLastAccessed();
        this.triggerUpdate();
        this.publishCardAsync(id);
        return id;
    }

    public editCard(cardId: string, updates: Partial<CardProps>): void {
        // Permission Check: Kann Benutzer Karten bearbeiten?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canEditCard(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu bearbeiten.', userRole);
            return; // Silently fail - Permission denied message already shown
        }
        
        if (BoardOperations.updateCard(this.board, cardId, updates)) {
            // ⚡ Update lastAccessedAt damit Board in Liste nach oben rutscht
            this.board.updateLastAccessed();
            
            this.triggerUpdate();
            this.publishCardAsync(cardId);
        }
    }

    private refreshRun = 0;
    private refreshRunOfCard = new Map<string, number>();

    /**
     * Re-reads the issue of every tracker card into its local copy. Local only: no publish, `updatedAt` stays.
     * One issue and one status query per relay hint; a later-started refresh of a card wins.
     */
    public async refreshTrackedCards(cardIds?: string[]): Promise<void> {
        const boardId = this.board.id;
        const run = ++this.refreshRun;
        const cards = this.board.columns.flatMap(c => c.cards).filter(c => c.tracked && (!cardIds || cardIds.includes(c.id)));
        const linked = issueInbox.repos;
        const repoCache = new Map<string, Promise<Repo | null>>();
        const idsByRelay = new Map<string, string[]>();
        for (const card of cards) {
            this.refreshRunOfCard.set(card.id, run);
            const relay = card.tracked!.relay ?? '';
            idsByRelay.set(relay, [...(idsByRelay.get(relay) ?? []), card.tracked!.eventId]);
        }
        const failed = new Set<string>(); // ids of groups whose query failed: their cards stay as they are
        const results = await Promise.all([...idsByRelay].map(([relay, ids]) =>
            loadIssuesById(ids, [...(relay ? [relay] : []), ...linked.flatMap(r => r.relays)], linked, repoCache)
                .catch(() => { ids.forEach(i => failed.add(i)); return new Map(); })
        ));
        const found = new Map(results.flatMap(r => [...r]));
        if (this.board.id !== boardId) return;
        let applied = false;
        for (const { id } of cards) {
            if (this.refreshRunOfCard.get(id) !== run) continue; // a later refresh of this card is under way or done
            this.refreshRunOfCard.delete(id);
            const card = this.board.findCardAndColumn(id)?.card; // may have been replaced while loading
            const tracked = card?.tracked;
            if (!card || !tracked) continue;
            if (failed.has(tracked.eventId)) continue;
            const hit = found.get(tracked.eventId);
            card.update(hit
                ? {
                    heading: hit.issue.subject,
                    content: hit.issue.body,
                    labels: hit.issue.labels,
                    tracked: {
                        ...tracked,
                        repo: hit.issue.repo || undefined,
                        repoName: hit.repo?.name,
                        author: hit.issue.pubkey,
                        status: hit.statusKnown ? hit.issue.status : tracked.status,
                        assignees: hit.statusKnown ? hit.issue.assignees : tracked.assignees,
                        reviewers: hit.statusKnown ? hit.issue.reviewers : tracked.reviewers,
                        maintainers: hit.repo?.trusted ?? tracked.maintainers,
                        links: hit.links ?? tracked.links,
                        unreachable: false,
                    },
                    updatedAt: card.updatedAt
                }
                : { tracked: { ...tracked, unreachable: true }, updatedAt: card.updatedAt });
            applied = true;
        }
        if (applied) this.triggerUpdate({ publish: false });
    }

    /**
     * Sets the full assignee or reviewer list of a tracker card's issue/PR (kind 1985 role event, wiki `edufeed-git-assignees-reviewers`).
     * Assignees: repo maintainers only. Reviewers: PRs and patches only, maintainers or the author. The card copy changes once a relay accepted the event.
     */
    public async setTrackedRole(cardId: string, role: Role, pubkeys: string[]): Promise<void> {
        const tracked = this.board.findCardAndColumn(cardId)?.card.tracked;
        if (!tracked?.repo || (role === 'reviewer' && tracked.kind === ISSUE)) return;
        const me = authStore.getPubkey();
        // fresh announcement: the maintainer list may have changed since the card was read
        const repo = await loadRepo({ coord: tracked.repo, ...(tracked.relay ? { relay: tracked.relay } : {}) }).catch(() => null);
        if (!repo) {
            toast.error('Repository nicht erreichbar, Änderung nicht gesendet.');
            return;
        }
        const allowed = !!me && (repo.trusted.includes(me) || (role === 'reviewer' && me === tracked.author));
        if (!allowed) {
            toast.error(role === 'reviewer' ? 'Nur Maintainer oder der Autor können Reviewer setzen.' : 'Nur Maintainer des Repositorys können zuweisen.');
            return;
        }
        try {
            await publishRole(tracked.eventId, role, repo, pubkeys);
        } catch {
            toast.error('Änderung konnte nicht gesendet werden.');
            return;
        }
        const card = this.board.findCardAndColumn(cardId)?.card;
        if (!card?.tracked) return;
        const list = role === 'reviewer' ? { reviewers: pubkeys } : { assignees: pubkeys };
        card.update({ tracked: { ...card.tracked, ...list, maintainers: repo.trusted }, updatedAt: card.updatedAt });
        this.triggerUpdate({ publish: false });
    }

    /**
     * 🔄 Dupliziert eine Karte innerhalb derselben Spalte
     * @param cardId Card ID to duplicate
     * @returns Card ID of the newly created card
     */
    public duplicateCard(cardId: string): string {
        const result = this.board.findCardAndColumn(cardId);
        if (!result) {
            console.error('❌ Card not found:', cardId);
            toast.error('Karte nicht gefunden');
            return '';
        }
        
        const { card, column } = result;
        if (card.tracked) return ''; // its text belongs to a third-party issue
        const { author, authorName } = this.getAuthorFields();
        
        // Create duplicate with "Kopie" prefix
        const duplicatedCard = column.addCard({
            heading: `Kopie von ${card.heading}`,
            content: card.content,
            color: card.color,
            labels: [...(card.labels || [])],
            links: card.links?.map(link => ({ ...link })) || [],
            image: card.image,
            author,
            authorName: authorName || undefined,
            publishState: card.publishState
            // Don't copy comments and attendees
        });
        
        if (duplicatedCard) {
            this.board.updateLastAccessed();
            this.triggerUpdate();
            this.publishCardAsync(duplicatedCard.id);
            
            toast.success('Karte erfolgreich dupliziert');
            return duplicatedCard.id;
        }
        
        return '';
    }
    
    public async deleteCard(cardId: string): Promise<void> {
        // Permission Check: Kann Benutzer Karten löschen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canDeleteCard(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu löschen.', userRole);
            return; // Silently fail - Permission denied message already shown
        }

        const result = this.board.findCardAndColumn(cardId);
        if (!result) return;
        const { card } = result;
        // own comments are deleted via kind 5 (comment events are the signer's own); the card itself never gets a kind 5
        const isMine = !!card.author && card.author === this.getCurrentUserPubkey();

        // Tombstone: republish as ["archived","1"] with a fresh ts so it wins LWW for every author's version.
        // publishCard reads the card now; a publish deferred to the next second falls back to this card after the delete below.
        card.update({});
        const tombstone = this.nostrIntegration.publishCard(this.board, cardId, { archived: true });

        // Lösche Card lokal; eigene Kommentare auf Nostr
        const success = await BoardOperations.deleteCard(
            this.board,
            cardId,
            isMine ? this.nostrIntegration : undefined
        );

        if (success) {
            // ⚡ Update lastAccessedAt damit Board in Liste nach oben rutscht
            this.board.updateLastAccessed();
            tombstoneCard(this.board.id, cardId);
            this.triggerUpdate();
        }
        // only now wait for the (possibly deferred) publish: a live remote version must not re-add the card meanwhile
        await tombstone;
    }

    public createColumn(name: string, color?: string, options?: { publish?: boolean }): string {
        // Permission Check: Kann Benutzer Spalten erstellen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canCreateColumn(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Spalten zu erstellen.', userRole);
            return ''; // Silently fail - Permission denied message already shown
        }
        name = name.trim();
        this.assertUniqueColumnName(name);
        
        const columnId = BoardOperations.createColumn(this.board, name, color);
        
        if (columnId) {
            this._columnOrder = [...this._columnOrder, columnId];
            if (options?.publish === false) {
                this.triggerUpdate({ publish: false });
                return columnId;
            }

            this.triggerUpdate({ publish: true });
        }
        
        return columnId || '';
    }

    public updateColumn(columnId: string, updates: Partial<ColumnProps>): void {
        // Permission Check: Kann Benutzer Spalten bearbeiten?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canEditColumn(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Spalten zu bearbeiten.', userRole);
            return; // Silently fail - Permission denied message already shown
        }
        if (typeof updates.name === 'string') {
            updates = { ...updates, name: updates.name.trim() };
            this.assertUniqueColumnName(updates.name!, columnId);
        }
        const oldName = this.board.findColumn(columnId)?.name;
        
        if (BoardOperations.updateColumn(this.board, columnId, updates)) {
            const column = this.board.findColumn(columnId);
            if (column && column.name !== oldName) this.republishColumnCards(column);
            this.triggerUpdate({ publish: true });
        }
    }

    /**
     * Cards carry the column NAME in `s`, so a rename must republish them. Fresh ts first: same
     * created_at with a new id loses the relay tie half the time and ties a maintainer's edit in the fold.
     */
    private republishColumnCards(column: Column): void {
        if (column.cards.length === 0) return;
        for (const card of column.cards) card.update({});
        void this.publishCardsBatch(column.cards.map(c => c.id));
    }

    /** Column names are the cards' `s` key, so they must be unique (case-insensitive, trimmed). */
    private assertUniqueColumnName(name: string, exceptColumnId?: string): void {
        const key = name.trim().toLowerCase();
        if (this.board.columns.some(c => c.id !== exceptColumnId && c.name.trim().toLowerCase() === key)) {
            throw new Error('Column name already exists');
        }
    }

    public deleteColumn(columnId: string, options?: { publish?: boolean }): void {
        // Permission Check: Kann Benutzer Spalten löschen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canDeleteColumn(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Spalten zu löschen.', userRole);
            return; // Silently fail - Permission denied message already shown
        }
        
        if (BoardOperations.deleteColumn(this.board, columnId)) {
            this._columnOrder = this._columnOrder.filter(id => id !== columnId);
            if (options?.publish === false) {
                this.triggerUpdate({ publish: false });
                return;
            }

            this.triggerUpdate({ publish: true });
        }
    }

    public async publishCardsBatch(cardIds: string[]): Promise<void> {
        if (!Array.isArray(cardIds) || cardIds.length === 0) return;

        for (const cardId of cardIds) {
            await this.publishCardAsync(cardId);
        }
    }

    public reorderColumns(columnIds: string[]): void {
        // Permission Check: Kann Benutzer Spalten-Reihenfolge ändern?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canEditColumn(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Spalten zu bearbeiten.', userRole);
            return; // Silently fail - Permission denied message already shown
        }

        // No-op guard: Verhindert sichtbares "Re-sort"/Re-render, wenn die Reihenfolge identisch ist.
        // (Wichtig bei Board-Load + Subscriptions: der Patch kann die gleiche Order erneut liefern.)
        if (
            Array.isArray(columnIds) &&
            columnIds.length === this._columnOrder.length &&
            this._columnOrder.every((v, i) => v === columnIds[i])
        ) {
            return;
        }
        
        this._columnOrder = columnIds;
        BoardOperations.reorderColumns(this.board, columnIds);
        this.triggerUpdate({ publish: true });
    }

    private syncPublishTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingSyncColumnOrderPublish = false;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- interne Publish-Buchhaltung, nicht UI-State
    private pendingSyncMovedCardIds = new Set<string>();
    private lastDnDSyncAbortToastAt = 0;
    public dndSyncAbortToken = $state(0);
    // board id → raw `s` value → cards waiting for that column (in memory only)
    private pendingCardEventsByColumn = new Map<string, Map<string, CardProps[]>>();
    private demoBoardLoadInProgress = false; // Non-reactive flag (NOT $state!)

    private queuePendingCard(cardProps: CardProps): void {
        const columnId = (cardProps as any).columnId as string | undefined;
        if (!columnId) return;

        // The board comes from the event's `30301:<pubkey>:<boardId>` a tag
        const boardRef = (cardProps as any).boardRef as string | undefined;
        const boardId = boardRef?.split(':').slice(2).join(':') || this.board.id;
        let byColumn = this.pendingCardEventsByColumn.get(boardId);
        // eslint-disable-next-line svelte/prefer-svelte-reactivity -- interne Warteschlange, nicht UI-State
        if (!byColumn) this.pendingCardEventsByColumn.set(boardId, (byColumn = new Map()));
        const next = (byColumn.get(columnId) || []).filter(c => c.id !== cardProps.id);
        next.push(cardProps);
        byColumn.set(columnId, next);
    }

    private flushPendingCardsForColumn(columnId: string): boolean {
        // Queue keys are raw `s` values (column name, or legacy id)
        let didFlush = false;
        const byColumn = this.pendingCardEventsByColumn.get(this.board.id);
        if (!byColumn) return false;
        for (const [key, pending] of byColumn) {
            if (this.board.findColumnByStatus(key)?.id !== columnId) continue;
            for (const cardProps of pending) {
                BoardOperations.upsertCardFromNostr(this.board, { ...cardProps, columnId });
            }
            byColumn.delete(key);
            didFlush = didFlush || pending.length > 0;
        }
        return didFlush;
    }

    private flushAllPendingCardsForExistingColumns(): boolean {
        let didFlush = false;
        for (const col of this.board.columns) {
            didFlush = this.flushPendingCardsForColumn(col.id) || didFlush;
        }
        return didFlush;
    }

    public syncBoardState(uiColumns: UIColumn[]): boolean {
        // Permission Check: Kann Benutzer Karten verschieben?
        // (syncBoardState wird hauptsächlich für DnD verwendet)
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canMoveCard(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu verschieben.', userRole);
            return false;
        }

        // Column order lives in the owner's board event: for a non-owner keep the store's order (a stale
        // on-screen order must not drop the card move) and sync only the card positions
        if (!PermissionChecks.canPublishBoard(userRole, boardId)) {
            // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokale Lookup-Tabelle, kein UI-State
            const pos = new Map(this._columnOrder.map((id, i) => [id, i]));
            const rank = (id: string) => pos.get(id) ?? Number.MAX_SAFE_INTEGER;
            uiColumns = [...uiColumns].sort((a, b) => rank(a.id) - rank(b.id));
        }

        // Sofort anwenden: Folge-Moves (z.B. Tastatur) lesen sonst einen veralteten uiData-Stand.
        const prevColumnOrder = [...this._columnOrder];
        let result: { newColumnOrder: string[]; movedCardIds: string[] };
        try {
            result = BoardOperations.syncBoardState(this.board, this._columnOrder, uiColumns, { strategy: 'hard-fail' });
        } catch (error) {
            console.error('❌ Sync failed:', error);
            this.dndSyncAbortToken++;
            const now = Date.now();
            if (now - this.lastDnDSyncAbortToastAt > 2000) {
                toast.error('Synchronisierung fehlgeschlagen', {
                    description: 'Die Änderungen konnten nicht gespeichert werden.'
                });
                this.lastDnDSyncAbortToastAt = now;
            }
            return false;
        }

        const { newColumnOrder, movedCardIds } = result;
        this._columnOrder = newColumnOrder;
        if (
            prevColumnOrder.length !== newColumnOrder.length ||
            prevColumnOrder.some((v, i) => v !== newColumnOrder[i])
        ) {
            this.pendingSyncColumnOrderPublish = true;
        }
        for (const cardId of movedCardIds) this.pendingSyncMovedCardIds.add(cardId);
        this.triggerUpdate();

        // Nur das Publishing wird gebündelt (schnelle Folge-Moves → ein Publish pro Karte)
        if (this.syncPublishTimer) clearTimeout(this.syncPublishTimer);
        this.syncPublishTimer = setTimeout(() => {
            this.syncPublishTimer = null;
            void this.flushSyncPublish();
        }, 600);

        return true;
    }

    private async flushSyncPublish(): Promise<void> {
        const publishOrder = this.pendingSyncColumnOrderPublish;
        const cardIds = [...this.pendingSyncMovedCardIds];
        this.pendingSyncColumnOrderPublish = false;
        this.pendingSyncMovedCardIds.clear();

        // Sequentiell publishen um Race Conditions zu vermeiden; 30301 nur bei geänderter Spalten-Reihenfolge
        if (publishOrder) await this.publishBoardAsync();
        for (const cardId of cardIds) {
            // Karte kann inzwischen gelöscht oder das Board gewechselt worden sein
            if (this.board.findCardAndColumn(cardId)) await this.publishCardAsync(cardId);
        }
    }

    public async addComment(cardId: string, text: string, authorOverride?: string): Promise<void> {
        // Permission Check: Kann Benutzer Kommentare hinzufügen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canAddComment(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Kommentare hinzuzufügen.', userRole);
            return; // Silently fail - Permission denied message already shown
        }
        
        // ⚡ NEW: Get both author fields
        const { author: defaultAuthor, authorName } = this.getAuthorFields();
        const author = authorOverride || defaultAuthor;
        
        // ⚡ NEW: Pass authorName to BoardOperations
        const commentId = BoardOperations.addComment(
            this.board, 
            cardId, 
            text, 
            author,
            authorOverride ? undefined : (authorName || undefined) // ← NEU: Nur wenn kein Override
        );
        
        if (commentId) {
            // ⚡ Update lastAccessedAt damit Board in Liste nach oben rutscht
            this.board.updateLastAccessed();
            
            this.triggerUpdate();
            await this.publishCommentAsync(cardId, commentId);
        }
    }

    public deleteComment(cardId: string, commentId: string): void {
        // Permission Check: Kann Benutzer Kommentare löschen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canDeleteComment(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Kommentare zu löschen.', userRole);
            return; // Silently fail - Permission denied message already shown
        }
        
        const card = this.board.findCardAndColumn(cardId)?.card;
        const comment = card?.comments.find(c => c.id === commentId);
        if (BoardOperations.deleteComment(this.board, cardId, commentId)) {
            this.triggerUpdate();
            this.publishCardAsync(cardId);
            // Kind-5 nur fuer eigene, publizierte Kommentare (NIP-09: nur der Autor darf loeschen)
            if (card && comment?.eventId && comment.author === authStore.getPubkey()) {
                void this.nostrIntegration?.deleteComment(comment, card);
            }
        }
    }

    /** UI neu berechnen und speichern, ohne zu publizieren (fuer Aenderungen, die von Relays kamen) */
    public applyRemoteChange(): void {
        this.triggerUpdate({ publish: false });
    }

    /**
     * Loads comments for a specific card from Nostr relays
     * Fetches Kind 1 events and merges with local comments
     * 
     * @param cardId - ID of the card to load comments for
     * 
     * @example
     * ```typescript
     * await boardStore.loadComments('card-123');
     * // Fetches all remote comments, merges with local, persists to storage
     * ```
     */
    public async loadComments(cardId: string): Promise<void> {
        if (!this.nostrIntegration) {
            console.warn('[BoardStore] loadComments: Nostr integration not available');
            return;
        }

        await this.nostrIntegration.loadComments(this.board, cardId);
        
        // Trigger UI update after comments are loaded (WITHOUT Nostr publish)
        // Reason: Loading comments doesn't change board structure, only card data
        this.triggerUpdate({ publish: false });
    }

    /**
     * ⚡ Phase 3B: Subscribes to live comment updates for a specific card
     * 
     * Creates a persistent subscription for all Kind 1 events targeting this card.
     * New comments will be automatically merged with existing ones and trigger UI updates.
     * 
     * **WICHTIG:** Cleanup-Funktion MUSS aufgerufen werden (z.B. in onDestroy)!
     * 
     * @param cardId - ID of the card to subscribe to
     * @returns Cleanup function to stop the subscription
     * 
     * @example
     * ```typescript
     * // In CardDetailsDialog.svelte:
     * let unsubscribe: () => void;
     * 
     * onMount(() => {
     *     unsubscribe = boardStore.subscribeToComments(card.id);
     * });
     * 
     * onDestroy(() => {
     *     unsubscribe?.();
     * });
     * ```
     */
    public subscribeToComments(cardId: string): () => void {
        if (!this.nostrIntegration) {
            console.warn('[BoardStore] subscribeToComments: Nostr integration not available');
            return () => {}; // Return no-op cleanup function
        }

        return this.nostrIntegration.subscribeToComments(
            this.board,
            cardId,
            () => this.triggerUpdate({ publish: false }) // Callback for UI updates (WITHOUT Nostr publish - comment already on relay)
        );
    }

    /**
     * Subscribes to live comment updates for ALL cards in the current board.
     *
     * This matches the common expectation that comments sync in the background,
     * not only when a card dialog is opened.
     *
     * Returns a cleanup function that stops all per-card subscriptions created by this call.
     */
    public subscribeToAllComments(): () => void {
        const board = this.board;
        if (!board) {
            console.warn('[BoardStore] subscribeToAllComments: No board loaded');
            return () => {};
        }

        const unsubscribers: Array<() => void> = [];
        for (const column of board.columns || []) {
            for (const card of column.cards || []) {
                unsubscribers.push(this.subscribeToComments(card.id));
            }
        }

        return () => {
            for (const unsub of unsubscribers) {
                try {
                    unsub();
                } catch {
                    // ignore
                }
            }
        };
    }

    /**
     * 🚀 Phase 4B: Load comments for ALL cards in the current board
     * 
     * Batch-loads comments from Nostr relays for all cards in parallel.
     * This provides a much better UX than loading comments individually per card.
     * 
     * **Performance:** Uses Promise.all() for parallel fetching
     * **Cache:** Results are persisted to localStorage via loadComments()
     * **UI:** Triggers update after all comments are loaded
     * 
     * @example
     * ```typescript
     * // In Board.svelte onMount:
     * onMount(async () => {
     *     await boardStore.loadBoard(boardId);
     *     await boardStore.loadAllComments(); // ← AUTO-LOAD!
     * });
     * ```
     */
    public async loadAllComments(): Promise<void> {
        const board = this.board;
        if (!board) {
            console.warn('[BoardStore] loadAllComments: No board loaded');
            return;
        }
        
        console.log('📥 Batch-loading comments for all cards in board...');
        
        // Collect all card IDs from all columns
        const cardIds: string[] = [];
        for (const column of board.columns) {
            for (const card of column.cards) {
                cardIds.push(card.id);
            }
        }
        
        if (cardIds.length === 0) {
            console.log('ℹ️ No cards in board, skipping comment load');
            return;
        }
        
        // console.log(`📋 Found ${cardIds.length} cards, loading comments...`);
        
        // Batch load all comments in parallel
        const startTime = performance.now();
        
        try {
            await Promise.all(
                cardIds.map(cardId => this.loadComments(cardId))
            );
            
            const duration = (performance.now() - startTime).toFixed(0);
            // console.log(`✅ Loaded comments for ${cardIds.length} cards in ${duration}ms`);
        } catch (error) {
            console.error('❌ Error batch-loading comments:', error);
        }
        
        // ⚡ OPTIMIZATION: Trigger UI update WITHOUT publishing to Nostr
        // Reason: Loading comments doesn't change the board structure itself
        // Only cards were updated with comments from Nostr
        this.triggerUpdate({ publish: false }); // ← Skip publish!
    }

    // ============================================================================
    // EXPORT/IMPORT (delegiert zu ExportImport)
    // ============================================================================
    
    public exportBoardAsJson(includeMetadata = true): string {
        return ExportImport.exportBoardAsJson(this.board, includeMetadata);
    }

    public importBoardFromJson(jsonString: string, mode: 'merge' | 'new' | 'overwrite' = 'merge') {
        return ExportImport.importBoardFromJson(jsonString, mode);
    }

    public saveImportedBoard(board: Board, overwriteExisting = false): string {
        // ⚡ FIX: Duplikate vermeiden mit Set
        if (overwriteExisting) {
            if (!this.boardIds.includes(board.id)) {
                this.boardIds = [...this.boardIds, board.id];
            }
        } else {
            if (!this.boardIds.includes(board.id)) {
                this.boardIds = [...this.boardIds, board.id];
            }
        }

        // saveBoard() überspringt tombstoned Boards → Re-Import eines gelöschten Boards erst freigeben
        clearBoardTombstone(board.id);
        BoardStorage.saveBoard(board);

        this.board = board;
        this._columnOrder = board.columns.map(c => c.id);
        this.triggerUpdate({ publish: true });

        console.log(`✅ Importiertes Board gespeichert: ${board.name}`);
        return board.id;
    }

    public restoreAllBoardsFromBackup(jsonString: string) {
        const result = ExportImport.restoreAllBoardsFromBackup(jsonString);
        
        if (result.success && result.boards.length > 0) {
            // ExportImport schreibt die Daten bereits; Tombstones blockieren aber Laden/Speichern → freigeben
            for (const board of result.boards) clearBoardTombstone(board.id);
            const newBoardIds = result.boards.map(b => b.id);
            this.boardIds = [...new Set([...this.boardIds, ...newBoardIds])];
            
            this.board = result.boards[0];
            this._columnOrder = this.board.columns.map(c => c.id);
            this.triggerUpdate({ publish: true });
        }
        
        return result;
    }

    /** Share-Link für das geöffnete Board (einziger Aufrufer ShareDialog übergibt dessen ID). */
    public async generateShareLink(boardIdOrMetadata?: string | boolean, includeMetadata = true) {
        const metadata = typeof boardIdOrMetadata === 'boolean' ? boardIdOrMetadata : includeMetadata;
        return ExportImport.generateShareLink(this.board, metadata);
    }

    /**
     * Publiziert einen Shortlink (Kind 30491) für das aktuelle Board.
     * Der Slug wird als d-Tag gespeichert und mappt auf den vollen naddr.
     *
     * @param slug - Das gewünschte Kürzel (z.B. "projekt-x")
     * @returns true wenn erfolgreich publiziert
     */
    public async publishShortlink(slug: string): Promise<boolean> {
        if (this.board.publishState === 'encrypted') return false; // a public link would name an unreadable board
        if (!this.nostrIntegration?.ready) {
            console.error('[BoardStore] ❌ Nostr nicht verfügbar für Shortlink-Publish');
            return false;
        }

        const board = this.board;
        if (!board.author) {
            console.error('[BoardStore] ❌ Board hat keinen Author — Shortlink kann nicht erstellt werden');
            return false;
        }

        try {
            const { createShortlinkEvent, createBoardNaddr, checkSlugCollision, cacheShortlink } = await import('$lib/utils/nostrEvents.js');
            const { settingsStore } = await import('$lib/stores/settingsStore.svelte.js');

            // Guard: Prüfen ob der Slug bereits von einem anderen Board belegt ist.
            // NIP-33 würde das bestehende Event still überschreiben — das wäre ein
            // Datenverlust für das andere Board.
            // Kurzlinks sind pro Signer gescoped (/b/<autor>/<slug>), also gegen die eigenen Events pruefen
            const signerPubkey = authStore.getPubkey();
            if (!signerPubkey) return false;
            const collision = await checkSlugCollision(slug, signerPubkey, board.id);
            if (collision) {
                console.warn(`[BoardStore] ⚠️ Slug "${slug}" bereits vergeben für ${collision}`);
                const err = new Error(`Slug "${slug}" ist bereits als Kurzlink für ein anderes Board vergeben.`);
                (err as any).code = 'SLUG_COLLISION';
                (err as any).collidingBoardRef = collision;
                throw err;
            }

            const relayHints: string[] = settingsStore.settings.relaysPublic || [];
            const naddr = createBoardNaddr(board.id, board.author, relayHints);

            const event = createShortlinkEvent(
                slug,
                naddr,
                board.id,
                board.author,
                board.name
            );

            // Auf öffentlichen Relays publizieren (Shortlinks müssen auffindbar sein)
            const { publish } = await import('$lib/nostr/pool');
            const acceptedBy = await publish(event).then((r) => r.acceptedBy, (err) => {
                console.warn('[BoardStore] Shortlink publish failed:', err);
                return [] as string[];
            });

            // ✅ Lokalen Cache IMMER befüllen — auch wenn publish fehlschlägt.
            // So kann der gleiche Browser den Shortlink sofort auflösen,
            // unabhängig davon ob die Relays Kind 30491 korrekt indexieren.
            cacheShortlink(slug, naddr, board.author);

            if (acceptedBy.length === 0) {
                console.warn('[BoardStore] ⚠️ Shortlink auf keinem Relay publiziert – nur lokal gecacht');
                // Trotzdem true zurückgeben: Shortlink ist im lokalen Cache verfügbar
                return true;
            }

            console.log(`[BoardStore] ✅ Shortlink "${slug}" publiziert auf ${acceptedBy.length} Relay(s): ${acceptedBy.join(', ')}`);
            return true;
        } catch (error) {
            // Kollisionsfehler direkt weiterwerfen — der Caller (ShareDialog)
            // soll eine spezifische Fehlermeldung anzeigen können.
            if (error instanceof Error && (error as any).code === 'SLUG_COLLISION') {
                throw error;
            }
            console.error('[BoardStore] ❌ Fehler beim Publizieren des Shortlinks:', error);
            return false;
        }
    }

    public parseShareToken(token: string): any {
        return ExportImport.parseShareToken(token);
    }

    public importFromShareToken(token: string, mode: 'merge' | 'new' | 'overwrite' = 'merge') {
        try {
            const parsed = this.parseShareToken(token);
            const boardData = parsed.board || parsed;
            const jsonString = JSON.stringify(boardData);
            return this.importBoardFromJson(jsonString, mode);
        } catch (error) {
            console.error('❌ Share-Token Import fehlgeschlagen:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    // ============================================================================
    // PASTE HANDLERS (delegiert zu PasteHandler)
    // ============================================================================
    
    public async handleCardPaste(
        cardId: string,
        clipboardData: DataTransfer | ClipboardEvent['clipboardData']
    ): Promise<{ success: boolean; type?: string; debug?: any; error?: string }> {
        const userRole = this.getCurrentUserRole();
        if (!PermissionChecks.canEditCard(userRole, this.board.id)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu bearbeiten.', userRole);
            return { success: false, error: 'Keine Berechtigung' };
        }
        const author = this.getSafeAuthor();
        const result = await pasteHandler.handlePaste(clipboardData, {
            target: 'card',
            cardId,
            author
        });

        if (!result.success || !result.cardUpdates) {
            return { success: false, error: result.error || 'Paste fehlgeschlagen' };
        }

        const existing = this.board.findCardAndColumn(cardId);
        if (!existing) {
            return { success: false, error: 'Karte nicht gefunden' };
        }

        const mergedUpdates = BoardPasteHandler.mergeCardUpdates(existing.card, result.cardUpdates);
        const success = BoardOperations.updateCard(this.board, cardId, mergedUpdates);

        if (success) {
            this.triggerUpdate();
            this.publishCardAsync(cardId);
            return { success: true, type: result.type, debug: result.debug };
        }

        return { success: false, error: 'Paste fehlgeschlagen' };
    }

    public async handleColumnPaste(
        columnId: string,
        clipboardData: DataTransfer | ClipboardEvent['clipboardData']
    ): Promise<{ success: boolean; type?: string; debug?: any; cardId?: string; error?: string }> {
        const userRole = this.getCurrentUserRole();
        if (!PermissionChecks.canCreateCard(userRole, this.board.id)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Karten zu erstellen.', userRole);
            return { success: false, error: 'Keine Berechtigung' };
        }
        const { author, authorName } = this.getAuthorFields();
        const result = await pasteHandler.handlePaste(clipboardData, {
            target: 'column',
            columnId,
            author
        });

        if (!result.success || !result.cardUpdates) {
            return { success: false, error: result.error || 'Paste fehlgeschlagen', debug: result.debug };
        }

        const heading = result.cardUpdates.heading || 'Neue Karte';
        const content = result.cardUpdates.content;
        const cardId = BoardOperations.createCard(
            this.board,
            columnId,
            heading,
            content,
            author,
            authorName || undefined
        );

        if (!cardId) {
            return { success: false, error: 'Karte konnte nicht erstellt werden' };
        }

        const updates = { ...result.cardUpdates } as Partial<CardProps>;
        delete updates.heading;
        delete updates.content;

        if (Object.keys(updates).length > 0) {
            BoardOperations.updateCard(this.board, cardId, updates);
        }

        this.triggerUpdate();
        void this.publishCardAsync(cardId);
        return { success: true, type: result.type, debug: result.debug, cardId };
    }

    // ============================================================================
    // BOARD SHARING & PERMISSIONS (2-Layer System)
    // ============================================================================

    /**
     * Fügt einen Editor (Maintainer) zum Board hinzu
     * @param pubkey - Nostr Public Key (Hex) des neuen Editors
     */
    public async addEditor(pubkey: string): Promise<void> {
        const encrypted = this.board.publishState === 'encrypted';
        if (encrypted) this.assertCanShareEncrypted();
        // Permission Check: Kann Benutzer andere Benutzer einladen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canInviteUsers(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Benutzer einzuladen.', userRole);
            throw new Error('Berechtigung verweigert: Benutzer einladen');
        }
        
        if (!this.nostrIntegration?.ready) {
            console.error('❌ Nostr nicht initialisiert – addEditor abgebrochen');
            throw new Error('Nostr nicht verfügbar für addEditor');
        }
        const before = [...(this.board.maintainers ?? [])];
        await BoardSharingOperations.addEditor(
            this.board,
            pubkey
        );
        this.triggerUpdate({publish: true});
        // encrypted board: the editor reads it only with the board keys
        if (encrypted) await this.deliverBoardKeys((this.board.maintainers ?? []).filter((p) => !before.includes(p)));
    }

    /** Encrypted boards are shared by their owner only, and only those with a board key (not step-1 boards sealed to the owner). */
    private assertCanShareEncrypted(): void {
        if (this.board.author !== authStore.getPubkey()) throw new Error('Nur der Owner kann verschlüsselte Boards teilen');
        if (!this.board.keyId) throw new Error('Dieses ältere verschlüsselte Board lässt sich nicht teilen. Lege ein neues verschlüsseltes Board an.');
    }

    /** New board key for a board (kept with the earlier ones, so history stays readable). */
    private rotateBoardKey(board: Board = this.board): void {
        const me = authStore.getPubkey();
        if (!me) throw new Error('Nicht angemeldet');
        const key = newBoardKey();
        addBoardKeys(me, `30301:${board.author}:${board.id}`, { [key.pk]: key.sk });
        board.keyId = key.pk;
    }

    /** Sends the board's keys as gift wraps; warns when someone could not be reached (they cannot read the board until then). */
    private async deliverBoardKeys(recipients: string[]): Promise<void> {
        const me = authStore.getPubkey();
        if (!me || recipients.length === 0) return;
        const failed = await shareBoardKeys(me, `30301:${this.board.author}:${this.board.id}`, recipients);
        if (failed.length) {
            toast.warning('Board-Schlüssel nicht zugestellt', {
                description: `${failed.length} Person(en) können das Board erst lesen, wenn der Schlüssel ankommt. Entferne sie und füge sie erneut hinzu, um es noch einmal zu versuchen.`,
                duration: 8000
            });
        }
    }

    /**
     * Entfernt einen Editor vom Board
     * @param pubkey - Nostr Public Key des zu entfernenden Editors
     */
    public async removeEditor(pubkey: string): Promise<void> {
        // Permission Check: Kann Benutzer andere Benutzer verwalten?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canInviteUsers(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Benutzer-Zugriff zu entfernen.', userRole);
            throw new Error('Berechtigung verweigert: Benutzer-Zugriff entfernen');
        }
        
        if (!this.nostrIntegration?.ready) {
            console.error('❌ Nostr nicht initialisiert – removeEditor abgebrochen');
            throw new Error('Nostr nicht verfügbar für removeEditor');
        }
        // encrypted board: a new board key, so the removed person can't read what comes next
        const encrypted = this.board.publishState === 'encrypted' && !!this.board.keyId;
        const previousKey = this.board.keyId;
        if (encrypted) this.rotateBoardKey();
        try {
            await BoardSharingOperations.removeEditor(
                this.board,
                pubkey
            );
        } catch (error) {
            this.board.keyId = previousKey;
            throw error;
        }
        this.triggerUpdate({publish: true});
        if (encrypted) await this.deliverBoardKeys([authStore.getPubkey() ?? '', ...(this.board.maintainers ?? [])].filter(Boolean));
        // their latest card versions stop counting now: keep them under the owner's key
        try {
            const adopted = await this.nostrIntegration.adoptCardVersions(this.board, pubkey);
            if (adopted > 0) console.log(`✅ ${adopted} Kartenversionen des entfernten Editors übernommen`);
        } catch (error) {
            console.warn('⚠️ removeEditor: Kartenversionen nicht übernommen (kein Relay erreicht):', error);
        }
    }

    /**
     * Fügt einen Viewer (Follower) zum Board hinzu
     * @param pubkey - Nostr Public Key des neuen Viewers
     */
    public async addViewer(pubkey: string): Promise<void> {
        // Permission Check: Kann Benutzer andere Benutzer einladen?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canInviteUsers(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Benutzer einzuladen.', userRole);
            throw new Error('Berechtigung verweigert: Benutzer einladen');
        }
        
        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr nicht verfügbar');
        }
        
        await BoardSharingOperations.addViewer(
            this.board,
            pubkey
        );
        this.triggerUpdate({publish: true});
    }

    /**
     * Entfernt einen Viewer vom Board
     * @param pubkey - Nostr Public Key des zu entfernenden Viewers
     */
    public async removeViewer(pubkey: string): Promise<void> {
        // Permission Check: Kann Benutzer andere Benutzer verwalten?
        const userRole = this.getCurrentUserRole();
        const boardId = this.board.id;
        if (!PermissionChecks.canInviteUsers(userRole, boardId)) {
            this.showPermissionDeniedToast('Du hast keine Berechtigung, Benutzer-Zugriff zu entfernen.', userRole);
            throw new Error('Berechtigung verweigert: Benutzer-Zugriff entfernen');
        }
        
        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr nicht verfügbar');
        }
        
        await BoardSharingOperations.removeViewer(
            this.board,
            pubkey
        );
        this.triggerUpdate({publish: true});
    }

    /**
     * Viewer: Editorrechte für das aktuelle Board anfragen.
     */
    public async requestEditorRole(reason?: string): Promise<void> {
        const currentUser = authStore.getPubkey();
        if (!currentUser) {
            throw new Error('Du musst angemeldet sein, um Editorrechte anzufragen.');
        }

        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr nicht verfügbar');
        }

        const board = this.board;
        if (!board?.id || !board?.author) {
            throw new Error('Board-Daten unvollständig');
        }

        await BoardSharingOperations.requestEditorRole(board, reason);
    }

    /**
     * Lädt alle Board-Teilnehmer (Editoren + Viewer)
     */
    public async getBoardParticipants(): Promise<BoardShare[]> {
        return await BoardSharingOperations.getBoardParticipants(
            this.board
        );
    }

    /**
     * Owner UX: Leave-Requests (Kind 30000) für das aktuelle Board laden.
     * Wird im ShareDialog genutzt, um "Leave requested" zu markieren.
     */
    public async getLeaveRequestsForCurrentBoard(): Promise<Record<string, { eventId: string; createdAt?: number }>> {
        if (!this.nostrIntegration?.ready) return {};

        const boardId = this.board?.id;
        const boardAuthor = this.board?.author;
        if (!boardId || !boardAuthor) return {};

        const boardRef = `30301:${boardAuthor}:${boardId}`;
        return await BoardSharingOperations.loadLeaveRequestsForBoard(boardRef);
    }

    /**
     * Owner UX: Editor-Requests (Kind 30000) für das aktuelle Board laden.
     */
    public async getEditorRequestsForCurrentBoard(): Promise<Record<string, { eventId: string; createdAt?: number; reason?: string; role?: string }>> {
        if (!this.nostrIntegration?.ready) return {};

        const board = this.board;
        if (!board?.id || !board?.author) return {};

        const boardRef = BoardSharingOperations.makeBoardAddress(board.id, board.author);
        const requests = await BoardSharingOperations.loadEditorRequestsForBoard(boardRef);

        // Hide requests from users who are already Owner/Editor
        const blocked = new Set<string>([
            board.author,
            ...(board.maintainers || [])
        ].filter(Boolean) as string[]);

        if (blocked.size === 0) return requests;

        const filtered: Record<string, { eventId: string; createdAt?: number; reason?: string; role?: string }> = {};
        for (const [pubkey, info] of Object.entries(requests)) {
            if (!blocked.has(pubkey)) {
                filtered[pubkey] = info;
            }
        }

        return filtered;
    }

    /**
     * Lädt Board Followers aus NIP-51 Follow Set Events
     */
    public async loadBoardFollowers(): Promise<void> {
        if (!this.nostrIntegration?.ready || !this.board.author) return;
        
        // Skip for demo boards with invalid pubkeys
        const isDemoBoard = this.board.id === 'demo-board' || this.board.author === 'demo' || this.board.author === '0000000000000000000000000000000000000000000000000000000000000000';
        if (isDemoBoard) {
            console.log('🎯 Demo-Board: Überspringe loadBoardFollowers');
            return;
        }
        
        const followers = await BoardSharingOperations.loadBoardFollowers(this.board);
        
        this.board.followers = followers;
        // ⚡ Secondary data load: persist locally, but never publish or bump lastAccessed
        BoardStorage.saveBoard(this.board);
        this.updateTrigger++;
    }

    /**
     * USER-CONTROLLED FOLLOW: Fügt Board zu EIGENER Follow-Set hinzu
     * Dies ist die RICHTIGE Art für Nutzer, einem Board zu folgen!
     * 
     * @param boardId - Board d-tag
     * @param boardAuthor - Board author pubkey (hex)
     */
    public async followBoard(boardId: string, boardAuthor: string): Promise<void> {
        const currentUser = authStore.getPubkey();
        if (!currentUser) {
            throw new Error('Nicht eingeloggt - Login erforderlich um Board zu folgen');
        }
        
        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr nicht verfügbar');
        }
        
        // NIP-51 Follow-Set Event erstellen (signiert vom User selbst!)
        await BoardSharingOperations.followBoard(boardId, boardAuthor);
        
        console.log(`✅ Board gefolgt: ${boardId}`);
        toast.success('Board gefolgt!', {
            description: 'Das Board wurde zu deiner Liste hinzugefügt'
        });
        
        // Board-Liste neu laden
        if (currentUser) {
            await this.loadSharedBoardsAsync(currentUser);
        }
    }
    
    /**
     * USER-CONTROLLED FOLLOW + LOAD: Folgt dem Board UND lädt es direkt
     * Kombination für Share-Link-Workflow: Follow → Rekonstruieren → Laden
     * 
     * @param boardId - Board d-tag
     * @param boardAuthor - Board author pubkey (hex)
     * @returns true wenn erfolgreich geladen, false sonst
     */
    public async followAndLoadBoard(boardId: string, boardAuthor: string): Promise<boolean> {
        const currentUser = authStore.getPubkey();
        if (!currentUser) {
            throw new Error('Nicht eingeloggt - Login erforderlich um Board zu folgen');
        }
        
        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr nicht verfügbar');
        }
        
        try {
            // 1. Board zu Follow-Set hinzufügen
            await BoardSharingOperations.followBoard(boardId, boardAuthor);
            console.log(`✅ Board gefolgt: ${boardId}`);
            
            // 1.5. 🔴 KRITISCH: Board-Metadaten SOFORT zu cachedSharedBoards hinzufügen
            // Dies ist nötig weil reconstructSharedBoard() nach diesem Board im Cache sucht!
            // loadSharedBoardsAsync() würde es nicht finden (nur p-tags, nicht Follow-Sets)
            console.log(`🔄 Füge Board zu cachedSharedBoards hinzu...`);
            const existingBoard = this.cachedSharedBoards.find(b => b.id === boardId);
            if (!existingBoard) {
                // Temporäres Board-Metadaten-Objekt (wird später von Nostr überschrieben)
                this.cachedSharedBoards.push({
                    id: boardId,
                    name: 'Wird geladen...', // Platzhalter
                    createdAt: Date.now(),
                    isShared: true,
                    userRole: 'viewer', // Viewer weil via Follow-Set
                    author: boardAuthor
                });
                // 🔴 WICHTIG: triggerUpdate() für UI-Aktualisierung!
                this.triggerUpdate({ publish: false }); // Nur UI, kein Nostr
                console.log(`✅ Board temporär zu Cache hinzugefügt`);
            } else {
                console.log(`ℹ️ Board bereits im Cache`);
            }
            
            // 2. Board-Liste neu laden (optional, für zukünftige Reloads)
            await this.loadSharedBoardsAsync(currentUser);
            console.log(`✅ Board-Liste aktualisiert`);
            
            // 3. Board rekonstruieren von Nostr (falls nicht lokal vorhanden)
            // ⚠️ Recovery: wenn das Board tombstoned ist, zuerst gegen Nostr revalidieren.
            if (isBoardTombstoned(boardId)) {
                const revalidated = await this.revalidateSharedBoardTombstone(boardId, boardAuthor);
                if (revalidated !== 'recovered') {
                    console.warn(`⛔ followAndLoadBoard: Board ${boardId} bleibt tombstoned (${revalidated})`);
                    return false;
                }
            }

            const reconstructed = await this.reconstructSharedBoard(boardId);
            if (!reconstructed) {
                console.error(`❌ Board-Rekonstruktion fehlgeschlagen: ${boardId}`);
                return false;
            }
            console.log(`✅ Board rekonstruiert: ${boardId}`);
            
            // 4. Board laden und als aktiv setzen
            const loaded = this.loadBoard(boardId, { skipLastAccessed: false });
            if (!loaded) {
                console.error(`❌ Board-Laden fehlgeschlagen: ${boardId}`);
                return false;
            }
            console.log(`✅ Board geladen und aktiv: ${boardId}`);

            // ✅ Cache sofort mit echten Metadaten aktualisieren (ersetzt "Wird geladen...")
            const loadedBoard = this.board;
            const cacheIndex = this.cachedSharedBoards.findIndex(b => b.id === boardId);
            if (cacheIndex !== -1) {
                this.cachedSharedBoards[cacheIndex] = {
                    ...this.cachedSharedBoards[cacheIndex],
                    name: loadedBoard.name,
                    description: loadedBoard.description,
                    createdAt: loadedBoard.createdAt ? new Date(loadedBoard.createdAt).getTime() : Date.now(),
                    updatedAt: loadedBoard.updatedAt ? new Date(loadedBoard.updatedAt).getTime() : undefined
                };
                this.updateTrigger++;
            }
            
            return true;
            
        } catch (error) {
            console.error('❌ Fehler bei followAndLoadBoard:', error);
            throw error;
        }
    }

    /**
     * USER-CONTROLLED UNFOLLOW: Entfernt Board aus EIGENER Follow-Set
     * User kann jederzeit sein eigenes Follow-Set ändern!
     * 
     * @param boardId - Board d-tag
     * @param boardAuthor - Board author pubkey (hex)
     */
    public async unfollowBoard(boardId: string, boardAuthor: string): Promise<void> {
        const currentUser = authStore.getPubkey();
        if (!currentUser) {
            throw new Error('Nicht eingeloggt');
        }
        
        if (!this.nostrIntegration?.ready) {
            throw new Error('Nostr nicht verfügbar');
        }
        
        // NIP-51 Follow-Set Event aktualisieren (signiert vom User selbst!)
        await BoardSharingOperations.unfollowBoard(boardId, boardAuthor);
        
        console.log(`✅ Board entfolgt: ${boardId}`);
        toast.success('Board entfolgt', {
            description: 'Das Board wurde aus deiner Liste entfernt'
        });
        
        // Board-Liste neu laden
        if (currentUser) {
            await this.loadSharedBoardsAsync(currentUser);
        }
    }

    /**
     * Prüft die Berechtigung des aktuellen Nutzers
     */
    public getCurrentUserRole(): BoardRole | null {
        const currentUser = authStore.getPubkey();
        return this.board.getUserRole(currentUser || undefined);
    }

    /**
     * Prüft ob aktueller Nutzer das Board bereits als Viewer folgt
     * (nutzt followers + shared cache als Fallback)
     */
    public isCurrentBoardFollowedByUser(): boolean {
        const currentUser = authStore.getPubkey();
        if (!currentUser) return false;

        if (this.board.followers?.includes(currentUser)) return true;

        const sharedMeta = this.cachedSharedBoards.find(b => b.id === this.board?.id);
        return !!(sharedMeta && sharedMeta.userRole === 'viewer');
    }

    /**
     * Prüft ob der aktuelle Nutzer Editor-Rechte hat
     */
    public canCurrentUserEdit(): boolean {
        // 🎯 DEMO-BOARD EXCEPTION: Anonyme Benutzer dürfen alles im Demo-Board
        if (this.board.id === 'demo-board') return true;
        const currentUser = authStore.getPubkey();
        return this.board.canEditBoard(currentUser || undefined);
    }

    /**
     * Prüft ob der aktuelle Nutzer das Board löschen darf
     */
    public canCurrentUserDelete(): boolean {
        const currentUser = authStore.getPubkey();
        return this.board.canDeleteBoard(currentUser || undefined);
    }

    // ============================================================================
    // DEMO BOARD & USER MANAGEMENT
    // ============================================================================
    
    /**
     * Invalidiert den Demo-Board Cache und erzwingt Neuladen beim nächsten Zugriff
     * Wird z.B. beim Logout aufgerufen, um sicherzustellen dass anonyme User
     * immer ein frisches Demo-Board von der Quelle erhalten
     */
    public invalidateDemoBoardCache(): void {
        const demoBoardId = 'demo-board';
        // Setze Demo-Board auf Platzhalter-Name, um Reload zu triggern
        const demoBoard = BoardStorage.loadBoard(demoBoardId);
        if (demoBoard) {
            demoBoard.name = '⏳ Demo-Board wird geladen...';
            BoardStorage.saveBoard(demoBoard);
            console.log('🔄 Demo-Board Cache invalidiert - wird beim nächsten Zugriff neu geladen');
        }
        // Reset load-in-progress flag falls es hängen geblieben ist
        this.demoBoardLoadInProgress = false;
    }

    /**
     * Erstellt oder lädt Demo-Board für anonyme Benutzer
     */
    private getDemoBoardsForAnonymousUser(): Array<{ id: string; name: string; description?: string; createdAt: number; updatedAt?: number; lastAccessed?: number; hasUnseenChanges?: boolean }> {
        const demoBoardId = 'demo-board';
        const sourceAddress = settingsStore.settings.demoBoardSourceAddress;
        let demoBoard = BoardStorage.loadBoard(demoBoardId);
        
        // Check if we need to reload from configured source
        // WICHTIG: Nur laden wenn NICHT bereits in Progress (verhindert Loop!)
        const shouldReloadFromSource = sourceAddress && !this.demoBoardLoadInProgress && (
            !demoBoard || // No cached board
            demoBoard.name === '🎯 Demo-Board - Testen Sie die App!' || // Default name detected
            demoBoard.name === '⏳ Demo-Board wird geladen...' // Loading placeholder detected
        );
        
        if (shouldReloadFromSource) {
            this.demoBoardLoadInProgress = true; // 🚨 Set flag!
            
            // Erstelle zunächst ein leeres Platzhalter-Board synchron
            demoBoard = new Board({
                id: demoBoardId,
                name: '⏳ Demo-Board wird geladen...',
                description: 'Das Demo-Board wird von der konfigurierten Quelle geladen. Bitte warten Sie einen Moment.',
                author: '0000000000000000000000000000000000000000000000000000000000000000', // Valid hex pubkey
                authorName: 'Demo User',
                publishState: 'private',
                columns: []
            });
            BoardStorage.saveBoard(demoBoard);
            
            // Lade Board asynchron im Hintergrund
            this.loadDemoBoardFromSourceAsync(sourceAddress).then(loadedBoard => {
                if (loadedBoard) {
                    BoardStorage.saveBoard(loadedBoard);
                    this.recordDemoBaseline();
                    
                    // 🎯 WICHTIG: Board AKTIV laden (nicht nur speichern!)
                    this.board = loadedBoard;
                    this._columnOrder = loadedBoard.columns.map(c => c.id);
                    
                    this.demoBoardLoadInProgress = false; // 🚨 Clear flag!
                    this.triggerUpdate();
                    
                    // 🔄 Force UI update: If demo-board is currently active, reload it
                    if (this.board.id === 'demo-board') {
                        this.updateTrigger++; // Force derived recalculation
                    }
                } else {
                    this.demoBoardLoadInProgress = false;
                }
            }).catch(error => {
                // Bei Fehler: Erstelle Standard-Demo-Board
                const defaultBoard = this.createDefaultDemoBoard();
                BoardStorage.saveBoard(defaultBoard);
                localStorage.removeItem(DEMO_BASELINE_KEY);
                
                // 🎯 WICHTIG: Fallback-Board AKTIV laden
                this.board = defaultBoard;
                this._columnOrder = defaultBoard.columns.map(c => c.id);
                
                this.demoBoardLoadInProgress = false; // 🚨 Clear flag!
                this.triggerUpdate();
            });
        } else if (!demoBoard) {
            // Kein Source-Board konfiguriert und kein cached Board: Erstelle Standard-Demo-Board
            demoBoard = this.createDefaultDemoBoard();
            BoardStorage.saveBoard(demoBoard);
        }
        
        // 🎯 WICHTIG: Nur frisch aus storage laden wenn NICHT gerade geladen wird
        // Wenn async loading in progress ist, würden wir sonst das leere Platzhalter-Board zurückgeben!
        if (!this.demoBoardLoadInProgress) {
            const freshDemoBoard = BoardStorage.loadBoard(demoBoardId);
            if (freshDemoBoard) {
                demoBoard = freshDemoBoard;
            }
        }
        // else: Keep existing demoBoard reference while async loading completes
        
        return [{
            id: demoBoard.id,
            name: demoBoard.name,
            description: demoBoard.description,
            createdAt: new Date(demoBoard.createdAt).getTime(),
            updatedAt: demoBoard.updatedAt 
                ? new Date(demoBoard.updatedAt).getTime() 
                : new Date(demoBoard.createdAt).getTime(),
            lastAccessed: demoBoard.lastAccessedAt 
                ? new Date(demoBoard.lastAccessedAt).getTime() 
                : new Date(demoBoard.createdAt).getTime(),
            hasUnseenChanges: false
        }];
    }
    
    /**
     * Lädt das Demo-Board von der konfigurierten Quelle asynchron
     */
    private async loadDemoBoardFromSourceAsync(sourceAddress: string): Promise<Board | null> {
        try {
            return await this.loadBoardFromSourceAddress(sourceAddress);
        } catch (error) {
            console.error('❌ Fehler beim Laden des Demo-Boards von Quelle:', error);
            return null;
        }
    }
    
    /**
     * Lädt ein Board von einer Nostr-Adresse (naddr) und kopiert es als Demo-Board
     */
    private async loadBoardFromSourceAddress(naddrOrId: string): Promise<Board | null> {
        // Import nostr utilities
        const nip19 = await import('nostr-tools/nip19');
        const { nostrEventToBoard } = await import('$lib/utils/nostrEvents.js');
        
        let pubkey: string;
        let identifier: string;
        let relays: string[] | undefined;
        
        // Decode naddr wenn es eine ist
        if (naddrOrId.startsWith('naddr1')) {
            try {
                const decoded = nip19.decode(naddrOrId);
                if (decoded.type !== 'naddr') {
                    console.error('❌ Ungültiger naddr:', naddrOrId);
                    return null;
                }
                
                pubkey = decoded.data.pubkey;
                identifier = decoded.data.identifier;
                relays = decoded.data.relays;
                
                console.log('📍 naddr dekodiert:', { pubkey: pubkey.slice(0, 8) + '...', identifier, relays });
            } catch (error) {
                console.error('❌ Fehler beim Dekodieren der naddr:', error);
                return null;
            }
        } else {
            console.error('❌ Ungültige Board-Adresse (muss naddr1... sein):', naddrOrId);
            return null;
        }
        
        if (!this.nostrIntegration?.ready) {
            console.error('❌ Nostr nicht initialisiert');
            return null;
        }
        
        // Relay-Hints aus der naddr zusätzlich abfragen (der Pool verbindet lazy)
        const fetchRelays = hintRelays(relays);
        
        // Board Event laden
        const filter = {
            kinds: [30301],
            authors: [pubkey],
            '#d': [identifier]
        };
        
        console.log('🔍 Lade Board Event:', filter);
        const boardEvent = await fetchLatest(filter, fetchRelays);
        
        if (!boardEvent) {
            console.error('❌ Board Event nicht gefunden');
            return null;
        }
        
        console.log('✅ Board Event gefunden:', boardEvent.id);
        
        // Board aus Event konvertieren
        const boardProps = nostrEventToBoard(boardEvent);
        
        console.log(`📋 Board hat ${boardProps.columns?.length || 0} Spalten:`, 
            boardProps.columns?.map(c => `${c.name} (${c.id})`) || []);
        
        // Board mit neuer Demo-ID erstellen
        // Use a valid dummy pubkey (64 zeros) instead of 'demo' to avoid Nostr validation errors
        const board = new Board({
            ...boardProps,
            id: 'demo-board', // ⚠️ WICHTIG: Neue ID für Demo-Board
            author: '0000000000000000000000000000000000000000000000000000000000000000', // Valid hex pubkey
            authorName: 'Demo User',
            publishState: 'private'
        });
        
        // Cards für das Board laden
        const aTagValue = `30301:${pubkey}:${identifier}`;
        const cardFilter = {
            kinds: [30302],
            '#a': [aTagValue]
        };
        
        console.log('🔍 Lade Card Events für:', aTagValue);
        const cardEventArray = await query(cardFilter, { relays: fetchRelays });
        
        console.log(`✅ ${cardEventArray.length} Card Events gefunden`);
        
        if (cardEventArray.length === 0) return board;

        // Allowed authors: the board event's pubkey plus its maintainers (p tags)
        const demoAuthor = '0000000000000000000000000000000000000000000000000000000000000000';
        BoardOperations.addCardsFromNostrEvents(
            board,
            cardEventArray,
            (pk) => pk === pubkey || (boardProps.maintainers ?? []).includes(pk),
            { author: demoAuthor, authorName: 'Demo User' }
        );
        
        console.log(`✅ Demo-Board erstellt mit ${board.columns.length} Spalten und ${board.columns.reduce((sum, col) => sum + col.cards.length, 0)} Karten`);
        
        return board;
    }
    
    /**
     * Erstellt das Standard-Demo-Board mit hardcoded Beispieldaten
     */
    private createDefaultDemoBoard(): Board {
        const board = new Board({
            id: 'demo-board',
            name: '🎯 Demo-Board - Testen Sie die App!',
            description: 'Willkommen! Dies ist ein Demo-Board zum Ausprobieren. Erstellen Sie Karten, verschieben Sie sie zwischen Spalten und testen Sie alle Funktionen. Nach der Anmeldung können Sie echte Boards erstellen.',
            author: '0000000000000000000000000000000000000000000000000000000000000000', // Valid hex pubkey
            authorName: 'Demo User',
            publishState: 'private',
            columns: []
        });
        
        // Standard-Spalten hinzufügen
        const todoColumn = board.addColumn({ name: '📋 Zu erledigen', color: 'blue' });
        const progressColumn = board.addColumn({ name: '🔄 In Arbeit', color: 'orange' });
        const doneColumn = board.addColumn({ name: '✅ Erledigt', color: 'green' });
        
        // Beispiel-Karten hinzufügen (use valid hex pubkey)
        const demoAuthor = '0000000000000000000000000000000000000000000000000000000000000000';
        
        todoColumn.addCard({
            heading: '👋 Willkommen im Demo-Board!',
            content: 'Dies ist eine Beispielkarte. Klicken Sie darauf, um sie zu bearbeiten, oder ziehen Sie sie in eine andere Spalte.',
            labels: ['demo', 'anleitung'],
            author: demoAuthor,
            authorName: 'Demo User'
        });
        
        todoColumn.addCard({
            heading: '📝 Neue Karte erstellen',
            content: 'Klicken Sie auf "Neue Karte" in einer Spalte, um eigene Inhalte hinzuzufügen.',
            labels: ['tipp'],
            author: demoAuthor,
            authorName: 'Demo User'
        });
        
        progressColumn.addCard({
            heading: '🚀 App erkunden',
            content: 'Probieren Sie alle Funktionen aus: Karten bearbeiten, Kommentare hinzufügen, Labels verwenden.',
            labels: ['in-progress'],
            author: demoAuthor,
            authorName: 'Demo User'
        });
        
        doneColumn.addCard({
            heading: '🎉 Demo erfolgreich gestartet',
            content: 'Sie haben das Demo-Board erfolgreich geladen! Melden Sie sich an, um echte Boards zu erstellen.',
            labels: ['erfolg'],
            author: demoAuthor,
            authorName: 'Demo User'
        });
        
        return board;
    }
    
    /**
     * Wandelt Demo-Board in echtes Board um nach dem Login
     */
    public migrateDemoBoardToRealBoard(): void {
        const currentUserPubkey = this.getCurrentUserPubkey();
        if (!currentUserPubkey) {
            console.warn('⚠️ Kann Demo-Board nicht migrieren: Kein authentifizierter Benutzer');
            return;
        }
        
        // ✅ FIX: Verwende SORTIERTE Board-Liste von getAllBoards() statt unsortierter getUserBoardsForPubkey()
        const existingUserBoards = this.getAllBoards();
        
        if (existingUserBoards.length > 0) {
            // Edited demo work becomes one additional local board (not published, existing boards untouched)
            const edited = BoardStorage.loadBoard('demo-board');
            if (edited && this.isDemoBoardEdited(edited)) {
                const { authorName } = this.getAuthorFields();
                // A name the visitor chose stays
                if (edited.name === JSON.parse(this.demoBaseline()).name) edited.name = '📝 Meine Demo-Arbeit';
                this.takeOverDemoBoard(edited, currentUserPubkey, authorName);
                BoardStorage.saveBoard(edited);
            }
            // Benutzer hat bereits Boards → Demo-Board löschen
            const wasOnDemoBoard = (this.board.id === 'demo-board');
            
            this.deleteDemoBoard();
            
            // ⚡ FIX: Demo-Board aus boardIds entfernen
            this.boardIds = this.boardIds.filter(id => id !== 'demo-board');
            
            // ✅ FIX: NUR zu anderem Board wechseln wenn User GERADE auf Demo-Board war!
            // Sonst bleibt User auf seinem aktuellen Board (bessere UX)
            if (wasOnDemoBoard && existingUserBoards.length > 0) {
                const firstUserBoardId = existingUserBoards[0].id;
                console.log(`🔄 User war auf Demo-Board - wechsle zum letzten Board: ${existingUserBoards[0].name}`);
                this.loadBoard(firstUserBoardId);
            } else if (!wasOnDemoBoard) {
                console.log(`✅ Demo-Board gelöscht - User bleibt auf aktuellem Board: ${this.board.name}`);
            }
            
            return;
        }
        
        // Benutzer hat noch keine Boards → Demo-Board in echtes Board umwandeln
        const demoBoard = BoardStorage.loadBoard('demo-board');
        if (demoBoard) {
            // Aktualisiere Board-Metadaten
            const { authorName } = this.getAuthorFields();
            // Neuen Board-Namen und Beschreibung
            demoBoard.name = '🏠 Mein erstes Board';
            demoBoard.description = 'Willkommen bei Ihrem ersten echten Kanban-Board! Sie können den Namen und die Beschreibung jederzeit ändern.';
            
            const oldId = demoBoard.id;
            const newBoardId = this.takeOverDemoBoard(demoBoard, currentUserPubkey, authorName);
            
            // Speichere das neue Board
            BoardStorage.saveBoard(demoBoard);
            
            // Lösche das alte Demo-Board
            if (typeof window !== 'undefined') {
                localStorage.removeItem('kanban-demo-board');
                localStorage.removeItem(DEMO_BASELINE_KEY);
            }
            
            // ⚡ FIX: Board-IDs korrekt aktualisieren
            this.boardIds = [...this.boardIds.filter(id => id !== 'demo-board'), newBoardId];
            this.board = demoBoard;
            this._columnOrder = demoBoard.columns.map(c => c.id);
            
            // ⚡ FIX: Board-IDs neu laden um localStorage-Änderungen zu reflektieren
            this.refreshBoardIds();
            
            this.triggerUpdate({ publish: true });
            
            console.log(`✅ Demo-Board zu echtem Board migriert: ${oldId} → ${newBoardId}`);
            
            // Optional: Toast-Benachrichtigung
            if (typeof window !== 'undefined' && (window as any).toast) {
                (window as any).toast.success('Demo-Board wurde zu Ihrem ersten echten Board!');
            }
        }
    }
    
    /** Gives a demo board a new id and the user as author of the board and all its cards; returns the new id. */
    private takeOverDemoBoard(board: Board, pubkey: string, authorName: string | null | undefined): string {
        board.author = pubkey;
        board.authorName = authorName || undefined;
        // Owner ist KEIN Maintainer (Editor) – maintainers sind nur Co-Editoren.
        board.maintainers = [];
        board.id = generateDTag();
        board.columns.forEach(column => column.cards.forEach(card => {
            card.author = pubkey;
            card.authorName = authorName || undefined;
        }));
        return board.id;
    }

    /** Full content without ids and timestamps (random per copy), so two copies of one demo compare equal. */
    private demoSignature(board: Board, noText = false): string {
        const skip = new Set([...(noText ? ['name', 'description'] : []), 'id', 'eventId', 'rank', 'createdAt', 'updatedAt', 'lastAccessedAt', 'hasUnseenChanges', 'syncStatus']);
        // a missing colour comes back from storage as 'slate'
        return JSON.stringify(board.getContextData(true), (k, v) => skip.has(k) ? undefined : k === 'color' && !v ? 'slate' : v);
    }

    /** The demo board as stored right now is what an untouched copy looks like (source-loaded demo). */
    private recordDemoBaseline(): void {
        const loaded = BoardStorage.loadBoard('demo-board');
        if (loaded && typeof window !== 'undefined') localStorage.setItem(DEMO_BASELINE_KEY, this.demoSignature(loaded));
    }

    /** Baseline signature: recorded at source load, else the shipped default demo board. */
    private demoBaseline(): string {
        const stored = typeof window !== 'undefined' ? localStorage.getItem(DEMO_BASELINE_KEY) : null;
        try { if (stored) { JSON.parse(stored); return stored; } } catch { /* corrupt: use the default */ }
        return this.demoSignature(this.createDefaultDemoBoard());
    }

    /** Edited = differs from what the demo board was created from; the loading placeholder is compared with the default demo board (name and description aside). */
    private isDemoBoardEdited(board: Board): boolean {
        if (board.name === '⏳ Demo-Board wird geladen...') {
            // the default cards can be edited while the source never loads; name and description are not the visitor's work
            return board.columns.length > 0 && this.demoSignature(board, true) !== this.demoSignature(this.createDefaultDemoBoard(), true);
        }
        return this.demoSignature(board) !== this.demoBaseline();
    }

    /**
     * Löscht das Demo-Board komplett
     */
    private deleteDemoBoard(): void {
        if (typeof window !== 'undefined') {
            localStorage.removeItem('kanban-demo-board');
            localStorage.removeItem(DEMO_BASELINE_KEY);
            
            // ⚡ FIX: Board-IDs neu laden nach Demo-Board Löschung
            this.boardIds = this.boardIds.filter(id => id !== 'demo-board');
            this.refreshBoardIds();
            console.log('🗑️ Demo-Board gelöscht');
        }
    }
    
    /**
     * Hilfsmethode: Aktueller Benutzer Pubkey
     */
    private getCurrentUserPubkey(): string | null {
        try {
            return authStore?.currentUser?.pubkey || null;
        } catch (error) {
            return null;
        }
    }
    
    // ============================================================================
    // UTILITY METHODS
    // ============================================================================
    
    public updateBoardAuthor(): void {
        this.fixAnonymousBoardAuthor();
    }

    public getContextData(full = true): any {
        return this.board.getContextData(full);
    }

    /**
     * ⚡ DEPRECATED: Use getAuthorFields() instead!
     * This method only returns pubkey, but we need both pubkey AND displayName.
     */
    private getSafeAuthor(): string {
        try {
            if (!authStore || typeof authStore.getPubkey !== 'function') {
                return 'anonymous';
            }
            return authStore.getPubkey() || 'anonymous';
        } catch {
            return 'anonymous';
        }
    }

    /**
     * ✅ NEW: Get both author fields (pubkey + displayName)
     * Uses authStore.getAuthorAttribution() to implement dual-field strategy
     * 
     * @returns Object with author (pubkey) and authorName (display name)
     */
    private getAuthorFields(): { author: string; authorName: string | null } {
        try {
            if (!authStore || typeof authStore.getAuthorAttribution !== 'function') {
                return { author: 'anonymous', authorName: null };
            }
            const { pubkey, displayName } = authStore.getAuthorAttribution();
            return {
                author: pubkey || 'anonymous',
                authorName: displayName  // can be null
            };
        } catch {
            return { author: 'anonymous', authorName: null };
        }
    }

    private getDefaultColorForColumn(name: string): string {
        const normalized = name.toLowerCase().trim();
        const colorMap: Record<string, string> = {
            'to do': 'blue',
            'in progress': 'orange',
            'done': 'green',
            'archive': 'red'
        };
        return colorMap[normalized] || 'slate';
    }

    private exposeCurrentBoardIdToWindow(): void {
        if (typeof window !== 'undefined') {
            (window as any).__getCurrentBoardId = () => {
                console.log('📍 Aktuelles Board:', this.board.id, '|', this.board.name);
                return this.board.id;
            };
        }
    }

    // ========================================================================
    // EVENT-DRIVEN ARCHITECTURE v2.0: SECONDARY ACTIONS
    // Werden von Nostr-Event-Handlern aufgerufen (publish: false)
    // ========================================================================

    /**
     * ⚡ SEKUNDÄR: Card von Nostr-Event erstellen/updaten
     * KEIN Publish zu Nostr (publish: false)
     */
    public upsertCardFromNostr(cardProps: CardProps): void {
        const columnId = (cardProps as any).columnId as string | undefined;
        if (columnId && !this.board.findColumn(columnId)) {
            this.queuePendingCard(cardProps);
            return;
        }

        BoardOperations.upsertCardFromNostr(this.board, cardProps);
        this.triggerUpdate({ publish: false });
    }

    /**
     * ⚡ v3.0: BACKGROUND BOARD SYNC
     * 
     * Card von Nostr-Event in BACKGROUND-Board einfügen/updaten
     * (Board ist NICHT aktuell geöffnet)
     * 
     * Wird aufgerufen wenn:
     * - Browser A hat Board 1 offen
     * - Browser B hat Board 2 offen
     * - Browser A fügt Card zu Board 1 hinzu
     * - Browser B empfängt Card-Event für Board 1 (Background-Board)
     * 
     * KEIN Publish zu Nostr (publish: false)
     * KEIN triggerUpdate (kein UI-Update, da Board nicht geöffnet)
     */
    public upsertCardToBackgroundBoard(boardId: string, cardProps: ParsedCard): void {
        // console.log(`📦 upsertCardToBackgroundBoard: Board ${boardId}, Card ${cardProps.id}`);
        
        // ⚡ FIX: Prüfe ob Board noch in boardIds existiert (nicht gelöscht!)
        if (!this.boardIds.includes(boardId)) {
            console.log(`⏭️ Board ${boardId} wurde gelöscht - skip card update`);
            return;
        }
        
        // 1. Lade Board aus localStorage
        const storageKey = `kanban-${boardId}`;
        const stored = localStorage.getItem(storageKey);
        
        if (!stored) {
            console.warn(`⚠️ Background Board ${boardId} not found in localStorage - skip card update`);
            return;
        }
        
        try {
            const boardData = JSON.parse(stored);
            
            // 2. Rekonstruiere Board-Instanz (ohne Reaktivität!)
            const tempBoard = BoardStorage.reconstructBoard(boardData);

            // 3. Füge/Update Card in tempBoard (a tombstone removes an older stored copy)
            if (cardProps.archived) {
                if (!BoardOperations.applyCardTombstone(tempBoard, cardProps)) return;
            } else {
                cardProps.columnId = tempBoard.resolveColumn(cardProps).id;
                BoardOperations.upsertCardFromNostr(tempBoard, cardProps);
            }
            
            // 4. Speichere Board zurück zu localStorage
            BoardStorage.saveBoard(tempBoard);
            
            console.log(`✅ Card ${cardProps.id} saved to background board ${boardId}`);
            
        } catch (error) {
            console.error(`❌ Error updating background board ${boardId}:`, error);
        }
    }

    /**
     * ⚡ SEKUNDÄR: Card von Nostr-Event löschen
     * KEIN Publish zu Nostr (publish: false)
     */
    public deleteCardFromNostr(cardId: string): void {
        BoardOperations.deleteCardFromNostr(this.board, cardId);
        this.triggerUpdate({ publish: false });
    }

    /**
     * ⚡ SEKUNDÄR: Board von Nostr-Event erstellen/updaten
     * KEIN Publish zu Nostr (publish: false)
     * 
     * Wird aufgerufen für:
     * - Neue Boards von anderen Usern (kollaboratives Erstellen)
     * - Updates auf Board-Metadaten (Name, Description, Tags)
     */
    public upsertBoardFromNostr(boardProps: BoardProps): void {
        if (!boardProps.id) {
            console.warn('⚠️ upsertBoardFromNostr: Board has no ID, skip');
            return;
        }

        // 🔒 Hard guard: Tombstoned Boards dürfen nie wieder durch Nostr-Events resurrected werden
        if (isBoardTombstoned(boardProps.id)) {
            return;
        }

        // 🔒 Hard guard: Hidden (Leave/Unfollow) Boards dürfen nicht re-inserted werden
        // ⚠️ Aber: niemals eigene Boards blockieren (sonst "aktive Boards unsichtbar" Bug).
        const currentUserPubkey = this.getCurrentUserPubkey();
        const isForeignBoard = Boolean(currentUserPubkey && boardProps.author && boardProps.author !== currentUserPubkey);
        if (isForeignBoard && BoardSharingOperations.isBoardHidden(boardProps.id, boardProps.author)) {
            return;
        }
        
        // ⚡ FIX: Prüfe ob Board noch existiert (nicht gelöscht!)
        // Wenn Board gelöscht wurde, ignoriere Updates
        const boardExists = this.boardIds.includes(boardProps.id) || boardProps.id === this.board.id;
        if (!boardExists) {
            console.log(`⏭️ Board ${boardProps.id} wurde gelöscht - skip board update`);
            return;
        }
        
        // ⚡ v4.2: DEBUG - Was kommt an?
        // console.log(`🔍 upsertBoardFromNostr DEBUG:`, {
        //     id: boardProps.id,
        //     name: boardProps.name,
        //     updatedAt: boardProps.updatedAt,
        //     updatedAtType: typeof boardProps.updatedAt
        // });
        
        // ⚡ Konvertiere ColumnProps zu kompaktem Format
        const columns = boardProps.columns?.map(c => ({
            id: c.id || '',
            name: c.name,
            color: c.color
        }));
        
        // ⚡ FIX v4.3: Maintainers VOR dem Update merken (für Subscription-Restart)
        const previousMaintainers = [...(this.board.maintainers || [])];
        
        const isUpdate = BoardOperations.upsertBoardFromNostr(this.board, {
            id: boardProps.id,
            eventId: boardProps.eventId,
            name: boardProps.name,
            description: boardProps.description,
            tags: boardProps.tags,
            repos: boardProps.repos,
            keyId: boardProps.keyId,
            columns, // ⚡ NEU: Spalten-Sync
            author: boardProps.author,
            maintainers: boardProps.maintainers, // ⚡ CRITICAL FIX: Sync maintainers from Nostr!
            followers: boardProps.followers, // ⚡ CRITICAL FIX: Sync followers from Nostr!
            publishState: boardProps.publishState,
            updatedAt: boardProps.updatedAt  // ⚡ v4.1: Timestamp MUSS weitergegeben werden!
        });
        
        if (isUpdate) {
            // Board-Metadaten + Spalten wurden aktualisiert
            // ⚡ CRITICAL: _columnOrder muss synchronisiert werden!
            this._columnOrder = this.board.columns.map(c => c.id);

            const flushedCards = this.flushAllPendingCardsForExistingColumns();
            
            // ⚡ v4.3 FIX: Board-Metadaten MÜSSEN in localStorage gespeichert werden!
            // Ohne saveToStorage() gehen Maintainers/Columns/Name nach Reload verloren.
            // publish: false verhindert Nostr-Publishing (kein Echo-Loop).
            // Die alte v4.1 Strategie (KEIN save) war zu aggressiv und verursachte
            // den Collaboration-Bug: Editor konnte Änderungen des Owners nicht sehen.
            this.triggerUpdate({ publish: false });
            
            // ⚡ v4.3 FIX: Subscription bei Maintainer-Änderung neu starten
            // Damit neue Editoren Card-Events empfangen/senden können
            const currentMaintainers = this.board.maintainers || [];
            const maintainersChanged = 
                previousMaintainers.length !== currentMaintainers.length ||
                previousMaintainers.some((m, i) => m !== currentMaintainers[i]);
            
            if (maintainersChanged) {
                console.log('[BoardStore] 🔄 Maintainers changed via Nostr - restarting subscription');
                this.subscribeToNostrUpdates();
            }
            
            // ⚡ v4.3 FIX: Shared-Board-Cache aktualisieren falls Board dort gelistet ist
            const cachedIndex = this.cachedSharedBoards.findIndex(b => b.id === boardProps.id);
            if (cachedIndex !== -1) {
                this.cachedSharedBoards[cachedIndex] = {
                    ...this.cachedSharedBoards[cachedIndex],
                    name: this.board.name,
                    description: this.board.description,
                    updatedAt: this.board.updatedAt 
                        ? (typeof this.board.updatedAt === 'string' 
                            ? new Date(this.board.updatedAt).getTime() 
                            : this.board.updatedAt)
                        : undefined
                };
            }
        } else {
            // Nicht geöffnetes Board: BoardOperations hat es bereits gespeichert
            // (gespeicherte Karten bleiben erhalten, neu nur wenn noch nichts im Storage war).
            this.boardIds = BoardStorage.loadBoardIds();
            this.updateTrigger++;
        }
    }

    // ============================================================================
    // BOARD SNAPSHOTS / VERSION HISTORY (Phase 1.5)
    // ============================================================================

    /**
     * 🔖 Creates a manual snapshot of the current board state
     * 
     * Publishes a Kind 30303 event to Nostr containing the complete board data.
     * Snapshots are non-replaceable, so each snapshot is a permanent record.
     * 
     * @param label - User-provided label/description for this version
     * @returns True if snapshot was created successfully
     * 
     * @example
     * ```typescript
     * await boardStore.createManualSnapshot('Before big refactor');
     * await boardStore.createManualSnapshot('Version 1.0 release');
     * ```
     */
    public async createManualSnapshot(label: string): Promise<boolean> {
        if (!this.nostrIntegration) {
            console.error('[BoardStore] ❌ Nostr not initialized - cannot create snapshot');
            return false;
        }

        if (!this.board) {
            console.error('[BoardStore] ❌ No board loaded - cannot create snapshot');
            return false;
        }

        try {
            const snapshotId = await this.nostrIntegration.publishSnapshot(
                this.board,
                label,
                'manual'
            );

            if (snapshotId) {
                console.log(`✅ [BoardStore] Snapshot "${label}" created: ${snapshotId}`);
                return true;
            } else {
                console.error('[BoardStore] ❌ Snapshot creation failed - no ID returned');
                return false;
            }
        } catch (error) {
            console.error('[BoardStore] ❌ Failed to create snapshot:', error);
            return false;
        }
    }

    /**
     * 🔍 Loads all snapshots for the current board from Nostr
     * 
     * @returns Array of snapshots sorted by timestamp (newest first)
     */
    public async loadSnapshots(): Promise<Array<{
        id: string;
        label: string;
        timestamp: number;
        reason: string;
        cardCount: number;
        columnCount: number;
        createdBy: string;
        boardData: any;
    }>> {
        if (!this.nostrIntegration) {
            console.error('[BoardStore] ❌ Nostr not initialized - cannot load snapshots');
            return [];
        }

        if (!this.board) {
            console.error('[BoardStore] ❌ No board loaded - cannot load snapshots');
            return [];
        }

        const boardAuthor = this.board.author || authStore.getPubkey() || '';
        
        if (!boardAuthor) {
            console.error('[BoardStore] ❌ No board author - cannot load snapshots');
            return [];
        }

        try {
            const snapshots = await this.nostrIntegration.loadSnapshots(
                this.board.id,
                boardAuthor
            );
            
            console.log(`✅ [BoardStore] Loaded ${snapshots.length} snapshot(s)`);
            return snapshots;
        } catch (error) {
            console.error('[BoardStore] ❌ Failed to load snapshots:', error);
            return [];
        }
    }

    /**
     * 🔄 Restores the board to a previous snapshot
     * 
     * This will:
     * 1. Create a backup snapshot of current state (before_restore)
     * 2. Replace current board data with snapshot data
     * 3. Save to localStorage
     * 4. Publish updated board to Nostr
     * 
     * @param snapshotId - The event ID of the snapshot to restore
     * @returns True if restore was successful
     */
    public async rollbackToSnapshot(snapshotId: string): Promise<boolean> {
        if (!this.nostrIntegration) {
            console.error('[BoardStore] ❌ Nostr not initialized - cannot rollback');
            return false;
        }

        if (!this.board) {
            console.error('[BoardStore] ❌ No board loaded - cannot rollback');
            return false;
        }

        try {
            // 1. Fetch the snapshot
            const snapshot = await this.nostrIntegration.fetchSnapshotById(snapshotId);
            
            if (!snapshot || !snapshot.boardData) {
                console.error(`[BoardStore] ❌ Snapshot ${snapshotId} not found or invalid`);
                return false;
            }

            console.log(`🔄 [BoardStore] Restoring to snapshot "${snapshot.label}"...`);

            // 2. Create backup of current state (before_restore)
            await this.nostrIntegration.publishSnapshot(
                this.board,
                `Backup vor Wiederherstellung: ${snapshot.label}`,
                'before_restore'
            );
            console.log(`💾 [BoardStore] Backup snapshot created`);

            // 3. Reconstruct board from snapshot data
            const { Board } = await import('../classes/BoardModel.js');
            const restoredBoard = new Board(snapshot.boardData);
            
            // Preserve the original board ID (don't use snapshot's ID)
            const originalId = this.board.id;
            restoredBoard.id = originalId;

            // 4. Replace current board
            this.board = restoredBoard;
            
            // 5. Save to localStorage
            BoardStorage.saveBoard(this.board);
            
            // 6. Update UI
            this.triggerUpdate({ publish: true });

            console.log(`✅ [BoardStore] Board restored to snapshot "${snapshot.label}"`);
            console.log(`   📊 Cards: ${snapshot.boardData.columns?.reduce((sum: number, col: any) => sum + (col.cards?.length || 0), 0) || 0}`);
            console.log(`   📁 Columns: ${snapshot.boardData.columns?.length || 0}`);

            return true;
        } catch (error) {
            console.error('[BoardStore] ❌ Failed to rollback to snapshot:', error);
            return false;
        }
    }

    /**
     * 🔖 Creates an automatic snapshot before a destructive operation
     * 
     * Called automatically before:
     * - Import operations (importBoardFromJson)
     * - Major board restructuring
     * 
     * @param reason - The reason for the snapshot
     * @returns True if snapshot was created successfully
     */
    public async createAutoSnapshot(reason: 'before_import' | 'auto_save'): Promise<boolean> {
        if (!this.nostrIntegration || !this.board) {
            return false;
        }

        const labelMap = {
            'before_import': 'Automatisches Backup vor Import',
            'auto_save': 'Automatisches Backup',
        };

        try {
            const snapshotId = await this.nostrIntegration.publishSnapshot(
                this.board,
                labelMap[reason],
                reason
            );

            return !!snapshotId;
        } catch (error) {
            console.error('[BoardStore] ⚠️ Auto-snapshot failed:', error);
            return false;
        }
    }
    
    /**
     * ⚡ HELPER: Refresh board list after external deletion
     * 
     * Called when deletion event received from another device
     */
    public refreshBoardList(): void {
        this.boardIds = BoardStorage.loadBoardIds();
        console.log(`🔄 Board list refreshed: ${this.boardIds.length} boards`);

        // Refresh ist READ-ONLY: UI update ohne triggerUpdate()-Side-Effects.
        this.updateTrigger++;
    }
    
    /**
     * ⚡ HELPER: Switch to another board after active board was deleted
     * 
     * Called when deletion event received for currently active board
     * 
     * @param deletedBoardId - ID of deleted board
     */
    public switchToAnotherBoardAfterDeletion(deletedBoardId: string): void {
        console.log(`⚠️ Active board ${deletedBoardId} was deleted - switching to another board`);
        
        // Refresh board list (might have changed)
        this.refreshBoardList();
        
        if (this.boardIds.length > 0) {
            // Switch to first available board
            const firstBoardId = this.boardIds[0];
            console.log(`🔄 Switching to first available board: ${firstBoardId}`);
            this.loadBoard(firstBoardId);
            
            // ⚡ FIX: Expliziter triggerUpdate() nach Board-Wechsel
            // Grund: loadBoard() ruft nur updateTrigger++ auf, aber nach deleteBoard()
            // muss die UI sofort aktualisiert werden (sonst wird gelöschtes Board noch angezeigt)
            // publish: false → kein Nostr-Publishing (Board wurde nur geladen, nicht geändert)
            this.triggerUpdate({ publish: false });
            console.log(`✅ UI forced update after board switch`);
        } else {
            // No boards left → create new empty board
            console.log(`📝 No boards left, creating new empty board`);
            this.createBoard('Neues Board', 'Automatisch erstellt nach Board-Löschung');
        }
    }
}

// ============================================================================
// SINGLETON EXPORT
// ============================================================================

export const boardStore = new BoardStore();
