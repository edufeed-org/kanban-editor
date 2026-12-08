// src/lib/stores/boardstore/storage.ts
// localStorage Verwaltung für Boards

import { Board, type BoardProps } from '../../classes/BoardModel.js';
import { generateTimestamp } from '../../utils/idGenerator.js';
import { authStore } from '../authStore.svelte.js';
import { isBoardTombstoned, tombstoneBoard } from './deletedBoards.js';

export class BoardStorage {
    /**
     * ✅ REFACTORING (10. Nov 2025): Extract Board IDs from localStorage Keys
     * 
     * ALTE METHODE: Liest aus kanban-boards-metadata
     * NEUE METHODE: Extrahiert IDs aus localStorage Keys direkt
     * 
     * Vorteile:
     * - Auto-Discovery: Boards von Nostr erscheinen automatisch
     * - Robustheit: Kein einzelner Key kann alles brechen
     * - Single Source of Truth: Boards enthalten alle ihre Daten
     * 
     * Neue Struktur:
     *   - kanban-{id} (volle Board-Daten, alle Felder inkl. lastAccessedAt)
     *   - KEIN kanban-boards-metadata mehr!
     */
    public static loadBoardIds(): string[] {
        if (typeof window === 'undefined') return [];
        
        try {
            // Get all localStorage keys
            const allKeys = Object.keys(localStorage);
            
            // Filter for board keys: "kanban-{id}" but NOT config/settings/metadata/backup
            const boardKeys = allKeys.filter(key => {
                // Must start with "kanban-"
                if (!key.startsWith('kanban-')) return false;
                
                // Extract ID part (after "kanban-")
                const id = key.replace('kanban-', '');
                
                // Exclude non-board keys
                if (id === 'config') return false;
                if (id === 'config-merged') return false;
                if (id === 'settings') return false;
                if (id === 'boards-list') return false;
                // ✅ Anti-Resurrection: Tombstone registry is NOT a board
                if (id === 'deleted-boards-v1') return false;
                if (id.startsWith('deleted-boards-')) return false;
                if (id.startsWith('config-')) return false;
                if (id.includes('-metadata')) return false;
                if (id.includes('-backup')) return false;
                if (id.includes('-migrated')) return false;
                
                // Board IDs should have minimum length (generated IDs are long)
                // This filters out accidentally created short keys
                if (id.length < 10) return false;
                
                return true;
            });
            
            // Extract board IDs from keys (remove "kanban-" prefix)
            const boardIds = boardKeys
                .map(key => key.replace('kanban-', ''))
                .filter(id => id && id.length > 0) // ✅ Extra safety: filter empty strings
                .filter(id => !isBoardTombstoned(id)); // ✅ Anti-Resurrection: Deleted boards stay deleted
            
                        
            return boardIds;
            
        } catch (error) {
            console.warn('⚠️ Fehler beim Laden der Board-IDs:', error);
            return [];
        }
    }

    /**
     * ⚠️ DEPRECATED (11.12.2025): loadMostRecentBoard() removed
     * 
     * Reason: Duplicate logic with getAllBoardsMetadata() which already sorts
     * boards by lastAccessed. Using getAllBoardsMetadata()[0] is the single
     * source of truth for board ordering.
     * 
     * Migration: Use getAllBoardsMetadata(boardIds)[0].id instead
     */

    /**
     * Rekonstruiert ein Board-Objekt aus JSON-Daten
     */
    public static reconstructBoard(data: any): Board {
        const isHexPubkey = (value: unknown): value is string =>
            typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

        // Migration: author soll ein hex pubkey sein. Wenn legacy/Display-Name drinsteht,
        // dann als authorName behalten und author heuristisch ableiten.
        let author: string | undefined = data.author;
        let authorName: string | undefined = data.authorName;

        if (typeof author === 'string' && author.length > 0 && !isHexPubkey(author)) {
            // 'anonymous' ist ein valider legacy Zustand (z.B. Demo/Offline) – nicht warnen.
            if (author !== 'anonymous') {
                // Preserve human-readable legacy author as display name
                authorName = authorName || author;
            }

            // Try to infer a canonical pubkey.
            const maintainers = Array.isArray(data.maintainers) ? data.maintainers : [];
            const maintainerPubkeys = maintainers.filter(isHexPubkey);

            let inferredAuthor: string | undefined;
            if (maintainerPubkeys.length === 1) {
                inferredAuthor = maintainerPubkeys[0];
            } else {
                const me = authStore?.getPubkeySafe?.();
                if (isHexPubkey(me) && maintainerPubkeys.includes(me)) {
                    inferredAuthor = me;
                } else if (isHexPubkey(me) && maintainerPubkeys.length === 0) {
                    inferredAuthor = me;
                }
            }

            if (inferredAuthor) {
                if (author !== 'anonymous') {
                    console.warn(
                        `⚠️ MIGRATION: Board author '${author}' ist kein Pubkey-Format, setze author auf inferred pubkey ${inferredAuthor.slice(0, 16)}...`
                    );
                }
                author = inferredAuthor;
            } else {
                if (author !== 'anonymous') {
                    console.warn(`⚠️ MIGRATION: Board author '${author}' ist kein Pubkey-Format, setze auf 'anonymous'`);
                }
                author = 'anonymous';
            }
        }
        
        const rawMaintainers: unknown[] = Array.isArray((data as any).maintainers) ? (data as any).maintainers : [];
        const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
        const authorStr = typeof author === 'string' ? author : undefined;
        const normalizedMaintainers: string[] = Array.from(
            new Set(rawMaintainers.filter(isNonEmptyString).filter(p => p !== authorStr))
        );

        const boardProps: BoardProps = {
            id: data.id,
            eventId: data.eventId, // ← NEU: Event-ID laden!
            name: data.name,
            description: data.description,
            publishState: data.publishState,
            author: author,
            authorName: authorName,
            // maintainers sind ausschließlich Co-Editoren (Owner darf hier NICHT auftauchen)
            maintainers: normalizedMaintainers,
            followers: data.followers || [],
            tags: data.tags || [],
            ccLicense: data.ccLicense || 'cc-by-4.0',
            repos: data.repos || [],
            keyId: data.keyId,
            // ISO strings only: a number would be read as Unix seconds by the constructor
            createdAt: typeof data.createdAt === 'string' ? data.createdAt : undefined,
            updatedAt: data.updatedAt, // ← KRITISCH: Timestamp MUSS aus localStorage kommen!
            lastAccessedAt: data.lastAccessedAt, // ✅ NEW (REFACTORING): Load from board
            hasUnseenChanges: data.hasUnseenChanges ?? false, // ✅ NEW (REFACTORING): Load from board
            columns: data.columns?.map((colData: any) => ({
                id: colData.id,
                name: colData.name,
                color: colData.color || 'slate',
                cards: colData.cards?.map((cardData: any) => ({
                    id: cardData.id,
                    eventId: cardData.eventId,
                    heading: cardData.heading,
                    content: cardData.content,
                    image: cardData.image,
                    color: cardData.color || 'slate',
                    author: cardData.author,
                    authorName: cardData.authorName,
                    comments: cardData.comments || [],
                    labels: cardData.labels || [],
                    links: cardData.links || [],
                    attendees: cardData.attendees || [],
                    tracked: cardData.tracked,
                    publishState: cardData.publishState || 'private',
                    rank: cardData.rank,
                    createdAt: typeof cardData.createdAt === 'string' ? cardData.createdAt : undefined,
                    updatedAt: cardData.updatedAt
                })) || []
            })) || []
        };
        
        return new Board(boardProps);
    }

    /**
     * Gibt Author sicher zurück (auch wenn authStore noch nicht initialisiert)
     * Wird von exportImport.ts für Fork-Semantik verwendet.
     */
    public static getSafeAuthor(): string {
        try {
            if (typeof window === 'undefined') {
                return 'anonymous';
            }
            
            const pubkey = authStore?.getPubkeySafe();
            
            if (pubkey) {
                console.log('✅ Author gefunden:', pubkey.slice(0, 16) + '...');
                return pubkey;
            }
            
            console.warn('⚠️ authStore nicht initialisiert oder kein User eingeloggt, nutze "anonymous"');
            return 'anonymous';
        } catch (error) {
            console.error('❌ Unerwarteter Fehler in getSafeAuthor():', error);
            return 'anonymous';
        }
    }

    /**
     * Speichert ein Board in localStorage
     */
    public static saveBoard(board: Board): void {
        if (typeof window === 'undefined') return;
        
        try {
            if (isBoardTombstoned(board.id)) {
                console.warn(`⛔ BoardStorage.saveBoard: Board ${board.id} ist als gelöscht markiert (tombstone) – skip persist`);
                return;
            }
            const data = board.getContextData(true);
            const storageKey = `kanban-${board.id}`;
            localStorage.setItem(storageKey, JSON.stringify(data));
            console.log('💾 Board in localStorage gespeichert:', storageKey);
        } catch (error) {
            console.warn('⚠️ Fehler beim Speichern in localStorage:', error);
        }
    }

    /**
     * Lädt ein spezifisches Board aus localStorage
     */
    public static loadBoard(boardId: string): Board | null {
        if (typeof window === 'undefined') return null;
        if (isBoardTombstoned(boardId)) return null;
        
        try {
            const storageKey = `kanban-${boardId}`;
            const stored = localStorage.getItem(storageKey);
            if (!stored) {
                // console.warn(`⚠️ Board ${boardId} nicht gefunden unter ${storageKey}`);
                return null;
            }
            
            const data = JSON.parse(stored);
            return BoardStorage.reconstructBoard(data);
        } catch (error) {
            console.error('❌ Fehler beim Laden von Board:', boardId, error);
            return null;
        }
    }

    /**
     * Aktualisiert lastAccessedAt für ein Board
     */
    public static updateLastAccessed(boardId: string): void {
        if (typeof window === 'undefined') return;
        if (isBoardTombstoned(boardId)) return;
        
        try {
            const storageKey = `kanban-${boardId}`;
            const stored = localStorage.getItem(storageKey);
            if (stored) {
                const data = JSON.parse(stored);
                data.lastAccessedAt = generateTimestamp();
                localStorage.setItem(storageKey, JSON.stringify(data));
            }
        } catch (error) {
            console.warn('⚠️ Fehler beim Aktualisieren von lastAccessedAt:', error);
        }
    }

    /**
     * Löscht ein Board aus localStorage
     */
    public static deleteBoard(boardId: string): boolean {
        if (typeof window === 'undefined') return false;
        
        try {
            // ✅ Anti-Resurrection: Persistente Tombstone setzen, bevor async Prozesse re-schreiben können
            tombstoneBoard(boardId);
            localStorage.removeItem(`kanban-${boardId}`);
            console.log('🗑️ Board gelöscht:', boardId);
            return true;
        } catch (error) {
            console.error('❌ Fehler beim Löschen von Board:', boardId, error);
            return false;
        }
    }

    /**
     * ✅ REFACTORING (10. Nov 2025): Load metadata from boards directly
     * 
     * ALTE METHODE: Liest aus kanban-boards-metadata
     * NEUE METHODE: Lädt Header-Daten direkt aus jedem Board
     * 
     * Performance: Nur Header-Daten laden (nicht columns/cards)
     * Single Source of Truth: Boards enthalten ihre eigenen Metadaten
     */
    public static getAllBoardsMetadata(boardIds: string[]): Array<{ 
        id: string; 
        name: string; 
        description?: string; 
        createdAt: number; 
        updatedAt?: number;
        lastAccessed?: number; // ✅ NEW: From board.lastAccessedAt
        hasUnseenChanges?: boolean; // ✅ NEW: From board.hasUnseenChanges
        author?: string;
        maintainers?: string[];
        publishState?: string;
    }> {
        if (typeof window === 'undefined') return [];
        
        // ✅ Filter out invalid IDs (undefined, null, empty strings)
        // ✅ Filter out tombstoned IDs as defensive guard (even if caller passed them)
        const validIds = boardIds
            .filter(id => id && typeof id === 'string' && id.length > 0)
            .filter(id => !isBoardTombstoned(id));
        
        const boards = validIds.map(id => {
            try {
                const boardKey = `kanban-${id}`;
                const stored = localStorage.getItem(boardKey);
                
                if (!stored) {
                    console.warn(`⚠️ Board ${id} nicht gefunden in localStorage`);
                    return null;
                }
                
                const boardData = JSON.parse(stored);
                if (!boardData || typeof boardData !== 'object') {
                    console.warn(`⚠️ Board ${id} hat ungültiges JSON-Objekt in localStorage`);
                    return null;
                }
                
                // ✅ Parse timestamps correctly
                const parseTimestamp = (value: any): number => {
                    if (!value) return 0;
                    if (typeof value === 'number') return value;
                    if (typeof value === 'string') {
                        const parsed = new Date(value).getTime();
                        return isNaN(parsed) ? 0 : parsed;
                    }
                    return 0;
                };
                
                // Return LIGHTWEIGHT metadata (no columns/cards!)
                return {
                    // ✅ Source of truth: localStorage-Key. Stored JSON can be partial/corrupted.
                    id,
                    name: boardData.name || 'Unbenanntes Board',
                    description: boardData.description || '',
                    createdAt: parseTimestamp(boardData.createdAt) || Date.now(),
                    updatedAt: parseTimestamp(boardData.updatedAt),
                    lastAccessed: parseTimestamp(boardData.lastAccessedAt), // ✅ From board!
                    hasUnseenChanges: boardData.hasUnseenChanges ?? false,  // ✅ From board!
                    author: boardData.author,
                    maintainers: Array.isArray(boardData.maintainers) ? boardData.maintainers : [],
                    publishState: boardData.publishState
                };
                
            } catch (error) {
                console.error(`❌ Fehler beim Laden von Board ${id}:`, error);
                return null;
            }
        }).filter(meta => meta !== null) as Array<{
            id: string;
            name: string;
            description?: string;
            createdAt: number;
            updatedAt?: number;
            lastAccessed?: number;
            hasUnseenChanges?: boolean;
            author?: string;
            publishState?: string;
        }>;
        
        // Sort by lastAccessed (most recent first)
        return boards.sort((a, b) => (b.lastAccessed || b.updatedAt || 0) - (a.lastAccessed || a.updatedAt || 0));
    }
}
