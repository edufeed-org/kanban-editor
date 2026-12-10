// src/lib/classes/BoardModel.ts

import { generateDTag, generateTimestamp } from '../utils/idGenerator.js';
import { BoardRole } from '../types/sharing.js';

// ============================================================================
// INTERFACES UND TYPEN
// ============================================================================

export type PublishState = 'private' | 'published' | 'encrypted';

export type IssueStatus = 'open' | 'draft' | 'resolved' | 'closed';

export interface TrackedRef {
    kind: number;
    eventId: string;
    relay?: string;
    repo?: string; // "30617:<pubkey>:<identifier>", filled when the issue was read
    repoName?: string;
    author?: string; // hex pubkey of the issue opener, filled when the issue was read
    status?: IssueStatus;
    assignees?: string[]; // hex pubkeys, filled when the issue was read (local only, like status)
    reviewers?: string[]; // hex pubkeys, PRs and patches only (local only)
    maintainers?: string[]; // repo owner + maintainers, who may change the assignees
    links?: { id: string; pubkey: string; kind: number; subject: string; status: IssueStatus }[]; // issue: linked PRs, PR: linked issues (local only)
    unreachable?: boolean;
}

export interface RepoLink {
    coord: string;
    relay?: string;
}

/** Columns of a new issue board (the Inbox is its backlog). */
export const ISSUE_BOARD_COLUMNS = ['To Do', 'In Progress', 'Review', 'Done'];

// Basis-Interface für alle Elemente, die eine Nostr-d-tag-ID benötigen
export interface NostrElement {
    id: string;
}

export interface Comment extends NostrElement {
    text: string;
    author: string; // Nostr Public Key (hex pubkey)
    authorName?: string; // 🆕 Display Name (optional, für UI)
    createdAt: string; // ISO 8601
    eventId?: string; // ← NEU: Nostr Event-ID (für published comments & deduplizierung)
    syncStatus?: 'local' | 'syncing' | 'synced' | 'failed'; // ← NEU: Publishing-Status
}

export interface Link extends NostrElement {
    url: string;
    title: string;
}

export interface CardProps {
    id?: string;
    eventId?: string; // ← NEU: Actual Nostr event ID (für Deletion via NIP-09)
    heading: string;
    content?: string;
    color?: string;
    image?: string; // URL zum Kartenbild
    comments?: Comment[];
    labels?: string[];
    links?: Link[];
    attendees?: string[];
    tracked?: TrackedRef;
    publishState?: PublishState;
    author?: string; // Nostr Public Key (hex pubkey) - Ersteller der Karte
    authorName?: string; // ← NEU: Lesbar Display Name für UI (z.B. "Johan Amos Comenius")
    // ⚠️ NOSTR-SPECIFIC: Metadaten für Echtzeit-Synchronisation
    rank?: number; // Position in der Spalte (aus Nostr Event "rank"-Tag)
    columnId?: string; // Spalten-ID (aus Nostr Event "s"-Tag - muss Column-ID sein, nicht Name!)
    boardRef?: string; // Board-Referenz (aus "a"-Tag, Format: "30301:pubkey:board-id")
    // ⚡ v4.3: Timestamps for Last-Write-Wins and Merge-System (same pattern as BoardProps)
    createdAt?: number | string; // Unix timestamp (from Nostr event.created_at) or ISO string
    updatedAt?: string; // ISO string for LWW timestamp comparison
}

export interface ColumnProps {
    id?: string;
    name: string;
    color?: string;
    cards?: CardProps[];
}

export interface BoardProps {
    id?: string;
    eventId?: string; // ← NEU: Actual Nostr event ID
    name: string;
    description?: string;
    columns?: ColumnProps[];
    publishState?: PublishState;
    author?: string; // Nostr Public Key (hex pubkey)
    authorName?: string; // 🆕 Display Name (optional, für UI)
    maintainers?: string[]; // ← NEU: Nostr pubkeys mit Edit-Berechtigung
    followers?: string[]; // ← NEU: Nostr pubkeys mit Viewer-Berechtigung (NIP-51)
    createdAt?: number;
    updatedAt?: string; // ⚡ v4.0: ISO string für Last-Write-Wins
    lastAccessedAt?: string; // ✅ NEW (REFACTORING): Moved from metadata
    hasUnseenChanges?: boolean; // ✅ NEW (REFACTORING): Moved from metadata
    tags?: string[];
    ccLicense?: string;
    repos?: RepoLink[];
    keyId?: string; // shared encrypted board: pubkey of the current board key (public "ek" tag)
}

export interface AIAction {
    type: 'add_card' | 'update_card' | 'move_card' | 'split_card' | 'add_column' | 'delete_card';
    [key: string]: any;
}

// ============================================================================
// CARD KLASSE
// ============================================================================

export class Card {
    public id: string;
    public eventId?: string; // ← NEU: Actual Nostr event ID
    public heading: string;
    public content?: string;
    public color?: string;
    public image?: string; // URL zum Kartenbild
    public comments: Comment[] = [];
    public labels: string[] = [];
    public links: Link[] = [];
    public attendees: string[] = [];
    public tracked?: TrackedRef;
    public publishState: PublishState = 'private';
    public author?: string; // Nostr Public Key (hex pubkey) - Ersteller der Karte
    public authorName?: string; // ← NEU: Lesbar Display Name für UI
    public rank?: number; // Position in der Spalte (aus Nostr Event "rank"-Tag, für deterministische Sortierung)
    public createdAt: string;
    public updatedAt: string;

    constructor(props: CardProps) {
        this.id = props.id || generateDTag('card');
        this.eventId = props.eventId; // ← NEU: eventId laden
        this.heading = props.heading;
        this.content = props.content;
        this.color = props.color;
        this.image = props.image;
        this.comments = props.comments || [];
        this.labels = props.labels || [];
        this.links = props.links || [];
        this.attendees = props.attendees || [];
        this.tracked = props.tracked;
        this.publishState = props.publishState || 'private';
        this.author = props.author;
        this.authorName = props.authorName; // ← NEU: authorName laden
        this.rank = props.rank; // ⚡ Position in Spalte für deterministische Sortierung nach Nostr-Load
        
        // ⚡ v4.3: Use props.createdAt if available (from Nostr event)
        // Same pattern as Board Constructor - enables LWW and Merge-System
        if (props.createdAt !== undefined) {
            this.createdAt = typeof props.createdAt === 'number'
                ? new Date(props.createdAt * 1000).toISOString()
                : props.createdAt;
        } else {
            this.createdAt = generateTimestamp();
        }
        
        this.updatedAt = props.updatedAt || this.createdAt;
        
        // Debug logging for timestamp tracking
        // if (props.updatedAt || props.createdAt) {
        //     console.log(`🔍 Card Constructor DEBUG:`);
        //     console.log(`  cardId:`, this.id);
        //     console.log(`  heading:`, this.heading);
        //     console.log(`  props.createdAt:`, props.createdAt);
        //     console.log(`  props.updatedAt:`, props.updatedAt);
        //     console.log(`  this.createdAt:`, this.createdAt);
        //     console.log(`  this.updatedAt:`, this.updatedAt);
        // }
    }

    update(props: Partial<CardProps>): void {
        if (props.heading !== undefined) this.heading = props.heading;
        if (props.content !== undefined) this.content = props.content;
        if (props.color !== undefined) this.color = props.color;
        if (props.image !== undefined) this.image = props.image;
        if (props.labels !== undefined) this.labels = props.labels;
        if (props.links !== undefined) this.links = props.links;
        if (props.attendees !== undefined) this.attendees = props.attendees;
        if (props.tracked !== undefined) this.tracked = props.tracked;
        if (props.publishState !== undefined) this.publishState = props.publishState;
        if (props.author !== undefined) this.author = props.author;
        if (props.authorName !== undefined) this.authorName = props.authorName; // ← NEU

        // ✅ FIXED: Respect updatedAt from props (e.g., Nostr events), or generate new
        this.updatedAt = props.updatedAt !== undefined ? props.updatedAt : generateTimestamp();
    }

    setPublishState(state: PublishState): void {
        this.publishState = state;
        this.updatedAt = generateTimestamp();
    }

    addComment(text: string, author: string, authorName?: string): void {
        const comment: Comment = {
            id: generateDTag('comment') || `comment-${Date.now()}-${Math.random()}`, // ← Fallback für Safety
            text,
            author,
            authorName, // ← NEU: Display name speichern (optional)
            createdAt: generateTimestamp()
        };
        // WICHTIG: Reassigniere das Array für Svelte 5 Reaktivität
        this.comments = [...this.comments, comment];
    }

    deleteComment(commentId: string): void {
        this.comments = this.comments.filter(comment => comment.id !== commentId);
    }

    getContextData(): Omit<CardProps, 'comments' | 'links' | 'attendees'> & {
        comments: Comment[], // ⚡ FIX: Vollständige Comment-Objekte statt nur text+author!
        links: { url: string; title: string }[],
        attendees: string[]
    } {
        return {
            id: this.id,
            eventId: this.eventId, // ← NEU: eventId serialisieren!
            rank: this.rank,
            heading: this.heading,
            content: this.content,
            color: this.color,
            image: this.image,
            labels: this.labels,
            publishState: this.publishState,
            author: this.author, // ← ✅ FIXED: author hinzugefügt!
            authorName: this.authorName, // ← NEU: authorName serialisieren!
            createdAt: this.createdAt, // ← CRITICAL: Timestamps für Serialisierung
            updatedAt: this.updatedAt, // ← CRITICAL: Timestamps für Serialisierung
            comments: this.comments, // ⚡ FIX: Komplette Comments mit id, eventId, createdAt, syncStatus!
            links: this.links.map(l => ({ url: l.url, title: l.title })),
            attendees: this.attendees, // ← ✅ FIXED: attendees serialisieren!
            tracked: this.tracked
        };
    }
}

// ============================================================================
// COLUMN KLASSE
// ============================================================================

export class Column {
    public id: string;
    public name: string;
    public color?: string;
    public cards: Card[] = [];

    constructor(props: ColumnProps) {
        this.id = props.id || generateDTag('column');
        this.name = props.name;
        this.color = props.color;
        this.cards = (props.cards || []).map(cardProps => new Card(cardProps));
    }

    update(props: Partial<ColumnProps>): void {
        if (props.name !== undefined) this.name = props.name;
        if (props.color !== undefined) this.color = props.color;
    }

    addCard(props: CardProps): Card {
        const card = new Card(props);
        // WICHTIG: Reassigniere das Array für Svelte 5 Reaktivität
        this.cards = [...this.cards, card];
        return card;
    }

    /**
     * Fügt ein bestehendes Card-Objekt hinzu (für moveCard-Operation)
     * @internal Nur von Board.moveCard() verwendet
     */
    appendCard(card: Card): void {
        // WICHTIG: Reassigniere das Array für Svelte 5 Reaktivität
        this.cards = [...this.cards, card];
    }

    deleteCard(cardId: string): void {
        this.cards = this.cards.filter(card => card.id !== cardId);
    }

    findCard(cardId: string): Card | undefined {
        return this.cards.find(card => card.id === cardId);
    }

    splitCard(sourceCardId: string, newCardsProps: CardProps[]): void {
        // Lösche die Quellkarte
        this.deleteCard(sourceCardId);

        // Füge die neuen Karten hinzu
        for (const cardProps of newCardsProps) {
            this.addCard(cardProps);
        }
    }

    getContextData(full: boolean = false): { id: string, name: string, color?: string, cards: any[] } {
        if (full) {
            return {
                id: this.id,
                name: this.name,
                color: this.color,
                cards: this.cards.map(card => card.getContextData())
            };
        } else {
            return {
                id: this.id,
                name: this.name,
                color: this.color,
                cards: this.cards.map(card => ({ id: card.id, heading: card.heading }))
            };
        }
    }
}

// ============================================================================
// BOARD KLASSE
// ============================================================================

export class Board {
    public id: string;
    public eventId?: string; // ← NEU: Actual Nostr event ID (for deletion)
    public name: string;
    public description?: string;
    public columns: Column[] = [];
    public publishState: PublishState = 'private';
    public author?: string; // Nostr Public Key (hex pubkey)
    public authorName?: string; // 🆕 Display Name (optional, für UI)
    public maintainers: string[] = []; // ← NEU: Array von Pubkeys mit Edit-Berechtigung
    public followers: string[] = []; // ← NEU: Array von Pubkeys mit Viewer-Berechtigung
    public createdAt: string;
    public updatedAt: string;
    public lastAccessedAt?: string; // ✅ NEW (REFACTORING): Moved from metadata
    public hasUnseenChanges: boolean; // ✅ NEW (REFACTORING): Moved from metadata
    public tags: string[] = [];
    public ccLicense: string = 'cc-by-4.0';
    public repos: RepoLink[] = [];
    public keyId?: string; // shared encrypted board: current board key (see src/lib/nostr/boardKeys.ts)

    constructor(props: BoardProps) {
        this.id = props.id || generateDTag('board');
        this.eventId = props.eventId; // ← NEU: Event-ID speichern
        this.name = props.name;
        this.description = props.description;
        this.columns = (props.columns || []).map(colProps => new Column(colProps));
        this.publishState = props.publishState || 'private';
        this.author = props.author;
        this.authorName = props.authorName; // 🆕 Display Name laden
        this.maintainers = props.maintainers || []; // ← NEU: Aus Props laden
        this.followers = props.followers || []; // ← NEU: Aus Props laden
        this.tags = props.tags || [];
        this.ccLicense = props.ccLicense || 'cc-by-4.0';
        this.repos = props.repos || [];
        this.keyId = props.keyId;
        
        // ✅ NEW (REFACTORING): Initialize new fields from metadata migration
        // ⚡ FIX: DON'T auto-generate lastAccessedAt - only use if provided!
        // This prevents race condition where all boards get same timestamp on load
        this.lastAccessedAt = props.lastAccessedAt; // undefined if not provided
        this.hasUnseenChanges = props.hasUnseenChanges ?? false;
        
        // ⚡ v4.3: FIX - Verwende props.createdAt falls vorhanden (von Nostr), sonst NOW
        // createdAt als number (Sekunden) → konvertiere zu ISO string
        if (props.createdAt !== undefined) {
            this.createdAt = typeof props.createdAt === 'number'
                ? new Date(props.createdAt * 1000).toISOString()
                : props.createdAt;
        } else {
            this.createdAt = generateTimestamp();
        }
        
        // ⚡ v4.0: Verwende updatedAt aus Props (falls von Nostr), sonst neu generieren
        this.updatedAt = props.updatedAt || this.createdAt;
        
        // ⚡ v4.2: DEBUG - Timestamp tracking
        // if (props.updatedAt || props.createdAt) {
        //     console.log(`🔍 Board Constructor DEBUG:`);
        //     console.log(`  props.createdAt:`, props.createdAt);
        //     console.log(`  props.updatedAt:`, props.updatedAt);
        //     console.log(`  this.createdAt:`, this.createdAt);
        //     console.log(`  this.updatedAt:`, this.updatedAt);
        // }
    }

    setPublishState(state: PublishState): void {
        this.publishState = state;
        this.updatedAt = generateTimestamp();
    }

    update(props: { name?: string; description?: string; tags?: string[]; ccLicense?: string; repos?: RepoLink[] }): void {
        if (props.name !== undefined) this.name = props.name;
        if (props.description !== undefined) this.description = props.description;
        if (props.tags !== undefined) this.tags = props.tags;
        if (props.ccLicense !== undefined) this.ccLicense = props.ccLicense;
        if (props.repos !== undefined) this.repos = props.repos;
        this.updatedAt = generateTimestamp();
    }

    /**
     * ✅ NEW (REFACTORING): Helper method to update lastAccessedAt
     * Called when a board is loaded/viewed
     */
    updateLastAccessed(): void {
        this.lastAccessedAt = generateTimestamp();
    }

    /**
     * ✅ NEW (REFACTORING): Helper method to mark board as changed
     * Called when Nostr events are received for this board
     */
    markAsChanged(): void {
        this.hasUnseenChanges = true;
    }

    /**
     * ✅ NEW (REFACTORING): Helper method to clear change notification
     * Called when user loads the board
     */
    clearChanges(): void {
        this.hasUnseenChanges = false;
    }

    /**
     * Überprüft, ob ein Pubkey ein Maintainer (Co-Editor) des Boards ist.
     * @param pubkey - Nostr pubkey (hex format)
     * @returns true wenn pubkey === author ODER in maintainers array enthalten
     */
    isMaintainer(pubkey?: string): boolean {
        if (!pubkey) return false;
        return pubkey === this.author || (this.maintainers || []).includes(pubkey);
    }

    /**
     * Prüft ob Nutzer Editor ist (Owner oder Maintainer)
     * @param pubkey - Nostr pubkey (hex format)
     * @returns true wenn pubkey Editor-Rechte hat
     */
    isEditor(pubkey?: string): boolean {
        return this.isMaintainer(pubkey);
    }

    /**
     * Prüft ob Nutzer Viewer ist (in Follow Set)
     * @param pubkey - Nostr pubkey (hex format)
     * @returns true wenn pubkey Viewer-Rechte hat (inklusive Editor automatisch)
     */
    isViewer(pubkey?: string): boolean {
        if (!pubkey) return false;
        // Editor sind automatisch auch Viewer
        if (this.isEditor(pubkey)) return true;
        // Prüfe Follow-Liste
        return this.followers.includes(pubkey);
    }

    /**
     * Ermittelt die Rolle eines Nutzers
     * @param pubkey - Nostr pubkey (hex format)
     * @returns BoardRole oder null wenn kein Zugriff
     */
    getUserRole(pubkey?: string): BoardRole | null {
        if (!pubkey) return null;
        
        // Owner
        if (pubkey === this.author) {
            return BoardRole.OWNER;
        }
        
        // Editor (Maintainer)
        if (this.isEditor(pubkey)) {
            return BoardRole.EDITOR;
        }
        
        // Viewer (Follower)
        if (this.isViewer(pubkey)) {
            return BoardRole.VIEWER;
        }
        
        return null; // Kein Zugriff
    }

    /**
     * Prüft ob Nutzer Board bearbeiten darf
     * Mindestens EDITOR-Rolle erforderlich
     */
    canEditBoard(pubkey?: string): boolean {
        return this.isEditor(pubkey);
    }

    /**
     * Prüft ob Nutzer Board löschen darf
     * Nur OWNER kann löschen
     */
    canDeleteBoard(pubkey?: string): boolean {
        return pubkey === this.author;
    }

    addColumn(props: ColumnProps): Column {
        const column = new Column(props);
        // WICHTIG: Reassigniere das Array für Svelte 5 Reaktivität
        this.columns = [...this.columns, column];
        return column;
    }

    deleteColumn(columnId: string): void {
        this.columns = this.columns.filter(column => column.id !== columnId);
    }

    findColumn(columnId: string): Column | undefined {
        return this.columns.find(column => column.id === columnId);
    }

    /** Column for a card's `s` tag: exact name, case-insensitive name, legacy column id; undefined on a miss. */
    findColumnByStatus(s: string | undefined): Column | undefined {
        if (s === undefined) return undefined;
        const key = s.toLowerCase();
        return this.columns.find(c => c.name === s)
            ?? this.columns.find(c => c.name.toLowerCase() === key)
            ?? this.columns.find(c => c.id === s);
    }

    /** Value for a card's `s`: the column name, or its id while the name is not unique (pre-v2 boards). */
    statusFor(column: Column): string {
        const key = column.name.trim().toLowerCase();
        const shared = this.columns.some(c => c !== column && c.name.trim().toLowerCase() === key);
        return shared ? column.id : column.name;
    }

    /**
     * Load paths: `s`, then the legacy `col_label`; on a miss an existing card keeps its column
     * (e.g. a move under a name the owner just renamed), only a new card goes to the first column.
     */
    resolveColumn(card: { id?: string; columnName?: string; legacyColumnName?: string }): Column {
        if (this.columns.length === 0) throw new Error(`Board ${this.id} has no columns`);
        return this.findColumnByStatus(card.columnName)
            ?? this.findColumnByStatus(card.legacyColumnName)
            ?? (card.id ? this.findCardAndColumn(card.id)?.column : undefined)
            ?? this.columns[0];
    }

    findCardAndColumn(cardId: string): { card: Card; column: Column } | null {
        for (const column of this.columns) {
            const card = column.findCard(cardId);
            if (card) {
                return { card, column };
            }
        }
        return null;
    }

    /**
     * Gibt alle Karten aus allen Spalten zurück
     * Nützlich für kaskadierende Löschung
     */
    getAllCards(): Card[] {
        const allCards: Card[] = [];
        for (const column of this.columns) {
            allCards.push(...column.cards);
        }
        return allCards;
    }

    moveCard(cardId: string, fromColId: string, toColId: string): void {
        const fromColumn = this.findColumn(fromColId);
        const toColumn = this.findColumn(toColId);

        if (!fromColumn || !toColumn) {
            throw new Error('Source or target column not found');
        }

        const card = fromColumn.findCard(cardId);
        if (!card) {
            throw new Error('Card not found in source column');
        }

        // ⚡ Wichtig für LWW: Ein Move ändert semantisch den Card-State (column/rank).
        // Ohne Timestamp-Update kann ein späteres Rehydrate (z.B. aus localStorage) die Move-Position verlieren.
        card.updatedAt = generateTimestamp();

        // Karte aus der Quellspalte entfernen (aber nicht löschen - die Instanz behalten!)
        fromColumn.deleteCard(cardId);

        // Das BESTEHENDE Card-Objekt zur Zielspalte hinzufügen (nicht mit Props rekonstruieren!)
        toColumn.appendCard(card);
    }

    getContextData(full: boolean = false): {
        id: string,
        eventId?: string, // ← NEU: Event-ID serialisieren!
        name: string,
        description: string,
        tags: string[],
        ccLicense: string,
        repos: RepoLink[],
        keyId?: string,
        publishState: PublishState,
        createdAt: string,
        updatedAt: string,
        lastAccessedAt?: string, // ✅ NEW (REFACTORING): Include in serialization (optional!)
        hasUnseenChanges: boolean, // ✅ NEW (REFACTORING): Include in serialization
        author?: string,
        authorName?: string, // ← NEU: Display name für Author!
        maintainers?: string[], // ← NEU: maintainers zur Return Type hinzugefügt!
        followers?: string[], // ← NEU: followers zur Return Type hinzugefügt!
        columns: any[]
    } {
        return {
            id: this.id,
            eventId: this.eventId, // ← NEU: Event-ID serialisieren!
            name: this.name,
            description: this.description || '',
            tags: this.tags,
            ccLicense: this.ccLicense,
            repos: this.repos,
            keyId: this.keyId,
            publishState: this.publishState,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
            lastAccessedAt: this.lastAccessedAt, // ✅ NEW (REFACTORING): Serialize new field
            hasUnseenChanges: this.hasUnseenChanges, // ✅ NEW (REFACTORING): Serialize new field
            author: this.author,
            authorName: this.authorName, // ← NEU: Display name serialisieren!
            maintainers: this.maintainers, // ← NEU: maintainers serialisieren!
            followers: this.followers, // ← NEU: followers serialisieren!
            columns: this.columns.map(col => col.getContextData(full))
        };
    }
}

// ============================================================================
// CHAT KLASSE (KI-CONTROLLER)
// ============================================================================

export interface ChatMessage {
    id: string;
    text: string;
    sender: 'user' | 'ai';
    type: 'message' | 'action';
    timestamp: string;
}

export class Chat {
    private board: Board;
    public messages: ChatMessage[] = [];

    constructor(board: Board) {
        this.board = board;
    }

    addMessage(text: string, sender: 'user' | 'ai', type: 'message' | 'action' = 'message'): void {
        const message: ChatMessage = {
            id: generateDTag('comment'),
            text,
            sender,
            type,
            timestamp: generateTimestamp()
        };
        // WICHTIG: Reassigniere das Array für Svelte 5 Reaktivität
        this.messages = [...this.messages, message];
    }

    sendPromptToAI(prompt: string, context?: Card | Column | Board): void {
        // Sammle Kontext-Daten
        let selectionContext;
        if (context) {
            if (context instanceof Card) {
                selectionContext = context.getContextData();
            } else if (context instanceof Column) {
                selectionContext = context.getContextData(true);
            } else if (context instanceof Board) {
                selectionContext = context.getContextData(true);
            }
        }

        const payload = {
            prompt,
            boardContext: this.board.getContextData(false),
            selectionContext
        };

        // Simuliere KI-Server-Aufruf (in einer echten App würde hier eine WebSocket/Nostr-Verbindung sein)
        console.log('KI-Payload:', JSON.stringify(payload, null, 2));

        // Füge die Nachricht zum Chat hinzu
        this.addMessage(prompt, 'user');
    }

    processAIAction(action: AIAction): void {
        this.addMessage(`AI Action: ${action.type}`, 'ai', 'action');

        try {
            switch (action.type) {
                case 'add_card':
                    if (action.columnId && action.cardProps) {
                        const column = this.board.findColumn(action.columnId);
                        if (column) {
                            column.addCard(action.cardProps);
                        }
                    }
                    break;

                case 'update_card':
                    if (action.cardId && action.updates) {
                        const result = this.board.findCardAndColumn(action.cardId);
                        if (result) {
                            result.card.update(action.updates);
                        }
                    }
                    break;

                case 'move_card':
                    if (action.cardId && action.fromColId && action.toColId) {
                        this.board.moveCard(action.cardId, action.fromColId, action.toColId);
                    }
                    break;

                case 'split_card':
                    if (action.columnId && action.sourceCardId && action.newCards) {
                        const column = this.board.findColumn(action.columnId);
                        if (column) {
                            column.splitCard(action.sourceCardId, action.newCards);
                        }
                    }
                    break;
            }

            this.addMessage(`Action "${action.type}" erfolgreich ausgeführt`, 'ai', 'action');
        } catch (error) {
            this.addMessage(`Fehler bei Action "${action.type}": ${error}`, 'ai', 'action');
        }
    }
}