import { BoardStorage } from '../../storage.js';
import { authStore } from '../../../authStore.svelte.js';
import { saveProcessedDeletions } from '../deletionEventsCache.js';
import { saveCommentsToStorage } from '../commentCache.js';
import { capDeletionMs, unixSecondsToMs, unknownTimestampToMs } from '../time.js';

export type DeletionEventHandlerContext = {
	processedEvents: Set<string>;
	processedDeletionEvents: Set<string>;
	cardDeletionTimestamps: Map<string, number>;
	boardDeletionTimestamps: Map<string, number>;
};

function syncSetInPlace(target: Set<string>, source: Set<string>): void {
	if (target === source) return;
	target.clear();
	for (const value of source) {
		target.add(value);
	}
}

/**
 * Handler für Deletion-Events (Kind 5)
 *
 * ⚡ v2.0: Event-Driven Architecture mit Timestamp-Tracking
 *
 * Wird aufgerufen wenn ein Board ODER Card gelöscht wurde (via subscription).
 * Trackt Deletion-Timestamps für Out-of-Order Event-Handling.
 *
 * NIP-09: Replaceable Events (Kind 30301/30302) werden via 'a' tags referenziert
 */
export async function handleDeletionEvent(
	ctx: DeletionEventHandlerContext,
	deletionEvent: any,
	boardStore: any
): Promise<void> {
	try {
		const deletionId: string | undefined = deletionEvent?.id;
		if (!deletionId) return;

		// ⚡ OPTIMIZATION: Check persistent deletion event cache FIRST
		if (ctx.processedDeletionEvents.has(deletionId)) {
			// Silently skip - already processed in previous session
			return;
		}

		// ⚡ v4.1: Event-Deduplication (SILENT - kein Log bei Skip)
		if (ctx.processedEvents.has(deletionId)) {
			return; // Silent skip - Event bereits verarbeitet
		}

		// NIP-09: Parse 'a' tags für replaceable events
		// Format: ['a', '30301:pubkey:board-id'] oder ['a', '30302:pubkey:card-id']
		const aTags = deletionEvent.tags.filter((t: any) => t[0] === 'a');
		const eTagIds = new Set<string>(
			deletionEvent.tags.filter((t: any) => t[0] === 'e' && typeof t[1] === 'string').map((t: any) => t[1])
		);
		if (aTags.length === 0 && eTagIds.size === 0) {
			// Nicht persistieren (irrelevant), aber in-memory dedup verhindern
			ctx.processedEvents.add(deletionId);
			return;
		}

		const deleteTime = unixSecondsToMs(deletionEvent.created_at); // Millisekunden
		const deletionPubkey: string | undefined = deletionEvent?.pubkey;
		let didProcessRelevantDeletion = false;

		for (const aTag of aTags) {
			const eventRef = aTag[1];

			// NIP-09 Safety: Der Pubkey im 'a'-Tag ist Teil der Ziel-Adressierung.
			// Ein Deletion-Event ist nur gültig, wenn deletionEvent.pubkey === targetPubkey.
			// (sonst könnten fremde Deletions lokale Boards/Card-Instanzen tombstonen)
			const partsForAuth = typeof eventRef === 'string' ? eventRef.split(':') : [];
			const targetPubkey = partsForAuth.length >= 3 ? partsForAuth[1] : undefined;
			if (targetPubkey && deletionPubkey !== targetPubkey) {
				continue;
			}

			// ===== BOARD DELETION =====
			if (eventRef && eventRef.startsWith('30301:')) {
				const parts = eventRef.split(':');
				if (parts.length >= 3) {
					const boardId = parts.slice(2).join(':');
					const boardAuthor = parts[1];

					// Check if board exists locally
					const localBoard = BoardStorage.loadBoard(boardId);
					const existsLocally = localBoard !== null;

					// Extra safety: only apply board deletion when local board author matches target.
					// Prevents tombstoning wrong boards when local cache used a different canonical owner.
					if (existsLocally && localBoard?.author !== boardAuthor) {
						continue;
					}
					// Unbekanntes Board nur fuer eigene Loeschungen tombstonen (Anti-Resurrection ueber Geraete);
					// sonst koennte jeder fremde Board-IDs vorab sperren (Tombstone ist nur per Board-ID).
					if (!existsLocally && boardAuthor !== authStore.getPubkey()) {
						continue;
					}

					// Track deletion timestamp (für Ordering)
					if (ctx.boardDeletionTimestamps.has(boardId)) {
						continue;
					}
					ctx.boardDeletionTimestamps.set(boardId, deleteTime);

					// Tombstone ist immer safe (anti-resurrection), selbst wenn das Board lokal noch nicht existiert.
					// BoardStorage.deleteBoard() setzt Tombstone + entfernt ggf. das Key.
					BoardStorage.deleteBoard(boardId);
					didProcessRelevantDeletion = true;

					if (existsLocally) {
						console.log(`🗑️ Deleting board ${boardId.substring(0, 16)}... (deletion event)`);
						boardStore.refreshBoardList();

						// If this was the active board, switch to another board
						if (boardStore.data.id === boardId) {
							boardStore.switchToAnotherBoardAfterDeletion(boardId);
						}
					}
				}
			}

			// ===== CARD DELETION =====
			else if (eventRef && eventRef.startsWith('30302:')) {
				const parts = eventRef.split(':');
				if (parts.length >= 3) {
					const cardId = parts.slice(2).join(':');
					const cardAuthor = parts[1];

					// 🔍 FILTER: Only process deletions for cards from current board
					const currentBoard = boardStore.data;
					if (!currentBoard) {
						continue;
					}

					// Keyed per board, like the card handler
					const deletionKey = `${currentBoard.id}:${cardId}`;
					if (ctx.cardDeletionTimestamps.has(deletionKey)) {
						continue;
					}

					// Check if card belongs to current board
					const result = currentBoard.findCardAndColumn(cardId);
					if (!result) {
						continue;
					}


					// Optional extra safety: if card has an author, require it to match.
					if (result.card?.author && result.card.author !== cardAuthor) {
						continue;
					}

					// NIP-09 removes one signer's version: a version edited after the delete stays
					if (unknownTimestampToMs(result.card.updatedAt) > deleteTime) {
						continue;
					}

					// Track deletion timestamp (für Ordering)
					ctx.cardDeletionTimestamps.set(deletionKey, capDeletionMs(deleteTime));

					console.log(`🗑️ Deleting card ${cardId.substring(0, 16)}... from board (deletion event)`);

					// ⚡ v2.0: Direkte Store-API (SECONDARY action)
					boardStore.deleteCardFromNostr(cardId);
					didProcessRelevantDeletion = true;
				}
			}
		}

		// ===== COMMENT DELETION (Kind 1, referenced by 'e' tag) =====
		// Only the comment's author may delete it.
		const board = boardStore?.data;
		if (eTagIds.size > 0 && Array.isArray(board?.columns)) {
			let commentsChanged = false;
			for (const column of board.columns) {
				for (const card of column.cards || []) {
					const comments: any[] = card.comments || [];
					const kept = comments.filter(
						(c) => !(c?.eventId && eTagIds.has(c.eventId) && c.author === deletionPubkey)
					);
					if (kept.length !== comments.length) {
						card.comments = kept;
						saveCommentsToStorage(card.id, kept);
						commentsChanged = true;
					}
				}
			}
			if (commentsChanged) {
				didProcessRelevantDeletion = true;
				BoardStorage.saveBoard(board);
				boardStore.applyRemoteChange?.();
			}
		}

		// Persistiere nur, wenn wir mindestens eine autorisierte/relevante Löschung verarbeitet haben.
		// Das reduziert unnötiges Wachstum von `nostr-processed-deletions` bei globalen/irrelevanten Deletes.
		// Not applied (e.g. card is on another board): leave it unmarked so a replay after a board switch applies it.
		if (didProcessRelevantDeletion) {
			ctx.processedEvents.add(deletionId);
			ctx.processedDeletionEvents.add(deletionId);
			const persisted = saveProcessedDeletions(ctx.processedDeletionEvents);
			syncSetInPlace(ctx.processedDeletionEvents, persisted);
		}
	} catch (error) {
		console.error(`❌ Error processing deletion event:`, error);
	}
}
