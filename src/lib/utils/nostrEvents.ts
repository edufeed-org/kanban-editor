// src/lib/utils/nostrEvents.ts
/**
 * Nostr Event Serialisierung & Deserialisierung
 *
 * Mappt zwischen:
 * - BoardModel Klassen (Board, Column, Card) ← Internal Model
 * - Nostr Events (Kind 30301, 30302, 1111) ← External (Nostr Relays), NIP-100 v2
 *
 * Event Kinds:
 * - 30301: Board Event (Parametrized Replaceable)
 * - 30302: Card Event (Parametrized Replaceable)
 * - 1111: Comment Event (NIP-22); legacy kind 1 comments are still read
 * - 30303: Board Snapshot (addressable, unique `d` per snapshot)
 * - 5: Event Deletion (NIP-09)
 *
 * Status: Phase 1.1 ROADMAP (Nostr Publishing)
 */

import type { EventTemplate, NostrEvent } from 'nostr-tools';
import * as nip19 from 'nostr-tools/nip19';
import { queryProfile } from 'nostr-tools/nip05';
import { query } from '$lib/nostr/pool';
import type { Board, Column, Card, Comment } from '../classes/BoardModel.js';
import type { BoardProps, CardProps, ColumnProps, TrackedRef } from '../classes/BoardModel.js';

// ============================================================================
// CONSTANTS
// ============================================================================

export const EVENT_KINDS = {
  BOARD: 30301, // Board definition (replaceable)
  CARD: 30302, // Card definition (replaceable)
  SNAPSHOT: 30303, // Board snapshot (addressable; unique `d` per snapshot)
  SHORTLINK: 30491, // URL shortener redirect (addressable) - maps slug → naddr
  COMMENT: 1111, // NIP-22 comment
  LEGACY_COMMENT: 1, // kind 1 text note with `a` tag, read-only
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
// BOARD EVENT SERIALIZATION (Kind 30301)
// ============================================================================

/**
 * Konvertiert ein Board zu einem Nostr Event (Kind 30301)
 *
 * Event Structure (NIP-100 v2; owner = event pubkey, signed by the owner only):
 * ```
 * {
 *   kind: 30301,
 *   tags: [
 *     ["d", "board-id"],  // d-tag: unique identifier
 *     ["title", "Board Name"],
 *     ["description", "..."],
 *     ["alt", "Kanban board: Board Name"],
 *     ["state", "private|published"],
 *     ["col", "col-id", "Column Name", "order", "color"],
 *     ["col", "col-id-2", "Column Name 2", "order", "color"],
 *     ["p", "maintainer-pubkey"],  // co-editors, never the owner
 *     ["t", "tag1"], ["t", "tag2"],  // one t tag per value
 *   ],
 *   content: "", // always empty (Kanbanstr JSON.parses it)
 * }
 * ```
 */
export function boardToNostrEvent(board: Board): EventTemplate {
  const event: EventTemplate = { kind: EVENT_KINDS.BOARD, created_at: Math.floor(Date.now() / 1000), tags: [], content: '' };

  // Build tags
  const tags: string[][] = [
    ['d', board.id],
    ['title', board.name],
    ['alt', `Kanban board: ${board.name}`],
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

  // Owner = event.pubkey (no p-tag); p-tags are maintainers only
  const owner = board.author;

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
    board.tags.forEach(t => tags.push(['t', t]));
  }

  // Add CC License
  if (board.ccLicense) {
    tags.push(['license', board.ccLicense]);
  }

  for (const r of board.repos ?? []) tags.push(r.relay ? ['repo', r.coord, r.relay] : ['repo', r.coord]);

  // shared encrypted board: the board key it is sealed with (stays public, see src/lib/nostr/sealed.ts)
  if (board.publishState === 'encrypted' && board.keyId) tags.push(['ek', board.keyId, `30301:${board.author}:${board.id}`]);

  event.tags = tags;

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

  // Owner is event.pubkey; p-tags are maintainers (a legacy owner p-tag is dropped)
  const author = event.pubkey;
  const maintainers = Array.from(
    new Set(
      tags
        .filter(t => t[0] === 'p')
        .map(t => t[1])
        .filter((p): p is string => typeof p === 'string' && p.length > 0 && p !== author)
    )
  );

  // NOTE: Followers (viewers) come from separate Kind 30000 Follow Set events (NIP-51)
  // They should NOT be in the Kind 30301 event p-tags
  const followers: string[] = [];

  // Columns
  const colTags = tags.filter(t => t[0] === 'col');
  const columns: ColumnProps[] = colTags.map(colTag => ({
    id: colTag[1],
    name: colTag[2] || 'Untitled',
    color: safeColor(colTag[4]),
    cards: [],
  }));

  // Board tags
  const boardTags = tags.filter(t => t[0] === 't').flatMap(t => t.slice(1));

  // License
  const licenseTag = tags.find(t => t[0] === 'license');
  const ccLicense = licenseTag ? licenseTag[1] : 'cc-by-4.0';

  const repos = tags.filter(t => t[0] === 'repo' && t[1]).map(t => (t[2] ? { coord: t[1], relay: t[2] } : { coord: t[1] }));
  const keyId = tags.find(t => t[0] === 'ek' && /^[0-9a-f]{64}$/.test(t[1] ?? ''))?.[1];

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
    maintainers,
    followers: followers.length > 0 ? followers : undefined, // Populated from Kind 30000 Follow Set
    tags: boardTags,
    ccLicense,
    repos,
    keyId,
    createdAt: eventTimestamp,
    updatedAt,
  };
}

// ============================================================================
// CARD EVENT SERIALIZATION (Kind 30302)
// ============================================================================

/**
 * Konvertiert eine Card zu einem Nostr Event (Kind 30302), NIP-100 Wire format v2
 * (docs/superpowers/specs/2026-11-25-nip100-interop-design.md).
 *
 * `s` trägt den Spalten-NAMEN; `content` ist leer, die Beschreibung steht im `description`-Tag.
 * `opts.archived` schreibt den Tombstone als `["archived","1"]` (NoorNote) und `["binned"]` (Kanbanstr).
 */
export function cardToNostrEvent(
  card: Card,
  columnName: string,
  rank: number,
  boardRef: string, // Format: "30301:owner-pubkey:board-id"
  opts?: { archived?: boolean }
): EventTemplate {
  // Millisecond-precision timestamp for deterministic LWW under same-second created_at ties.
  // We store it as a custom tag because Nostr created_at is seconds resolution.
  const parsedUpdatedAtMs = card.updatedAt ? new Date(card.updatedAt).getTime() : 0;
  const updatedAtMs = Number.isFinite(parsedUpdatedAtMs) && parsedUpdatedAtMs > 0 ? parsedUpdatedAtMs : Date.now();

  const tags: string[][] = [
    ['d', card.id],
    ['a', boardRef],
    ['title', card.heading],
    ['alt', `${card.tracked ? TRACKER_ALT[card.tracked.kind] ?? 'Git issue' : 'Kanban card'}: ${card.heading}`],
    ['s', columnName],
    ['rank', String(rank)],
    ['ts', String(updatedAtMs)], // Milliseconds timestamp for deterministic LWW (client-side)
  ];

  // The issue text lives in the issue event, not in the tracker card
  if (card.content && !card.tracked) tags.push(['description', card.content]);
  if (card.publishState) tags.push(['state', card.publishState]);
  if (card.color) tags.push(['color', card.color]);
  if (card.image) tags.push(['image', card.image]);
  if (card.author) tags.push(['author', card.author]);
  if (card.authorName) tags.push(['name', card.authorName]);
  for (const attendee of card.attendees ?? []) tags.push(['p', attendee]);
  for (const label of card.tracked ? [] : card.labels ?? []) tags.push(['t', label]);
  for (const link of card.links ?? []) tags.push(['u', link.url, link.title || '']);
  if (opts?.archived) tags.push(['archived', '1'], ['binned']);
  if (card.tracked) tags.push(['k', String(card.tracked.kind)], card.tracked.relay ? ['e', card.tracked.eventId, card.tracked.relay] : ['e', card.tracked.eventId]);

  return {
    kind: EVENT_KINDS.CARD,
    // Keep created_at aligned to updatedAtMs (seconds precision).
    created_at: Math.floor(updatedAtMs / 1000),
    tags,
    content: '',
  };
}

/** Board JSON for a snapshot (kind 30303): a tracker card keeps its title snapshot, never the issue's text or labels. */
export function snapshotData(board: Board): ReturnType<Board['getContextData']> {
  const data = board.getContextData(true);
  for (const column of data.columns) {
    column.cards = column.cards.map((card: any) => {
      if (!card.tracked) return card;
      const { labels: _labels, tracked: { kind, eventId, relay }, ...rest } = card;
      return { ...rest, content: '', tracked: { kind, eventId, relay } };
    });
  }
  return data;
}

/** Card id of a tracker card for an issue: stable per board and issue. */
export function trackerCardId(boardId: string, issueId: string): string {
  return `${boardId}-${issueId}`;
}

/** A colour name ends up in a style attribute (`var(--color-<name>)`): anything but a plain token is dropped. */
export function safeColor(color: string | undefined): string | undefined {
  return color && /^[a-z0-9-]+$/i.test(color) ? color : undefined;
}

/**
 * Time of a card version (ms): the `ts` tag, else created_at. `ts` is set by the signer, so it counts at most
 * up to the second after created_at (which relays bound): a wrong clock cannot make a version win for long.
 */
export function cardEventTimeMs(e: Pick<NostrEvent, 'tags' | 'created_at'>): number {
  const ts = parseInt(e.tags?.find(t => t[0] === 'ts')?.[1] ?? '', 10);
  if (!(Number.isFinite(ts) && ts > 0)) return (e.created_at || 0) * 1000;
  return e.created_at ? Math.min(ts, (e.created_at + 1) * 1000) : ts;
}

/** Last-write-wins for card versions: the later time wins; on a tie the larger event id (or any id over none). */
export function versionWins(incomingMs: number, incomingId = '', currentMs: number, currentId = ''): boolean {
  return incomingMs > currentMs || (incomingMs === currentMs && (!currentId || incomingId > currentId));
}

export type ParsedCard = CardProps & {
  columnName?: string;
  /** legacy `col_label`: column fallback when `s` misses */
  legacyColumnName?: string;
  archived: boolean;
  isTracker: boolean;
  updatedAtMs?: number;
};

/** Pre-v2 board event: description in content, owner as `p`, or a multi-value `t`. */
export function isLegacyBoardEvent(e: NostrEvent): boolean {
  return (
    e.content !== '' ||
    e.tags.some(t => (t[0] === 'p' && t[1] === e.pubkey) || (t[0] === 't' && t.length > 2))
  );
}

/** Pre-v2 card event: carries `col_label`, `label` or `r`. */
export function isLegacyCardEvent(e: NostrEvent): boolean {
  return e.tags.some(t => t[0] === 'col_label' || t[0] === 'label' || t[0] === 'r');
}

/** Card tombstone: NoorNote writes `["archived","1"]`, Kanbanstr a bare `["binned"]`. */
export function isArchivedCardEvent(e: Pick<NostrEvent, 'tags'>): boolean {
  return (e.tags ?? []).some(t => (t[0] === 'archived' && t[1] === '1') || t[0] === 'binned');
}

/**
 * One event per `d`: highest `ts` tag (else created_at * 1000) wins; on a tie the
 * lexicographically larger event id wins (same rule as the live card handler).
 */
export function foldCardEvents(events: NostrEvent[]): NostrEvent[] {
  const newer = (a: NostrEvent, b: NostrEvent) => versionWins(cardEventTimeMs(a), a.id, cardEventTimeMs(b), b.id);
  const best = new Map<string, NostrEvent>();
  const bestOwn = new Map<string, NostrEvent>(); // newest version carrying our `ts` tag
  for (const e of events) {
    const d = e.tags?.find(t => t[0] === 'd')?.[1] ?? e.id;
    const cur = best.get(d);
    if (!cur || newer(e, cur)) best.set(d, e);
    const own = bestOwn.get(d);
    if (e.tags?.some(t => t[0] === 'ts') && (!own || newer(e, own))) bestOwn.set(d, e);
  }
  return [...best].map(([d, e]) => {
    const own = bestOwn.get(d);
    return own && own !== e ? inheritOwnTags(e, own.tags) : e;
  });
}

const INHERITED_TAGS = ['color', 'image', 'author', 'state', 'k', 'e'];

/**
 * A card version without `ts` was written by a foreign NIP-100 client, which drops our extra tags.
 * Fill color/image/author/state it does not carry from `source` (tags of the newest earlier own version,
 * or of the local card). Versions with `ts` are ours: a missing tag there means cleared. Tombstones stay as is.
 */
export function inheritOwnTags(event: NostrEvent, source: string[][]): NostrEvent {
  const tags = event.tags ?? [];
  if (tags.some(t => t[0] === 'ts') || isArchivedCardEvent(event)) return event;
  const extra = INHERITED_TAGS.filter(n => !tags.some(t => t[0] === n))
    .map(n => source.find(t => t[0] === n && t[1]))
    .filter((t): t is string[] => !!t);
  return extra.length ? { ...event, tags: [...tags, ...extra] } : event;
}

/** Tags of a local card, as the `source` for inheritOwnTags. */
export function localCardTags(card: { color?: string; image?: string; author?: string; publishState?: string; tracked?: TrackedRef }): string[][] {
  const t = card.tracked;
  return [
    ['color', card.color ?? ''], ['image', card.image ?? ''], ['author', card.author ?? ''], ['state', card.publishState ?? ''],
    ...(t ? [['k', String(t.kind)], t.relay ? ['e', t.eventId, t.relay] : ['e', t.eventId]] : []),
  ];
}

/**
 * Every card loader: author filter (before the fold, so a stranger cannot shadow a real version),
 * fold, then split the winners. `visible` = live, non-tracker cards; `archived` = tombstone winners.
 */
export function visibleCardEvents(
  events: NostrEvent[],
  isAllowedAuthor: (pubkey: string) => boolean
): { visible: NostrEvent[]; archived: NostrEvent[] } {
  const winners = foldCardEvents(events.filter(e => isAllowedAuthor(e.pubkey)));
  return {
    // tracker cards: only issue/PR/patch ones (k 1621/1618/1617) with an event id are shown
    visible: winners.filter(e => !isArchivedCardEvent(e) && (!e.tags.some(t => t[0] === 'k') || !!nostrEventToCard(e).tracked)),
    archived: winners.filter(isArchivedCardEvent),
  };
}

/**
 * Konvertiert ein Nostr Event (v2 oder Legacy) zurück zu CardProps plus Sync-Metadaten
 * (`columnName` = Wert von `s`, `rank`, `boardRef`, `archived`, `isTracker`).
 */
export function nostrEventToCard(event: NostrEvent): ParsedCard {
  const tags = event.tags || [];
  const tag = (name: string) => tags.find(t => t[0] === name)?.[1];

  const id = tag('d') ?? event.id ?? '';
  const heading = tag('title') ?? 'Untitled';
  // Legacy events carry the description in content
  const content = tag('description') ?? event.content ?? '';
  const publishState = (tag('state') ?? 'private') as any;

  const author = tag('author') ?? event.pubkey;

  // Assignees: every p-tag except the legacy author-role one
  const attendees = [...new Set(tags.filter(t => t[0] === 'p' && t[3] !== 'author').map(t => t[1]))];

  // `t` (v2) plus legacy `label`
  const labels = tags.filter(t => t[0] === 't' || t[0] === 'label').map(t => t[1]);

  // `u` (v2) plus legacy `r`. Nur http(s)-Links übernehmen (verhindert javascript:/data: URLs aus fremden Events)
  const links = tags
    .filter(t => (t[0] === 'u' || t[0] === 'r') && /^https?:/i.test(t[1] ?? ''))
    .map(t => ({ id: `link-${t[1]}`, url: t[1], title: t[2] || '' }));

  // Tracker cards may carry a second `a` tag; the board ref is the 30301 one
  const boardRef = tags.find(t => t[0] === 'a' && t[1]?.startsWith('30301:'))?.[1];

  const eTag = tags.find(t => t[0] === 'e' && t[1]);
  const tracked: TrackedRef | undefined =
    ['1621', '1618', '1617'].includes(tag('k') ?? '') && eTag && /^[0-9a-f]{64}$/.test(eTag[1]) ? { kind: Number(tag('k')), eventId: eTag[1], ...(eTag[2] ? { relay: eTag[2] } : {}) } : undefined;

  const rankRaw = tag('rank');
  const rank = rankRaw !== undefined ? parseInt(rankRaw, 10) : undefined;

  // Millisecond timestamp (custom tag) for deterministic LWW.
  const updatedAtMs = parseInt(tag('ts') ?? '', 10) > 0 ? cardEventTimeMs(event) : undefined;

  return {
    id,
    eventId: event.id,
    heading,
    content,
    color: safeColor(tag('color')),
    image: tag('image'),
    authorName: tag('name'),
    labels: labels.length > 0 ? labels : undefined,
    links: links.length > 0 ? links : undefined,
    attendees: attendees.length > 0 ? attendees : undefined,
    publishState,
    author,
    boardRef,
    columnName: tag('s'),
    legacyColumnName: tag('col_label'),
    rank,
    archived: isArchivedCardEvent(event),
    isTracker: tags.some(t => t[0] === 'k'),
    tracked,
    createdAt: event.created_at,
    updatedAt: updatedAtMs
      ? new Date(updatedAtMs).toISOString()
      : (event.created_at
        ? new Date(event.created_at * 1000).toISOString()
        : new Date().toISOString()),
    updatedAtMs,
  };
}

// ============================================================================
// COMMENT EVENT SERIALIZATION (NIP-22 kind 1111)
// ============================================================================

/**
 * Erstellt ein Kommentar-Event (Kind 1111, NIP-22)
 *
 * Event Structure (Top-Level-Kommentar: Root und Parent identisch):
 * ```
 * {
 *   kind: 1111,
 *   tags: [
 *     ["A", "30302:card-author:card-id"], ["K", "30302"], ["P", "card-author"],  // Root
 *     ["a", "30302:card-author:card-id"], ["e", "card-event-id"],               // Parent
 *     ["k", "30302"], ["p", "card-author"],
 *   ],
 *   content: "Comment text here",
 * }
 * ```
 * `P`/`p` entfallen bei unbekanntem Autor, `e` ohne Card-Event-ID.
 */
export function createCommentEvent(
  text: string,
  cardRef: string, // Format: "30302:author-pubkey:card-id"
  cardEventId: string // Event ID of the card
): EventTemplate {
  const parts = cardRef.split(':');
  const cardAuthor = parts.length >= 3 ? parts[1] : '';
  const hasAuthor = cardAuthor && cardAuthor !== 'unknown';
  // NIP-22: uppercase tags = root, lowercase = parent; identical for a top-level comment
  const tags: string[][] = [['A', cardRef], ['K', '30302']];
  if (hasAuthor) tags.push(['P', cardAuthor]);
  tags.push(['a', cardRef]);
  if (cardEventId) tags.push(['e', cardEventId]);
  tags.push(['k', '30302']);
  if (hasAuthor) tags.push(['p', cardAuthor]);

  const event: EventTemplate = { kind: EVENT_KINDS.COMMENT, created_at: Math.floor(Date.now() / 1000), tags, content: text };
  return event;
}

/**
 * NIP-22 comment on a git issue, PR or patch (kind 1621/1618/1617), so it shows up in git clients like gitworkshop.
 * Top-level: root `E` and parent `e` both name the issue.
 */
const TRACKER_ALT: Record<number, string> = { 1621: 'Git issue', 1618: 'Pull request', 1617: 'Patch' };

export function createIssueCommentEvent(
  text: string,
  issue: { eventId: string; relay?: string; author?: string; kind?: number }
): EventTemplate {
  const ref = [issue.eventId, issue.relay ?? '', issue.author ?? ''];
  const kind = String(issue.kind ?? 1621);
  const tags: string[][] = [['E', ...ref], ['K', kind]];
  if (issue.author) tags.push(['P', issue.author]);
  tags.push(['e', ...ref], ['k', kind]);
  if (issue.author) tags.push(['p', issue.author]);
  return { kind: EVENT_KINDS.COMMENT, created_at: Math.floor(Date.now() / 1000), tags, content: text };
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
  return cardEvent.tags?.find(t => t[0] === 'a' && t[1]?.startsWith('30301:'))?.[1] ?? null;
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
      // NIP-22: root scope (A or E) and root kind (K)
      return tags.some(t => t[0] === 'A' || t[0] === 'E') && tags.some(t => t[0] === 'K');

    case EVENT_KINDS.LEGACY_COMMENT:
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
