import type { Board } from '../../../classes/BoardModel.js';
import { matchFilters, type Filter, type NostrEvent } from 'nostr-tools';
import { Subscription } from 'rxjs';
import { pool, defaultRelays, authOpts, outboxRelays, query } from '$lib/nostr/pool';
import { eventStore } from '$lib/nostr/store';
import { unixSecondsToMs, unknownTimestampToMs } from './time.js';
import { handleBoardEvent } from './handlers/board.js';
import { handleCardEvent } from './handlers/card.js';
import { handleDeletionEvent } from './handlers/deletion.js';
import { BoardSharingOperations } from '../sharing.js';
import { isBoardTombstoned } from '../deletedBoards.js';
import { BoardStorage } from '../storage.js';
import { nostrEventToBoard } from '../../../utils/nostrEvents.js';
import { unseal } from '$lib/nostr/sealed';

/**
 * Options for long-lived subscriptions: NDK resubscribed after every reconnect, so never give up
 * (applesauce's default is 3 reconnects). Resubscribe after a relay CLOSED, with a delay so a relay
 * that closes every REQ is not hammered.
 */
const liveOpts = () => ({ ...authOpts(), reconnect: Infinity, resubscribe: { delay: 5_000 } });

/**
 * Accepts an event only if it matches the filters, is the store's winner and is verified. `add` returns
 * the stored winner for a superseded replaceable and the unverified event itself for a deleted address.
 */
const accept = (filters: Filter[], event: NostrEvent): boolean => {
	if (!matchFilters(filters, event)) return false;
	const stored = eventStore.add(event);
	return !!stored && stored.id === event.id && !!eventStore.verifyEvent?.(event);
};

/**
 * Live subscription on the default relays, joined by the NIP-65 relays of the filter's authors and tagged users once
 * those are known. Every event must match the filters and go through the event store first (see `accept`): bad
 * signatures, expired, deleted and superseded events never reach the handler.
 */
export function liveEvents(
	filters: Filter | Filter[],
	onEvent: (event: NostrEvent) => unknown,
	relays: string[] = defaultRelays()
): Subscription {
	const wanted = Array.isArray(filters) ? filters : [filters];
	// the outbox REQ is a second subscription: applesauce only dedups within one
	const seen = new Set<string>();
	const open = (urls: string[]): Subscription =>
		pool.subscription(urls, filters, liveOpts()).subscribe({
			next: (event) => {
				if (seen.has(event.id) || !accept(wanted, event)) return;
				seen.add(event.id);
				unseal(event) // encrypted boards: a decrypted copy, or null when nobody here can read it
					.then((open) => open && onEvent(open))
					.catch((error) => console.warn('[nostr/live] handler failed:', error));
			},
			error: (error) => console.warn('[nostr/live] subscription failed:', error),
		});
	const live = open(relays);
	// shortcut: outbox relays are fixed when looked up, a relay list changed meanwhile counts from the next resubscribe
	void outboxRelays(filters, relays).then((urls) => {
		const extra = urls.slice(relays.length);
		if (extra.length && !live.closed) live.add(open(extra));
	});
	return live;
}

export type SubscribeToUpdatesArgs = {
	pubkey: string;
	currentBoard: Board;
	boardStore: any;
	processedEvents: Set<string>;
	processedDeletionEvents: Set<string>;
	cardDeletionTimestamps: Map<string, number>;
	boardDeletionTimestamps: Map<string, number>;
};

export function shouldToastNewSharedBoard(args: {
	boardId: string;
	boardAuthor?: string;
	boardStore: any;
}): boolean {
	const { boardId, boardAuthor, boardStore } = args;

	// Wenn das Board lokal als gelöscht markiert ist (tombstone), ist ein "Neues Board geteilt" Toast immer falsch.
	// Das verhindert Ghost-Toasts auch dann, wenn Deletion-Events erst NACH dem 30301 Replay eintreffen.
	if (isBoardTombstoned(boardId)) {
		return false;
	}

	// Wenn der User dieses Board bereits verlassen/versteckt hat, ist ein "Neues Board geteilt" Toast irritierend.
	// Wichtig: author-scoped check (byAddress) + Legacy-Fallback (byId).
	if (
		BoardSharingOperations.isBoardHidden(boardId, boardAuthor) ||
		BoardSharingOperations.isBoardHidden(boardId)
	) {
		return false;
	}

	// An invitation is shown in the board list, not announced
	if (!BoardSharingOperations.isBoardAccepted(boardId, boardAuthor)) {
		return false;
	}

	const existingShared =
		typeof boardStore?.filterSharedBoards === 'function' ? boardStore.filterSharedBoards('') : [];
	const alreadyThere = Array.isArray(existingShared) && existingShared.some((b: any) => b.id === boardId);
	return !alreadyThere;
}

/**
 * Baut Board/Card/Deletion/Sharing/Follower Subscriptions auf.
 *
 * Wichtig: Kommentar-Subscriptions werden separat via `nostr/comments.ts` gehandhabt.
 */
export function subscribeToUpdates(args: SubscribeToUpdatesArgs): Subscription {
	const {
		pubkey,
		currentBoard,
		boardStore,
		processedEvents,
		processedDeletionEvents,
		cardDeletionTimestamps,
		boardDeletionTimestamps,
	} = args;

	console.log('[BoardStore] 🛰️ Subscribing to board, card AND deletion events (Collaboration v3.0)');

	// Handlers must see the store's current board object (it can be replaced for the same id, e.g. snapshot restore)
	const liveBoard = (): Board => (boardStore?.data?.id === currentBoard.id ? boardStore.data : currentBoard);

	// ⚡ OPTIMIZATION: Filtere alte Deletion Events aus (nur letzte 7 Tage)
	const sevenDaysAgo = Math.floor((Date.now() - 7 * 24 * 60 * 60 * 1000) / 1000);

	// 1️⃣ Subscription für eigene Board-Events (Kind 30301)
	const subscriptions = new Subscription();

	subscriptions.add(liveEvents({ kinds: [30301], authors: [pubkey], since: sevenDaysAgo }, async (event: any) => {
		if (event.kind === 30301) {
			await handleBoardEvent(
				{ processedEvents, boardDeletionTimestamps },
				event,
				liveBoard(),
				boardStore
			);
		}
	}));

	// 2️⃣ Subscription für Card-Events des AKTUELLEN Boards (Kind 30302)
	// Cards referenzieren Boards via `a`-Tag: `30301:<author>:<d>`.
	// Für Robustheit (v.a. nach Reset / Shared Boards) abonnieren wir beide Kandidaten:
	// - owner/canonical author (currentBoard.author)
	// - eigener pubkey (pubkey)
	const boardRefAuthors = Array.from(
		new Set([currentBoard.author, pubkey].filter((v): v is string => typeof v === 'string' && v.length > 0))
	);
	const boardRefs = boardRefAuthors.map((author) => `30301:${author}:${currentBoard.id}`);
	subscriptions.add(liveEvents({ kinds: [30302], '#a': boardRefs, since: sevenDaysAgo }, async (event: any) => {
		if (event.kind === 30302) {
			await handleCardEvent(
				{ processedEvents, cardDeletionTimestamps },
				event,
				liveBoard(),
				boardStore
			);
		}
	}));

	// 3️⃣ Subscription für Deletion-Events (Kind 5)
	// ⚡ OPTIMIZATION: Wir subscriben NICHT global auf alle Kind-5 Events.
	// Stattdessen scopen wir auf relevante Autoren (mich + owner + maintainers),
	// damit `nostr-processed-deletions` nicht durch irrelevante Deletes wächst.
	const deletionAuthors = Array.from(
		new Set(
			[
				pubkey,
				currentBoard.author,
				...(Array.isArray((currentBoard as any).maintainers) ? (currentBoard as any).maintainers : []),
			].filter((v): v is string => typeof v === 'string' && v.length > 0)
		)
	);
	const onDeletion = async (event: any) => {
		if (event.kind === 5) {
			await handleDeletionEvent(
				{ processedEvents, processedDeletionEvents, cardDeletionTimestamps, boardDeletionTimestamps },
				event,
				boardStore
			);
		}
	};
	subscriptions.add(liveEvents({
		kinds: [5],
		since: sevenDaysAgo,
		...(deletionAuthors.length > 0 ? { authors: deletionAuthors } : {}),
	}, onDeletion));

	// Kommentar-Loeschungen kommen auch von Kommentierenden ausserhalb owner/maintainers;
	// per '#e' auf bekannte Kommentar-IDs scopen. Der Handler prueft, dass der Loeschende der Autor ist.
	// shortcut: IDs vom Subscribe-Zeitpunkt; Kommentare, die danach entstehen, erst nach dem naechsten Resubscribe.
	const commentEventIds = currentBoard.columns.flatMap((col: any) =>
		(col.cards || []).flatMap((card: any) =>
			(card.comments || []).map((c: any) => c?.eventId).filter((id: unknown): id is string => typeof id === 'string')
		)
	);
	if (commentEventIds.length > 0) {
		// Fremde Signer: nur die e-Tags (Kommentar-Loeschung) weiterreichen, nie a-Tags (Board/Card)
		subscriptions.add(liveEvents({ kinds: [5], '#e': commentEventIds }, (event: any) =>
			onDeletion({ ...event, tags: event.tags.filter((t: any) => t[0] === 'e') })
		));
	}

	// 4️⃣ Shared Board Updates vom Owner
	if (currentBoard.author && currentBoard.author !== pubkey) {
		console.log('[BoardStore] 🤝 Subscribing to shared board updates from owner:', currentBoard.author);

		subscriptions.add(liveEvents({
			kinds: [30301],
			authors: [currentBoard.author],
			'#d': [currentBoard.id],
			since: sevenDaysAgo,
		}, async (event: any) => {
			if (event.kind === 30301) {
				await handleBoardEvent(
					{ processedEvents, boardDeletionTimestamps },
					event,
					liveBoard(),
					boardStore
				);
			}
		}));
	}

	// 5️⃣ Geteilte Boards Discovery (Kind 30301 mit #p)
	subscriptions.add(liveEvents({ kinds: [30301], '#p': [pubkey], since: sevenDaysAgo }, async (event: any) => {
		try {
			if (event.kind !== 30301) return;
			if (event.pubkey === pubkey) return;
			if (processedEvents.has(event.id)) return;

			const dTag = event.tags.find((t: any) => t[0] === 'd')?.[1];
			const title = event.tags.find((t: any) => t[0] === 'title')?.[1];
			const description = event.tags.find((t: any) => t[0] === 'description')?.[1];
			if (!dTag || !title) return;

			const pTagsAll = event.tags.filter((t: any) => t[0] === 'p').map((t: any) => t[1]);
			// Wichtig: Für parametrized replaceable events ist die kanonische Adresse immer
			//   30301:<event.pubkey>:<d>
			// Daher MUSS der Owner/Author hier event.pubkey sein (p-tag Reihenfolge ist nicht garantiert).
			const canonicalOwner = event.pubkey;

			let userRole = 'viewer';
			if (canonicalOwner === pubkey) {
				userRole = 'owner';
			} else if (pTagsAll.includes(pubkey)) {
				userRole = 'editor';
			}

			// Same parser as the board handler: a hand-built subset here once wiped tags and repo links
			const boardProps = nostrEventToBoard(event);

			// 🔒 A local board with this d-tag belongs to its stored author: nobody else may overwrite it,
			// and the owner only with a newer event (LWW, as in handlers/board.ts).
			const localBoard = BoardStorage.loadBoard(dTag);
			if (localBoard?.author && localBoard.author !== canonicalOwner) {
				processedEvents.add(event.id);
				return;
			}
			const isNewer =
				!localBoard?.updatedAt ||
				unixSecondsToMs(event.created_at) > unknownTimestampToMs(localBoard.updatedAt);

			// An invitation is only listed: nothing is stored until the user accepts it (a board already stored is updated)
			const accepted = !!localBoard || BoardSharingOperations.isBoardAccepted(dTag, canonicalOwner);
			if (isNewer && accepted && typeof boardStore?.upsertBoardFromNostr === 'function') {
				boardStore.upsertBoardFromNostr(boardProps);
			}

			if (typeof boardStore?.handleSharedBoardEvent === 'function') {
				boardStore.handleSharedBoardEvent({
					id: dTag,
					name: title,
					description: description || undefined,
					createdAt: event.created_at ? unixSecondsToMs(event.created_at) : Date.now(),
					updatedAt: event.created_at ? unixSecondsToMs(event.created_at) : undefined,
					isShared: true,
					userRole,
					author: canonicalOwner,
				});
			}

			if (typeof boardStore?.refreshBoardIds === 'function') {
				boardStore.refreshBoardIds();
			}

			try {
				if (shouldToastNewSharedBoard({ boardId: dTag, boardAuthor: canonicalOwner, boardStore })) {
					const { toast } = await import('svelte-sonner');
					const ownerShort = `${event.pubkey.slice(0, 8)}...${event.pubkey.slice(-4)}`;
					toast.success('Neues Board geteilt', {
						description: `${ownerShort} hat "${title}" mit dir geteilt`,
					});
				}
			} catch {
				// Toast ist best-effort
			}

			processedEvents.add(event.id);
		} catch (error) {
			console.warn('⚠️ Fehler beim Verarbeiten eines Shared Board Events:', error);
		}
	}));

	// 6️⃣ Follow Set Events (Kind 30000)
	const oneDayAgo = Math.floor((Date.now() - 24 * 60 * 60 * 1000) / 1000);
	subscriptions.add(liveEvents({ kinds: [30000], '#p': [pubkey], since: oneDayAgo }, async (event: any) => {
		try {
			if (event.kind !== 30000) return;
			if (processedEvents.has(event.id)) return;

			const dTag = event.tags.find((t: any) => t[0] === 'd')?.[1];
			if (!dTag || !dTag.startsWith('board-followers-')) return;

			const boardId = dTag.replace('board-followers-', '');
			const boardAuthor = event.pubkey;

			processedEvents.add(event.id);

			try {
				let boardEvent = null;
				try {
					boardEvent = (await Promise.race([
						query({ kinds: [30301], authors: [boardAuthor], '#d': [boardId] }).then(
							(events) => events.sort((a, b) => b.created_at - a.created_at)[0] ?? null
						),
						new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 1000)),
					])) as any;
				} catch {
					// timeout: the board arrives through the normal subscription
				}

				if (boardEvent) {
					const eventDTag = boardEvent.tags.find((t: any) => t[0] === 'd')?.[1];
					const title = boardEvent.tags.find((t: any) => t[0] === 'title')?.[1];
					const description = boardEvent.tags.find((t: any) => t[0] === 'description')?.[1];

					if (eventDTag && title) {
						const pTags = boardEvent.tags
							.filter((t: any) => t[0] === 'p')
							.map((t: any) => t[1]);
						let userRole = 'viewer';

						const { authStore } = await import('$lib/stores/authStore.svelte.js');
						const currentUserPubkey =
							typeof authStore?.getPubkey === 'function' ? authStore.getPubkey() : null;

						if (currentUserPubkey && pTags.includes(currentUserPubkey)) {
							userRole = 'editor';
						}

						if (typeof boardStore?.handleSharedBoardEvent === 'function') {
							boardStore.handleSharedBoardEvent({
								id: eventDTag,
								name: title,
								description: description || undefined,
								createdAt: boardEvent.created_at
									? unixSecondsToMs(boardEvent.created_at)
									: Date.now(),
								updatedAt: boardEvent.created_at
									? unixSecondsToMs(boardEvent.created_at)
									: undefined,
								isShared: true,
								userRole,
								author: boardAuthor,
							});
						}

						try {
							if (
								shouldToastNewSharedBoard({
									boardId: eventDTag,
									boardAuthor,
									boardStore,
								})
							) {
								const { toast } = await import('svelte-sonner');
								const ownerShort = `${boardAuthor.slice(0, 8)}...${boardAuthor.slice(-4)}`;
								toast.success('Neues Board geteilt', {
									description: `${ownerShort} hat "${title}" mit dir als ${userRole} geteilt`,
								});
							}
						} catch {
							// Toast best-effort
							console.warn('ℹ️ Toast konnte nicht angezeigt werden (best-effort)');
						}
					} else {
						console.warn(
							`⚠️ Board Event fehlen kritische Tags: dTag=${eventDTag}, title=${title}`
						);
					}
				}
			} catch (fetchErr) {
				console.warn(
					`⚠️ Fehler beim Verarbeiten des Follow Set Events für Board ${boardId}:`,
					fetchErr
				);
			}
		} catch (error) {
			console.warn('⚠️ Unerwarteter Fehler beim Verarbeiten eines Follow Set Events:', error);
		}
	}));

	return subscriptions;
}
