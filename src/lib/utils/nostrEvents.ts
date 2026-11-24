// src/lib/utils/nostrEvents.ts
/**
 * Nostr Event Serialisierung & Deserialisierung
 *
 * Mappt zwischen:
 * - BoardModel Klassen (Board, Column, Card) ← Internal Model
 * - Nostr Events (Kind 30301, 30302, 1) ← External (Nostr Relays)
 *
 * Event Kinds:
 * - 30301: Board Event (Parametrized Replaceable)
 * - 30302: Card Event (Parametrized Replaceable)
 * - 1: Comment Event (Regular Note)
 * - 5: Event Deletion (NIP-09)
 *
 * Status: Phase 1.1 ROADMAP (Nostr Publishing)
 */

import type { EventTemplate, NostrEvent } from 'nostr-tools';
import * as nip19 from 'nostr-tools/nip19';
import { queryProfile } from 'nostr-tools/nip05';
import { query } from '$lib/nostr/pool';
import type { Board, Column, Card, Comment } from '../classes/BoardModel.js';
import type { BoardProps, CardProps, ColumnProps } from '../classes/BoardModel.js';

// ============================================================================
// CONSTANTS
// ============================================================================

export const EVENT_KINDS = {
  BOARD: 30301, // Board definition (replaceable)
  CARD: 30302, // Card definition (replaceable)
  SNAPSHOT: 30303, // Board snapshot/version (non-replaceable) - Phase 1.5
  COLUMN_ORDER_PATCH: 8571, // Column order patch (regular) - allows editors to sync column order without 30301 forks
  SHORTLINK: 30491, // URL shortener redirect (addressable) - maps slug → naddr
  COMMENT: 1, // Text note (regular)
  DELETION: 5, // Event deletion (NIP-09)
  SOFT_LOCK: 20001, // "Now editing" soft lock (ephemeral)
} as const;

// ============================================================================
// SHORTLINK LOCAL CACHE
// ============================================================================

const SHORTLINK_CACHE_KEY = 'nostr-shortlink-cache';

export interface ShortlinkCacheEntry {
  slug: string;
  naddr: string;
  authorPubkey: string;
  createdAt: number; // Unix timestamp ms
}

/**
 * Speichert ein Slug→naddr Mapping im lokalen Cache (localStorage).
 * Wird beim Publizieren eines Shortlinks aufgerufen, damit der gleiche
 * Browser den Shortlink sofort auflösen kann — auch wenn die Relays das
 * Event nicht indexieren.
 */
export function cacheShortlink(slug: string, naddr: string, authorPubkey: string): void {
  try {
    const cache = loadShortlinkCache();
    cache[slug] = { slug, naddr, authorPubkey, createdAt: Date.now() };
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SHORTLINK_CACHE_KEY, JSON.stringify(cache));
    }
    console.log(`[Shortlink-Cache] ✅ Cached: "${slug}" → ${naddr.slice(0, 30)}...`);
  } catch (error) {
    console.warn('[Shortlink-Cache] ⚠️ Cache write failed:', error);
  }
}

/**
 * Sucht einen Slug im lokalen Cache.
 * @returns Das gecachte Mapping oder null
 */
export function lookupShortlinkCache(slug: string): ShortlinkCacheEntry | null {
  try {
    const cache = loadShortlinkCache();
    return cache[slug] || null;
  } catch {
    return null;
  }
}

function loadShortlinkCache(): Record<string, ShortlinkCacheEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(SHORTLINK_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Löscht den gesamten lokalen Shortlink-Cache.
 * Hauptsächlich für Tests nützlich.
 */
export function clearShortlinkCache(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SHORTLINK_CACHE_KEY);
    }
  } catch { /* ignore */ }
}

// ============================================================================
// COLUMN ORDER PATCH (Kind 8571)
// ============================================================================

/**
 * Column order patch event.
 *
 * Motivation:
 * - Editors must not publish Board events (30301) because that would fork the board address.
 * - Column ordering is board-level state, but we still want editors to sync it collaboratively.
 *
 * Tags:
 * - a: Board address reference: "30301:<ownerPubkey>:<boardId>"
 * - order: ordered column ids (one tag, variable length) (optional)
 * - col: column metadata patch entries (repeatable): ["col", <colId>, <name>, <color>]
 * - updated_at_ms: millisecond timestamp for LWW
 * - del-card: card ids to remove (soft delete across collaborators)
 */
export function createColumnOrderPatchEvent(
  args: {
    boardId: string;
    boardAuthor: string;
    columnOrder?: string[];
    columns?: Array<{
      id: string;
      name?: string;
      color?: string;
    }>;
    deletedColumnIds?: string[];
    deletedCardIds?: string[];
    updatedAtMs?: number;
  }
): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.COLUMN_ORDER_PATCH, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  const updatedAtMs =
    typeof args.updatedAtMs === 'number' && Number.isFinite(args.updatedAtMs) && args.updatedAtMs > 0
      ? Math.floor(args.updatedAtMs)
      : Date.now();

  const cleanOrder = Array.from(
    new Set((args.columnOrder || []).filter((id) => typeof id === 'string' && id.length > 0))
  );

  const boardRef = `30301:${args.boardAuthor}:${args.boardId}`;
  event.tags = [
    // Convenience tag for subscription filters: allows `#d:[boardId]`.
    // (Still keep the canonical `a` tag as the primary reference.)
    ['d', args.boardId],
    ['a', boardRef],
    ['updated_at_ms', String(updatedAtMs)],
  ];

  if (cleanOrder.length > 0) {
    event.tags.push(['order', ...cleanOrder]);
  }

  const columns = Array.isArray(args.columns) ? args.columns : [];
  for (const col of columns) {
    const id = typeof col?.id === 'string' ? col.id : '';
    if (!id) continue;

    const name = typeof col?.name === 'string' ? col.name : '';
    const color = typeof col?.color === 'string' ? col.color : '';

    // Always emit 4 fields to support color-only patches (name can be empty string).
    // Consumers should treat empty name as "no name update".
    if (name !== '' || color !== '') {
      event.tags.push(['col', id, name, color]);
    }
  }

  const deletedColumnIds = Array.isArray(args.deletedColumnIds)
    ? args.deletedColumnIds.filter((id) => typeof id === 'string' && id.length > 0)
    : [];

  for (const id of deletedColumnIds) {
    event.tags.push(['del', id]);
  }

  const deletedCardIds = Array.isArray(args.deletedCardIds)
    ? args.deletedCardIds.filter((id) => typeof id === 'string' && id.length > 0)
    : [];

  for (const id of deletedCardIds) {
    event.tags.push(['del-card', id]);
  }

  // Content intentionally empty; all data lives in tags.
  event.content = '';
  return event;
}

// ============================================================================
// BOARD EVENT SERIALIZATION (Kind 30301)
// ============================================================================

/**
 * Konvertiert ein Board zu einem Nostr Event (Kind 30301)
 *
 * Event Structure:
 * ```
 * {
 *   kind: 30301,
 *   tags: [
 *     ["d", "board-id"],  // d-tag: unique identifier
 *     ["title", "Board Name"],
 *     ["description", "..."],
 *     ["state", "private|published"],
 *     ["col", "col-id", "Column Name", "order", "color"],
 *     ["col", "col-id-2", "Column Name 2", "order", "color"],
 *     ["p", "maintainer-pubkey"],  // co-editors (NIP-51)
 *     ["t", "tag1", "tag2"],  // tags for categorization
 *   ],
 *   content: "", // Empty or markdown description
 * }
 * ```
 */
export function boardToNostrEvent(board: Board): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.BOARD, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  // Build tags
  const tags: string[][] = [
    ['d', board.id],
    ['title', board.name],
  ];

  // Optional fields
  if (board.description) {
    tags.push(['description', board.description]);
  }

  if (board.publishState) {
    tags.push(['state', board.publishState]);
  }

  // Add columns as tags
  board.columns.forEach((column, index) => {
    tags.push([
      'col',
      column.id,
      column.name,
      String(index),
      column.color || '',
    ]);
  });

  // Add author (p-tag) - only if available
  const owner = board.author;
  if (owner) {
    // Convert display name to hex pubkey if needed (TODO: implement if storing names)
    tags.push(['p', owner]);
  }

  // Add maintainers (co-editors) – never include owner (sonst Owner erscheint als Editor)
  if (board.maintainers && board.maintainers.length > 0) {
    const uniqueMaintainers = Array.from(
      new Set(board.maintainers.filter(pubkey => typeof pubkey === 'string' && pubkey && pubkey !== owner))
    );
    uniqueMaintainers.forEach(pubkey => {
      tags.push(['p', pubkey]);
    });
  }

  // Add board tags
  if (board.tags && board.tags.length > 0) {
    tags.push(['t', ...board.tags]);
  }

  // Add CC License
  if (board.ccLicense) {
    tags.push(['license', board.ccLicense]);
  }

  event.tags = tags;
  event.content = board.description || ''; // Optional markdown description

  return event;
}

/**
 * Konvertiert ein Nostr Event zurück zu BoardProps
 */
export function nostrEventToBoard(event: NostrEvent): BoardProps {
  const tags = event.tags || [];

  // Extract d-tag (unique ID)
  const dTag = tags.find(t => t[0] === 'd');
  const id = dTag ? dTag[1] : event.id || '';

  // Store event ID for potential deletion reference
  const eventId = event.id;

  // Title / name
  const titleTag = tags.find(t => t[0] === 'title');
  const name = titleTag ? titleTag[1] : 'Unnamed Board';

  // Description (fallback: event.content)
  const descTag = tags.find(t => t[0] === 'description');
  const description = descTag ? descTag[1] : event.content || '';

  // Publish state
  const stateTag = tags.find(t => t[0] === 'state');
  const publishState = stateTag ? (stateTag[1] as any) : 'private';

  // p-tags (NIP-51 compliant): First p-tag is always the canonical owner (author)
  // Remaining p-tags are maintainers/editors
  // 🔴 CRITICAL FIX: Do NOT use event.pubkey as author, because when an editor
  // publishes an update, event.pubkey would be the editor, causing ownership to shift!
  const pTags = tags
    .filter(t => t[0] === 'p')
    .map(t => t[1])
    .filter((p): p is string => typeof p === 'string' && p.length > 0);

  const author = pTags.length > 0 ? pTags[0] : event.pubkey; // First p-tag is canonical owner
  const hasPTags = pTags.length > 0;

  // Maintainers = all p-tags except the first one (which is the owner)
  // Normalize: de-dup und Owner entfernen (Owner darf nicht in maintainers stehen)
  const maintainers = Array.from(
    new Set(pTags.slice(1).filter(p => p !== author))
  );
  
  // NOTE: Followers (viewers) come from separate Kind 30000 Follow Set events (NIP-51)
  // They should NOT be in the Kind 30301 event p-tags
  const followers: string[] = [];

  // Columns
  const colTags = tags.filter(t => t[0] === 'col');
  const columns: ColumnProps[] = colTags.map(colTag => ({
    id: colTag[1],
    name: colTag[2] || 'Untitled',
    color: colTag[4] || undefined,
    cards: [],
  }));

  // Board tags
  const tTag = tags.find(t => t[0] === 't');
  const boardTags = tTag ? tTag.slice(1) : [];

  // License
  const licenseTag = tags.find(t => t[0] === 'license');
  const ccLicense = licenseTag ? licenseTag[1] : 'cc-by-4.0';

  // Timestamp (Last-Write-Wins)
  const eventTimestamp = event.created_at || Math.floor(Date.now() / 1000);
  const updatedAt = new Date(eventTimestamp * 1000).toISOString();

  return {
    id,
    eventId,
    name,
    description,
    columns,
    publishState,
    author,
    // ⚡ CRITICAL: If p-tags are present, empty maintainers MUST clear local editors
    // (e.g., owner-only p-tags after editor removal)
    maintainers: hasPTags ? maintainers : undefined,
    followers: followers.length > 0 ? followers : undefined, // Populated from Kind 30000 Follow Set
    tags: boardTags,
    ccLicense,
    createdAt: eventTimestamp,
    updatedAt,
  };
}

// ============================================================================
// CARD EVENT SERIALIZATION (Kind 30302)
// ============================================================================

/**
 * Konvertiert eine Card zu einem Nostr Event (Kind 30302)
 *
 * Event Structure:
 * ```
 * {
 *   kind: 30302,
 *   tags: [
 *     ["d", "card-id"],  // d-tag: unique identifier
 *     ["a", "30301:board-author:board-id"],  // Reference to board
 *     ["s", "column-id"],  // PRIMARY: Column-ID (laut Kanban-NIP)
 *     ["col_label", "Column Name"],  // SECONDARY: Human-readable name
 *     ["title", "Card Title"],
 *     ["description", "..."],
 *     ["state", "private|published"],
 *     ["rank", "0"],  // Position in column
 *     ["image", "https://..."],  // Optional image
 *     ["p", "author-pubkey"],  // Card author
 *     ["label", "tag1", "tag2"],  // Card labels
 *   ],
 *   content: "", // Full description as markdown
 * }
 * ```
 * 
 * ⚠️ WICHTIG: columnId UND columnName müssen übergeben werden!
 * - columnId → s-Tag (PRIMARY, für eindeutige Zuordnung)
 * - columnName → col_label-Tag (SECONDARY, für Anzeige)
 */
export function cardToNostrEvent(
  card: Card,
  columnId: string,    // ⚠️ GEÄNDERT: War vorher columnName
  columnName: string,  // ⚠️ NEU: Für col_label Tag
  rank: number,
  boardRef: string // Format: "30301:author-pubkey:board-id"
): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.CARD, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  // Millisecond-precision timestamp for deterministic LWW under same-second created_at ties.
  // We store it as a custom tag because Nostr created_at is seconds resolution.
  // NOTE: created_at is still set/normalized by the signer/publish pipeline.
  const parsedUpdatedAtMs = card.updatedAt ? new Date(card.updatedAt).getTime() : 0;
  const updatedAtMs = Number.isFinite(parsedUpdatedAtMs) && parsedUpdatedAtMs > 0 ? parsedUpdatedAtMs : Date.now();

  const tags: string[][] = [
    ['d', card.id],
    ['a', boardRef], // Reference to board
    ['s', columnId], // PRIMARY: Column-ID (laut Kanban-NIP!)
    ['col_label', columnName], // SECONDARY: Human-readable name
    ['title', card.heading],
    ['rank', String(rank)],
    ['ts', String(updatedAtMs)], // Milliseconds timestamp for deterministic LWW (client-side)
  ];

  // Optional fields
  if (card.content) {
    tags.push(['description', card.content]);
  }

  if (card.publishState) {
    tags.push(['state', card.publishState]);
  }

  if (card.color) {
    tags.push(['color', card.color]);
  }

  // Image (Kartenbild-URL)
  if (card.image) {
    tags.push(['image', card.image]);
  }

  // Author (p-tag mit Role)
  if (card.author) {
    tags.push(['p', card.author, '', 'author']);
  }

  // Author Display Name (NIP-39 Pattern)
  if (card.authorName) {
    tags.push(['name', card.authorName]);
  }

  // Attendees (p-tags mit Role)
  if (card.attendees && card.attendees.length > 0) {
    card.attendees.forEach(attendee => {
      if (attendee !== card.author) {  // Nicht doppeln
        tags.push(['p', attendee, '', 'attendee']);
      }
    });
  }

  // Labels
  if (card.labels && card.labels.length > 0) {
    card.labels.forEach(label => {
      tags.push(['label', label]);
    });
  }

  // Links
  if (card.links && card.links.length > 0) {
    card.links.forEach(link => {
      tags.push(['r', link.url, link.title || '']);
    });
  }

  // Comments count (informational)
  if (card.comments && card.comments.length > 0) {
    tags.push(['comment-count', String(card.comments.length)]);
  }

  event.tags = tags;
  event.content = card.content || ''; // Markdown description

  // Keep created_at aligned to updatedAtMs (seconds precision). This reduces the chance of
  // local timestamps being ahead of incoming events when updates occur quickly.
  event.created_at = Math.floor(updatedAtMs / 1000);

  return event;
}

/**
 * Konvertiert ein Nostr Event zurück zu CardProps
 * 
 * ⚠️ WICHTIG: Gibt auch Nostr-Metadaten zurück (rank, columnId, boardRef)
 * Diese sind KRITISCH für Echtzeit-Synchronisation!
 */
export function nostrEventToCard(event: NostrEvent): CardProps {
  const tags = event.tags || [];

  // Extract d-tag
  const dTag = tags.find(t => t[0] === 'd');
  const id = dTag ? dTag[1] : event.id || '';

  // Extract title
  const titleTag = tags.find(t => t[0] === 'title');
  const heading = titleTag ? titleTag[1] : 'Untitled';

  // Extract description
  const descTag = tags.find(t => t[0] === 'description');
  const content = descTag ? descTag[1] : event.content || '';

  // Extract state
  const stateTag = tags.find(t => t[0] === 'state');
  const publishState = stateTag ? (stateTag[1] as any) : 'private';

  // Extract color
  const colorTag = tags.find(t => t[0] === 'color');
  const color = colorTag ? colorTag[1] : undefined;

  // Extract image
  const imageTag = tags.find(t => t[0] === 'image');
  const image = imageTag ? imageTag[1] : undefined;

  // Extract author (primary creator)
  const author = event.pubkey;

  // Extract author display name (NIP-39)
  const nameTag = tags.find(t => t[0] === 'name');
  const authorName = nameTag ? nameTag[1] : undefined;

  // Extract attendees (all p-tags with 'attendee' role, excluding author)
  const pTags = tags.filter(t => t[0] === 'p');
  const attendees = pTags
    .filter(t => t[3] === 'attendee')  // Nur attendee-Role
    .map(t => t[1]);

  // Extract labels
  const labelTags = tags.filter(t => t[0] === 'label');
  const labels = labelTags.map(t => t[1]);

  // Extract links
  // Nur http(s)-Links übernehmen (verhindert javascript:/data: URLs aus fremden Events)
  const linkTags = tags.filter(t => t[0] === 'r' && /^https?:/i.test(t[1] ?? ''));
  const links = linkTags.map(t => ({
    id: `link-${t[1]}`, // Generate ID
    url: t[1],
    title: t[2] || '',
  }));

  // ⚠️ NEU: Extract Nostr-Metadaten für Synchronisation
  // Board-Referenz (Format: "30301:pubkey:board-id")
  const aTag = tags.find(t => t[0] === 'a');
  const boardRef = aTag ? aTag[1] : undefined;

  // Column-ID (MUSS Column-ID sein, NICHT Name!)
  const sTag = tags.find(t => t[0] === 's');
  const columnId = sTag ? sTag[1] : undefined;
  
  // Column-Name (Fallback für Spalten-Matching wenn ID nicht passt)
  const colLabelTag = tags.find(t => t[0] === 'col_label');
  const columnName = colLabelTag ? colLabelTag[1] : undefined;

  // Position in der Spalte
  const rankTag = tags.find(t => t[0] === 'rank');
  const rank = rankTag ? parseInt(rankTag[1], 10) : undefined;

  // Millisecond timestamp (custom tag) for deterministic LWW.
  const tsTag = tags.find(t => t[0] === 'ts');
  const updatedAtMsRaw = tsTag ? parseInt(tsTag[1], 10) : NaN;
  const updatedAtMs = Number.isFinite(updatedAtMsRaw) && updatedAtMsRaw > 0 ? updatedAtMsRaw : undefined;

  return {
    id,
    eventId: event.id, // ← NEU: Actual event ID from Nostr
    heading,
    content,
    color,
    image, // ← NEU: Kartenbild-URL
    authorName, // ← NEU: Display Name
    labels: labels.length > 0 ? labels : undefined,
    links: links.length > 0 ? links : undefined,
    attendees: attendees.length > 0 ? attendees : undefined, // ← NEU: Zugeordnete User
    publishState,
    author,
    // ⚠️ NOSTR-METADATEN: Für Echtzeit-Sync
    boardRef,
    columnId,
    rank,
    // ⚡ v4.3: Extract timestamps from Nostr event for LWW and Merge-System
    createdAt: event.created_at,  // Unix timestamp (number)
    updatedAt: updatedAtMs
      ? new Date(updatedAtMs).toISOString()
      : (event.created_at
        ? new Date(event.created_at * 1000).toISOString()  // ISO string for comparison
        : new Date().toISOString()),  // Fallback to NOW if no timestamp
    // @ts-ignore - updatedAtMs is not in CardProps, but is used by LWW in handlers
    updatedAtMs,
    // @ts-ignore - columnName ist nicht in CardProps, aber wir brauchen es für Fallback-Matching
    columnName,
  };
}

// ============================================================================
// COMMENT EVENT SERIALIZATION (Kind 1)
// ============================================================================

/**
 * Erstellt ein Kommentar-Event (Kind 1 - Text Note)
 *
 * Event Structure:
 * ```
 * {
 *   kind: 1,
 *   tags: [
 *     ["a", "30302:card-author:card-id"],  // Reference to card
 *     ["e", "card-event-id", "", "reply"],  // Reference to event ID
 *     ["p", "card-author"],  // Mention card author
 *   ],
 *   content: "Comment text here",
 * }
 * ```
 */
export function createCommentEvent(
  text: string,
  cardRef: string, // Format: "30302:author-pubkey:card-id"
  cardEventId: string // Event ID of the card
): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.COMMENT, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  const tags: string[][] = [
    // Reference to replaceable card event
    // NOTE: The 3rd element is optional and ignored by #a filtering.
    ['a', cardRef, ''],
  ];

  // Add p-tag (mention the card author) for compatibility with common clients.
  // We derive the author from the addressable reference: "30302:<author>:<d-tag>".
  const parts = cardRef.split(':');
  const cardAuthor = parts.length >= 3 ? parts[1] : '';
  if (cardAuthor && cardAuthor !== 'unknown') {
    tags.push(['p', cardAuthor]);
  }

  // If we have the event ID, add reply reference
  if (cardEventId) {
    tags.push(['e', cardEventId, '', 'reply']);
  }

  event.tags = tags;
  event.content = text;

  return event;
}

/**
 * Erstellt einen Deletions-Event (Kind 5 - NIP-09)
 * Wird verwendet um Kommentare oder Cards zu löschen
 * 
 * @param targetIdentifier - Für regular events (Kind 1): die Event-ID
 *                          - Für replaceable events (Kind 30301/30302): "kind:pubkey:d-tag"
 * @param isReplaceableEvent - true für Kind 30301/30302 (nutzt 'a' tags), false für Kind 1 (nutzt 'e' tags)
 * @param reason - Optional: Grund für die Löschung
 */
export function createDeletionEvent(
  targetIdentifier: string,
  isReplaceableEvent: boolean = false,
  reason?: string,
  eventId?: string  // Optionale tatsächliche Event-ID
): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.DELETION, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  // NIP-09: Für replaceable events 'a' tags nutzen, für regular events 'e' tags
  if (isReplaceableEvent) {
    event.tags = [['a', targetIdentifier]];
    
    // ⚠️ NIP-09: 'k' tag für den Kind des zu löschenden Events SOLLTE hinzugefügt werden
    // Format: "30302:pubkey:d-tag" → Kind ist "30302"
    const kind = targetIdentifier.split(':')[0];
    if (kind) {
      event.tags.push(['k', kind]);
    }
    
    // ⚠️ FIX: Manche Relays brauchen AUCH die Event-ID ('e' tag)
    // für replaceable events, um sie zu löschen!
    if (eventId) {
      event.tags.push(['e', eventId]);
    }
  } else {
    event.tags = [['e', targetIdentifier]];
    
    // Für regular events ist der Kind nicht aus der ID extrahierbar
    // (müsste separat übergeben werden)
  }
  
  event.content = reason || 'Event deleted';

  return event;
}

/**
 * Erstellt einen Soft-Lock Event (Kind 20001)
 * Ephemeral event dass anzeigt wer gerade eine Karte bearbeitet
 */
export function createSoftLockEvent(
  cardId: string,
  cardEventId: string,
  ttlSeconds: number = 300 // 5 minutes default
): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.SOFT_LOCK, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  event.tags = [
    ['d', `lock-${cardId}`],
    ['e', cardEventId],
    ['expiration', String(Math.floor(Date.now() / 1000) + ttlSeconds)],
  ];
  event.content = `Now editing card: ${cardId}`;

  return event;
}

// ============================================================================
// UTILITIES
// ============================================================================

/**
 * Extrahiert die Board-Referenz aus einem Card-Event
 * Format: "30301:author-pubkey:board-id"
 */
export function extractBoardRef(cardEvent: NostrEvent): string | null {
  const aTag = cardEvent.tags?.find(t => t[0] === 'a');
  return aTag ? aTag[1] : null;
}

/**
 * Extrahiert die Column/Sektion aus einem Card-Event
 */
export function extractColumnName(cardEvent: NostrEvent): string | null {
  const sTag = cardEvent.tags?.find(t => t[0] === 's');
  return sTag ? sTag[1] : null;
}

/**
 * Extrahiert die Rank (Position) aus einem Card-Event
 */
export function extractRank(cardEvent: NostrEvent): number {
  const rankTag = cardEvent.tags?.find(t => t[0] === 'rank');
  return rankTag ? parseInt(rankTag[1], 10) : 0;
}

/**
 * Validiert ob ein Event gültig signiert ist
 */
export function validateEventSignature(event: NostrEvent): boolean {
  if (!event.sig || !event.pubkey) {
    console.warn('Event missing signature or pubkey');
    return false;
  }

  // TODO: Implement proper signature validation
  // For now just check that signature exists
  return true;
}

/**
 * Validiert ob die erforderlichen Tags vorhanden sind
 */
export function validateEventTags(event: NostrEvent, kind: number): boolean {
  const tags = event.tags || [];

  switch (kind) {
    case EVENT_KINDS.BOARD:
      // Must have d-tag and title
      return tags.some(t => t[0] === 'd') && tags.some(t => t[0] === 'title');

    case EVENT_KINDS.CARD:
      // Must have d-tag, a-tag (board ref), and title
      return (
        tags.some(t => t[0] === 'd') &&
        tags.some(t => t[0] === 'a') &&
        tags.some(t => t[0] === 'title')
      );

    case EVENT_KINDS.COMMENT:
      // Must have a-tag or e-tag
      return tags.some(t => t[0] === 'a' || t[0] === 'e');

    default:
      return true;
  }
}

// ============================================================================
// NIP-19 NADDR ENCODING/DECODING
// ============================================================================


/**
 * AddressPointer Interface für naddr encoding
 * (Explizit definiert für TypeScript-Kompatibilität)
 */
interface AddressPointer {
  kind: number;
  pubkey: string;
  identifier: string;
  relays?: string[];
}

/**
 * Erstellt eine shareable naddr-URL für ein Board
 * 
 * @param boardId - Die d-tag ID des Boards
 * @param authorPubkey - Der public key des Board-Autors (hex format)
 * @param relayHints - Optional: Relay-URLs für bessere Auffindbarkeit
 * @returns Die vollständige naddr-URL (z.B. /cardsboard/naddr1...)
 * 
 * @example
 * const shareUrl = createBoardNaddrUrl('my-board-id', 'abc123...', ['wss://relay.damus.io']);
 * // Returns: '/cardsboard/naddr1qqxnzd3e...'
 */
export function createBoardNaddrUrl(
  boardId: string,
  authorPubkey: string,
  relayHints?: string[]
): string {
  const naddr = createBoardNaddr(boardId, authorPubkey, relayHints);
  return `/cardsboard/${naddr}`;
}

/**
 * Erstellt einen naddr string für ein Board (ohne URL-Pfad)
 * 
 * @param boardId - Die d-tag ID des Boards
 * @param authorPubkey - Der public key des Board-Autors (hex format)
 * @param relayHints - Optional: Relay-URLs für bessere Auffindbarkeit
 * @returns Der naddr string (z.B. naddr1qqxnzd3e...)
 */
export function createBoardNaddr(
  boardId: string,
  authorPubkey: string,
  relayHints?: string[]
): string {
  const naddrData: AddressPointer = {
    kind: EVENT_KINDS.BOARD,
    pubkey: authorPubkey,
    identifier: boardId,
    relays: relayHints?.filter(r => r && r.startsWith('wss://'))
  };
  
  return nip19.naddrEncode(naddrData);
}

/**
 * Dekodiert eine naddr und gibt die Board-Informationen zurück
 * 
 * @param naddr - Der naddr string (mit oder ohne 'nostr:' prefix)
 * @returns Die dekodierten Board-Informationen oder null bei Fehler
 */
export function decodeBoardNaddr(naddr: string): {
  kind: number;
  pubkey: string;
  identifier: string;
  relays?: string[];
} | null {
  try {
    // Remove 'nostr:' prefix if present
    const cleanNaddr = naddr.replace(/^nostr:/, '');
    
    const decoded = nip19.decode(cleanNaddr);
    
    if (decoded.type !== 'naddr') {
      console.error('❌ Nicht ein naddr:', decoded.type);
      return null;
    }
    
    const data = decoded.data as AddressPointer;
    
    return {
      kind: data.kind,
      pubkey: data.pubkey,
      identifier: data.identifier,
      relays: data.relays
    };
    
  } catch (e) {
    console.error('❌ naddr Dekodierung fehlgeschlagen:', e);
    return null;
  }
}

/**
 * Erstellt eine vollständige shareable URL für ein Board
 * 
 * @param boardId - Die d-tag ID des Boards
 * @param authorPubkey - Der public key des Board-Autors
 * @param baseUrl - Die Basis-URL der Anwendung (z.B. 'https://app.example.com')
 * @param relayHints - Optional: Relay-URLs
 * @returns Die vollständige URL (z.B. https://app.example.com/cardsboard/naddr1...)
 */
export function createBoardShareUrl(
  boardId: string,
  authorPubkey: string,
  baseUrl: string,
  relayHints?: string[]
): string {
  const naddrPath = createBoardNaddrUrl(boardId, authorPubkey, relayHints);
  return `${baseUrl.replace(/\/$/, '')}${naddrPath}`;
}

// ============================================================================
// SHORTLINK (Kind 30491) — URL-Shortener via Addressable Events
// ============================================================================

/**
 * Generiert einen URL-freundlichen Slug aus einem Board-Namen.
 *
 * @param boardName - Der Name des Boards
 * @returns Slug (z.B. "mein-tolles-board")
 */
export function slugifyBoardName(boardName: string): string {
  return boardName
    .toLowerCase()
    .replace(/[äÄ]/g, 'ae')
    .replace(/[öÖ]/g, 'oe')
    .replace(/[üÜ]/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')  // Diakritische Zeichen entfernen
    .replace(/[^a-z0-9]+/g, '-')      // Nicht-alphanumerische Zeichen → Bindestrich
    .replace(/^-+|-+$/g, '')          // Führende/tailing Bindestriche entfernen
    .slice(0, 48);                    // Max 48 Zeichen
}

/**
 * Erstellt ein Shortlink-Event (Kind 30491, Addressable).
 *
 * Das Event mappt einen kurzen Slug (d-Tag) auf den vollen naddr-String.
 * Relay-Clients können das Event über `["d", slug]` finden.
 *
 * Tags:
 * - d: Der Slug/Kürzel (z.B. "projekt-x")
 * - r: Der volle naddr-String (für maschinelles Lesen)
 * - a: Board-Adresse "30301:<pubkey>:<boardId>" (für Querverweise)
 * - title: Board-Titel (für Discovery)
 *
 * @param slug - Das gewünschte Kürzel
 * @param naddr - Der volle naddr-String des Boards
 * @param boardId - Die Board-ID (d-tag des Boards)
 * @param authorPubkey - Pubkey des Board-Autors
 * @param boardTitle - Optionaler Board-Titel
 * @returns EventTemplate (noch nicht signiert/publiziert)
 */
export function createShortlinkEvent(
  slug: string,
  naddr: string,
  boardId: string,
  authorPubkey: string,
  boardTitle: string | undefined
): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.SHORTLINK, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };
  event.tags = [
    ['d', slug],
    ['r', naddr],
    ['a', `${EVENT_KINDS.BOARD}:${authorPubkey}:${boardId}`],
  ];

  if (boardTitle) {
    event.tags.push(['title', boardTitle]);
  }

  event.content = naddr; // Content = naddr (human-readable fallback)

  return event;
}

/**
 * Löst einen Shortlink-Slug auf, indem das Shortlink-Event (Kind 30491) 
 * von Nostr abgefragt wird.
 *
 * @param slug - Das Kürzel (z.B. "projekt-x")
 * @param authorPubkey - Pubkey des Shortlink-Erstellers
 * @returns Der naddr-String oder null
 */
export async function resolveShortlink(
  slug: string,
  authorPubkey: string
): Promise<string | null> {
  const filter = {
    kinds: [EVENT_KINDS.SHORTLINK],
    authors: [authorPubkey],
    '#d': [slug]
  };

  const events = await query(filter);
  const event = events.reduce<NostrEvent | undefined>((a, b) => (!a || b.created_at > a.created_at ? b : a), undefined);

  if (!event) return null;

  // Bevorzuge r-Tag, Fallback auf content; nur gueltige naddr (Autor des Links buergt fuer das Ziel)
  const target = event.tags.find(t => t[0] === 'r')?.[1] || event.content;
  try {
    return target && nip19.decode(target).type === 'naddr' ? target : null;
  } catch {
    return null;
  }
}

/**
 * Autor-Segment eines Kurzlinks (/b/<autor>/<slug>) → hex pubkey.
 * Akzeptiert NIP-05 (`name@domain`, `domain` = `_@domain`), npub oder 64-Zeichen-Hex.
 */
export async function resolveAuthorIdentifier(identifier: string): Promise<string | null> {
  const id = decodeURIComponent(identifier).trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(id)) return id;
  if (id.startsWith('npub1')) {
    try {
      const decoded = nip19.decode(id);
      return decoded.type === 'npub' ? decoded.data : null;
    } catch {
      return null;
    }
  }
  if (!id.includes('.')) return null;
  const profile = await queryProfile(id.includes('@') ? id : `_@${id}`).catch(() => null);
  return profile?.pubkey ?? null;
}

/** Autor-Segment fuer neue Kurzlinks: verifizierte NIP-05 (ohne `_@`), sonst npub */
export function shortlinkAuthorSegment(pubkey: string, verifiedNip05?: string | null): string {
  if (verifiedNip05) return verifiedNip05.toLowerCase().replace(/^_@/, '');
  return nip19.npubEncode(pubkey);
}

/** Loest /b/<autor>/<slug> auf: nur das Kind-30491-Event genau dieses Autors zaehlt. */
export async function resolveScopedShortlink(author: string, slug: string): Promise<string | null> {
  const pubkey = await resolveAuthorIdentifier(author);
  if (!pubkey) return null;
  return resolveShortlink(slug, pubkey);
}

/** true, wenn `target` ein naddr ist, dessen pubkey `pubkey` entspricht */
export function isOwnBoardNaddr(target: string | undefined, pubkey: string): boolean {
  if (!target) return false;
  try {
    const decoded = nip19.decode(target);
    return decoded.type === 'naddr' && decoded.data.pubkey === pubkey;
  } catch {
    return false;
  }
}

/**
 * Löst einen Shortlink-Slug auf — ohne vorher den Author zu kennen.
 *
 * Reihenfolge:
 * 1. Lokaler Cache (sofort, funktioniert immer im selben Browser)
 * 2. Nostr-Relays mit Retry-Logik (für Browser-übergreifende Auflösung)
 *
 * @param slug - Das Kürzel
 * @param maxRetries - Maximale Anzahl Relay-Versuche (Default: 2)
 * @returns Der naddr-String oder null
 */
export async function resolveShortlinkBySlug(
  slug: string,
  maxRetries: number = 2
): Promise<{ naddr: string; authorPubkey: string } | null> {
  // ── Schritt 1: Lokaler Cache (instant) ──
  const cached = lookupShortlinkCache(slug);
  if (cached && isOwnBoardNaddr(cached.naddr, cached.authorPubkey)) {
    console.log(`[Shortlink] ✅ Slug "${slug}" aus lokalem Cache aufgelöst`);
    return { naddr: cached.naddr, authorPubkey: cached.authorPubkey };
  }

  // ── Schritt 2: Nostr-Relays (mit Retry) ──
  const filter = {
    kinds: [EVENT_KINDS.SHORTLINK],
    '#d': [slug]
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      // Backoff: 1.5s, 3s
      const delay = attempt * 1500;
      console.log(`[Shortlink] 🔄 Relay-Retry ${attempt}/${maxRetries} in ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }

    try {
      const events = await query(filter);

      if (events.length > 0) {
        // Nur Shortlinks akzeptieren, die auf ein Board ihres eigenen Autors zeigen
        // (sonst könnte jeder einen fremden Slug auf beliebige Ziele umbiegen);
        // davon das neueste (Last-Write-Wins)
        let latest: NostrEvent | null = null;
        let naddr: string | null = null;
        for (const ev of events) {
          const target = ev.tags.find(t => t[0] === 'r')?.[1] || ev.content;
          if (!isOwnBoardNaddr(target, ev.pubkey)) continue;
          if (!latest || ev.created_at > latest.created_at) {
            latest = ev;
            naddr = target;
          }
        }

        if (latest && naddr) {
          console.log(`[Shortlink] ✅ Slug "${slug}" via Relay aufgelöst (Versuch ${attempt + 1})`);
          // Cache für zukünftige Lookups befüllen
          cacheShortlink(slug, naddr, latest.pubkey);
          return { naddr, authorPubkey: latest.pubkey };
        }
      }

      console.log(`[Shortlink] ⚠️ Versuch ${attempt + 1}: Keine Events für Slug "${slug}" auf Relays`);
    } catch (error) {
      console.warn(`[Shortlink] ⚠️ Versuch ${attempt + 1} fehlgeschlagen:`, error);
    }
  }

  console.log(`[Shortlink] ❌ Slug "${slug}" weder im Cache noch auf Relays gefunden`);
  return null;
}

/**
 * Prüft ob ein Slug (d-Tag) bereits von einem anderen Board desselben Authors
 * als Shortlink belegt ist.
 *
 * Da NIP-33 Addressable Events pro (kind, author, d-tag) eindeutig sind,
 * würde ein erneutes Publizieren mit demselben Slug das bestehende Event
 * überschreiben — auch wenn es ein komplett anderes Board referenziert.
 *
 * @param slug         - Der zu prüfende Slug
 * @param authorPubkey - Hex-Pubkey des Autors
 * @param boardId      - d-Tag des Boards, das den Slug beanspruchen möchte
 * @returns            - Die `a`-Tag-Referenz des kollidierenden Boards (z.B.
 *                       `"30301:<pubkey>:<anderesBoardId>"`), oder `null`
 *                       wenn der Slug frei ist oder bereits diesem Board gehört.
 */
export async function checkSlugCollision(
  slug: string,
  authorPubkey: string,
  boardId: string
): Promise<string | null> {
  const [existing] = await query({
    kinds: [EVENT_KINDS.SHORTLINK],
    authors: [authorPubkey],
    '#d': [slug],
  });

  if (!existing) return null; // Slug noch nicht vergeben

  // Der a-Tag enthält "30301:<pubkey>:<boardId>" des Ziel-Boards
  const aTag = existing.tags.find(t => t[0] === 'a')?.[1];
  if (!aTag) return null; // Kein a-Tag → Board-ID nicht bestimmbar, vorsichtshalber erlauben

  const parts = aTag.split(':');
  const existingBoardId = parts[2]; // "30301:pubkey:BOARD_ID"

  if (existingBoardId === boardId) return null; // Gehört bereits diesem Board → kein Problem

  return aTag; // Kollision: Slug gehört einem anderen Board
}

export type { BoardProps, CardProps, ColumnProps };
