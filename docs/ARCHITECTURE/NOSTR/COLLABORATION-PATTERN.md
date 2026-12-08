# Collaboration pattern for multi-author Nostr content

How this app lets several people edit one board when every user signs their own events, written so the
same approach can be reused for other NIPs and content types. Kanban wire details:
[`docs/GUIDES/Kanban-NIP.md`](../../GUIDES/Kanban-NIP.md). Sharing UI and roles:
[`BOARD-SHARING.md`](../BOARD-SHARING.md).

## The model

1. **One root event defines the thing and who may write to it.** An addressable event signed by the owner:
   `<kind>:<owner pubkey>:<d>`. Collaborators are `p` tags. The owner is always the signer, never a tag.
2. **Each collaborator signs their own copy of an item.** One logical item lives at one address per person
   who edited it. Its identity is the `d` tag across authors, plus an `a` tag pointing at the root.
3. **Readers build the state.** Load every copy, drop copies not signed by the owner or a listed
   collaborator, group by `d`, keep the newest. Every copy carries the full item, so the winner is complete
   and nothing is merged.
4. **Permission is checked when reading, not when writing.** Anyone can publish anything to a relay; hidden
   buttons are a courtesy. Removing someone from the root event makes their copies stop counting.
5. **Structure belongs to the owner.** Whatever lives in the root event (kanban: the columns) only the owner
   changes. Collaborators change items.

## Rules that make it hold up

| Topic | Rule |
|---|---|
| Newest wins | One function decides it, used by the loader, the live handler and the local merge. |
| Sender-set time | A millisecond tag breaks ties within a second, but counts at most up to the second after `created_at`. |
| Ties | Larger event id wins, so every client picks the same copy. |
| Delete | Republish the item with a tombstone tag. A NIP-09 delete only removes the signer's copy and lets older copies resurface. |
| Restore | A newer copy without the tombstone brings the item back. |
| Removing a collaborator | The owner republishes the item versions that person wrote last, tombstones included. Otherwise their edits vanish and deleted items return. |
| Comments | Regular events (NIP-22) pointing at the item. Query every address the item can have. |
| Foreign clients | They drop tags they do not know. Take those from the newest earlier own copy. |
| No owner known | Accept only the current user's events, never everyone's. |
| Queries | No time window on addressable events; page with `until`, because relays cap replies. |
| Untrusted values | Check every tag value where it is parsed and again where it is rendered. |
| One parser | Every path that reads an event uses the same parser. A hand-built subset once wiped fields here. |
| Encrypted content | Seal items with a per-root key (NIP-44), hand the key to collaborators as NIP-59 gift wraps from the owner; on removal, rotate the key for future writes. See `Kanban-NIP.md` "Encrypted boards". |
| Unsolicited shares | Being named in a `p` tag is an invitation. Store and announce nothing until the user accepts. Keep accepted and declined in the user's own lists (NIP-51) so every device agrees. |

## What you give up

- **No merging inside an item.** Two people editing the same item at once: one edit is lost.
- **Clocks matter.** The cap limits the damage but does not remove it.
- **Deleted items stay on relays** as tombstones and are loaded every time.
- **A reader must know the root event** before it can judge any item.
- **Removing a collaborator moves their last edits to the owner's key.** Their copies stop counting, so the owner
  republishes every item version they wrote last (tags unchanged: creator and edit time stay). The signature then
  says owner, not them. If no relay is reached at that moment, those edits fall back to older versions.

## Adapting it to another content type

1. Pick the root kind and the item kind. Decide what is structure (owner-only) and what is an item.
2. Define the item's identity (`d`) and its reference to the root (`a`).
3. Write one parser per kind and one "newest wins" function. Use them everywhere.
4. Loader: author filter, then group by `d`, then newest, then split off tombstones.
5. Give the live handler the same author filter and the same newest rule.
6. Pick the tombstone tag. Check what other clients for that NIP already write, and write theirs too.
7. List your extra tags and how they survive an edit in a foreign client.
8. Add the invitation step if the type can be shared with a person by naming them.
9. Test the trust edges: stranger's copy, removed collaborator, future timestamp, tie, tombstone then
   restore, unsafe tag value.

## Where it lives in this codebase

| Piece | Code |
|---|---|
| Group by `d`, newest wins, tombstones | `foldCardEvents`, `visibleCardEvents`, `versionWins`, `cardEventTimeMs` in `src/lib/utils/nostrEvents.ts` |
| Tag value checks | `safeColor` in `src/lib/utils/nostrEvents.ts`; links keep only `http(s)` in `nostrEventToCard` |
| Loader | `loadCardsForBoard` in `src/lib/stores/boardstore/nostr.ts` |
| Live handler | `src/lib/stores/boardstore/nostr/handlers/card.ts` |
| Root event updates, owner-only | `src/lib/stores/boardstore/nostr/handlers/board.ts` |
| Removing a collaborator | `adoptCardVersions` in `src/lib/stores/boardstore/nostr.ts`, called from `removeEditor` in `src/lib/stores/kanbanStore.svelte.ts` |
| Invitations | `isBoardAccepted`, `acceptBoard`, `declineBoard`, `syncAcceptedBoardsFromNostr` in `src/lib/stores/boardstore/sharing.ts`; UI in `src/routes/cardsboard/BoardsList.svelte` |
| Comments | `buildCardRefs`, `loadComments`, `subscribeToComments` in `src/lib/stores/boardstore/nostr/comments.ts` |
