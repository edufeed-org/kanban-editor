NIP for Kanban Boards
Nostr Implementation Proposal 
Copyright (c) 2025 Vivek Ganesan: https://raw.githubusercontent.com/vivganes/kanbanstr/refs/heads/main/NIP-100.md
======

Kanban Boards

### Private & Collaborative Boards (current implementation)

The current implementation handles private and collaborative boards via board-level `p`-tags (maintainers) and the application's store/permission model. Wrapping board events in `kind:1059` gift-wraps is not used by the runtime.

Key points:
- Use `p`-tags on the canonical `30301` board event to list maintainers who may edit the board.
- Use snapshot events (`30303`) for complete-state snapshots and for restore/rollback workflows.
- Encrypted boards seal their events with NIP-44 under a per-board key that the owner gift-wraps (NIP-59) to editors, see "Encrypted boards" below.

## Wire format v2 (this project)

The wire format follows what Kanbanstr and NoorNote implement of the NIP-100 draft, so boards can be edited in all three clients. Tags marked *ext* are project extensions; other clients ignore them. They are all multi-letter, so relays do not index them. Source of truth: `docs/superpowers/specs/2026-11-25-nip100-interop-design.md`.

### Board event (kind 30301)

Published only by the board owner.

```javascript
{
    "kind": 30301,
    "content": "",                       // MUST be empty (Kanbanstr runs JSON.parse on it)
    "tags": [
        ["d", "<board-d-identifier>"],
        ["title", "Board Name"],
        ["description", "Board description (markdown)"],
        ["alt", "Kanban board: Board Name"],   // NIP-31
        ["col", "<col-id>", "<col-name>", "<order>", "<color>"],  // 5th element ext
        ["p", "<maintainer-pubkey>"],    // one per maintainer, never the owner
        ["t", "<tag>"],                  // one t tag per value
        ["license", "cc-by-4.0"],        // ext
        ["state", "draft|published|archived"],  // ext
        ["repo", "30617:<announcement-pubkey>:<identifier>", "<relay hint>"]  // ext, one per linked git repo
    ]
}
```

- The owner is `event.pubkey`. It is never derived from a `p` tag; parsing drops any `p` equal to `event.pubkey` (legacy boards listed the owner as first `p`).
- Read only, never signed: kind 10317 (NIP-34 user grasp list, `g` relays) and 10018 (followed git repos, `a` tags) of the user fill the repo checklist of the new-board dialog.
- `repo` links an ngit repo (NIP-34 announcement, kind 30617) to the board; its open issues show up in the Inbox for the owner and maintainers. Only the owner sets it. Kanbanstr drops the tag on an edit there; the repos must then be linked again (placed tracker cards stay).
- A board event carries no `a` tag (Kanbanstr would treat it as a legacy board and parse `content` as JSON).
- Column names are unique within a board (case-insensitive, trimmed), because the name is the key cards use. Older boards may still have duplicates: before the owner publishes the board, later duplicates are renamed to "Name 2", "Name 3" (first free number) and their cards are republished. A maintainer on a board that still has duplicates writes the column id to the card's `s` for the affected columns.

### Card event (kind 30302)

Published by the owner or a maintainer.

```javascript
{
    "kind": 30302,
    "content": "",
    "tags": [
        ["d", "<card-d-identifier>"],
        ["a", "30301:<board-creator-pubkey>:<board-d-identifier>"],
        ["title", "Card Title"],
        ["description", "Card Description"],    // can contain markdown
        ["alt", "Kanban card: Card Title"],
        ["s", "In Progress"],                   // column NAME
        ["rank", "10"],                         // order within the column, ascending
        ["u", "https://attachment1", "Link title"],  // title element ext
        ["p", "<assignee-pubkey>"],             // plain assignee, no role element
        ["t", "<label>"],                       // one per label
        ["author", "<original-author-pubkey>"], // ext, carried forward on every edit
        ["name", "<author display name>"],      // ext
        ["color", "..."], ["image", "..."], ["state", "..."],  // ext
        ["ts", "<updated-at-ms>"],              // ext, last-write-wins tiebreak
        ["archived", "1"], ["binned"]           // ext, tombstone (see Delete)
    ]
}
```

- **Identity** is the `d` tag across authors. Each maintainer's edit is its own addressable event (`30302:<their pubkey>:<d>`). The card's state is the newest version (`ts`, else `created_at`) among events signed by the owner or a maintainer. `ts` is set by the signer, so it counts at most up to the second after `created_at`: a version stamped far in the future (wrong clock) does not keep winning. Every publish carries all fields forward.
- **Foreign edits keep our ext tags.** A winning version without `ts` was written by a foreign client (e.g. Kanbanstr), which drops our `color`, `image`, `author` and `state` tags. For each of these the version does not carry, this client takes the tag from the newest earlier version of that card that has a `ts` tag (among owner/maintainer versions; on a live event, from the local card). A version with `ts` is ours: a missing tag there means cleared, nothing is inherited. Tombstones are untouched, no other tags are carried over. The next publish writes the values from the card model, so they reappear on the wire. On the load path (`loadCardsForBoard`) the local card fills any of the four fields still missing after the fold, also when the relay holds an own version; a device with no local copy cannot recover the values. Known limit: `Card.update` ignores undefined values, so an own version that cleared the colour does not clear the local colour on the live and the load path, and a later foreign edit can inherit that stale colour.
- **One publish per address per second.** Relays compare `created_at` in whole seconds and drop a second event at the same address within one second. A client publishes each board/card address at most once per second, with `created_at` greater than the last one for that address and never ahead of the clock; a request in the same second is deferred to the next second and built from the state at that moment. `ts` stays the real millisecond time. (This client also records a deferred publish in localStorage, so a reload or close inside the wait republishes it on the next start, above the `created_at` already used — unless the relay cannot be reached (kept for later) or already holds a newer version or kind 5 of that address or its board (dropped). A recovered card tombstone carries only `d`, `a`, `title`, `alt`, `s`, `rank`, `["archived","1"]` and `["binned"]`.)
- **Column** is resolved from `s`: exact name, then case-insensitive name, then legacy column id, then the legacy `col_label`. On a miss a card that already exists locally keeps its column; a new card goes to the first column.
- **Board reference** is the `a` tag whose value starts with `30301:` (tracker cards may carry a second `a` tag).
- **Tracker cards** for ngit issues, pull requests and root patches: a card with `["k","1621"]`, `["k","1618"]` or `["k","1617"]` and an `e` tag holding the event id (64 hex) is shown (`alt` reads `Git issue:`, `Pull request:` or `Patch:`; only patches with `["t","root"]` are offered, and a patch without a `subject` tag shows its `Subject:` line); any other card with a `k` tag is skipped. `d` is `<board d>-<issue id>`, so one issue is one card per board and two maintainers placing it produce the same card. `title` and `alt` (`Git issue: <subject>`) are a snapshot at placement time for clients without tracker support; this client shows the live issue subject, body and labels and writes no `description` or `t`. The status (open, resolved, closed, draft) is the newest kind 1630–1633 event for the issue signed by the issue's author or by the repo announcement's pubkey or `maintainers` (one level). Labels are the issue's `t` tags plus the `["l", <label>, "#t"]` tags of kind 1985 (NIP-32) events that reference the issue by `e` and are signed by the same set of pubkeys; they only add. Assignees are the `p` tags of the newest kind 1985 role event for the issue (`["L","role"]`, exactly one `["l","assignee","role"]`, exactly one `e`), signed by the repo announcement's pubkey or `maintainers` (not the issue author); an event without `p` clears the list. On pull request and root patch cards, reviewers are read the same way from `["l","reviewer","role"]` events, which may be signed by a maintainer or by the PR/patch author; reviewer events on issues are ignored. This client publishes both kinds of list (wiki article `edufeed-git-assignees-reviewers`). Deleting the card writes the usual tombstone; placing the issue again publishes a newer version at the same address, which wins. The repo (trust set, name, link) is the linked repo named by any of the issue's `30617:` `a` tags (its own coordinate or the same identifier under one of its trusted pubkeys); otherwise the first `a` tag whose announcement loads. When the status events cannot be read, the last known status is kept (never "open" by default). The issue text and labels are never written to an event: snapshots (kind 30303, including the Edufeed publish) carry a tracker card with its title snapshot only, empty `content`, no labels and `tracked` reduced to `kind`, `eventId`, `relay`; a tracker card cannot be duplicated. **Linked issues and PRs** (read only, nothing is written): NIP-34 has no "closes" tag, so an issue and a PR/root patch count as linked when the PR quotes the issue (`["q", <issue id>, …]`, as clients add for `nostr:nevent1…` in the PR text, e.g. "Resolves: nostr:nevent1…"), or when a NIP-22 comment on the issue (`E` = issue id) quotes the PR (`q`) and is signed by the repo announcement's pubkey or `maintainers` or by the PR's author. Both must carry an `a` tag of the card's repo. Issue cards show their linked PRs, PR and patch cards the issues they close, each with its status read as above. While a board is open this client keeps a live subscription `{kinds:[1630,1631,1632,1633,1985], "#e":[<tracked ids and linked ids>]}`, plus `{kinds:[1618,1617], "#q":[<issue ids>]}`, `{kinds:[1111], "#E":[<issue ids>]}` and `{kinds:[1111], "#q":[<PR ids>]}` for new links, and re-reads only the cards an incoming event names. Relays cap one answer (often 500 events), so repo-wide issue, status and link queries are paged with `until`.
- **Delete** = republish with BOTH `["archived","1"]` (NoorNote) and `["binned"]` (Kanbanstr); neither tag is in the NIP-100 draft. A card is hidden when its winning version carries either tag; a newer version without them restores it. The same holds for a card deleted in this client: the local delete record (ms) only rejects versions that are not newer than the delete; a newer version brings the card back and clears the record. No NIP-09 kind 5: an `a`-addressed deletion would also remove the tombstone just published at the same address, and other maintainers' older versions would resurface.
- **Column rename** (owner only) republishes the board and every card in that column with the new `s` and a fresh `ts`.
- Card `p` tags are assignees only (metadata), NOT edit permission. Only the board's `p` tags (maintainers) grant write permission.
- Legacy tags are still read, never written: `col_label` (column fallback), `label`, `r` (links), `comment-count`, role element on `p`.

### Comment event (kind 1111, NIP-22)

```javascript
{
    "kind": 1111,
    "content": "Comment text",
    "tags": [
        ["A", "30302:<card-version-pubkey>:<card-d-identifier>"], ["K", "30302"], ["P", "<card-version-pubkey>"],
        ["a", "30302:<card-version-pubkey>:<card-d-identifier>"], ["e", "<card-event-id>"],
        ["k", "30302"], ["p", "<card-version-pubkey>"]
    ]
}
```

- A card has one address per maintainer who edited it. Readers query every address (`30302:<pk>:<d>` for each pubkey in owner, maintainers and card `author`): `{kinds:[1111], "#A":[...]}` plus legacy `{kinds:[1], "#a":[...]}`. Writers publish kind 1111 only.
- Comments stay flat (no threaded replies). Deletion stays NIP-09 by the comment's author.
- **Tracker cards** (not on encrypted boards): comments belong to the issue. Readers add `{kinds:[1111], "#E":[<issue id>]}` and legacy NIP-34 replies `{kinds:[1], "#e":[<issue id>]}`, also on the issue's git relay hint and `wss://relay.ngit.dev`. Writers publish a NIP-22 comment on the issue: `["E", <issue id>, <relay>, <issue author>]`, `["K","<1621|1618|1617>"]` (the tracked kind), `["P", <issue author>]`, and the same as lowercase `e`/`k`/`p`; no `A` tag. It goes to the board relays plus those git relays (a local-only board publishes nothing), so git clients like gitworkshop show it. Deleting the card does not delete these comments. On encrypted boards tracker-card comments stay sealed on the card.
- **Opening issues:** on a board with linked repos the client can open a new issue (kind 1621, NIP-34: `a` = repo coordinate, `p` = repo owner, `subject`, `alt`, body in `content`) on the repo's relays and place it as a tracker card right away.

### Notification bell (client behaviour, no new events)

Logged-in users get a bell for git activity that concerns them, read from their NIP-65 read relays, `wss://relay.ngit.dev` and the relays of their own and followed repos, independent of the open board. Filters (as gitworkshop, plus roles): `{kinds:[1111], "#P":[me], "#K":["1617","1618","1621"]}`, `{kinds:[1621,1618,1617,1619,1630,1631,1632,1633], "#p":[me]}`, `{kinds:[1985], "#p":[me], "#L":["role"]}`, and for every issue/PR where the user is a current assignee or reviewer `{kinds:[1111,1619], "#E":[roots]}` (ngit tags PR updates with `E`/`P` only) and `{kinds:[1985,1630–1633], "#e":[roots]}` (role events here also bring a new list that removes the user). Own events are dropped; statuses and PR updates count only from the root author or the repo maintainers; a role event counts only when it is itself a valid list naming the user and the user is in the current list; a new issue/PR that tags the user counts only in a repo the user owns or maintains; entries whose root cannot be loaded are hidden; events dated more than 10 minutes ahead of the local clock are ignored, and "mark all read" never moves the read cursor more than that ahead. One entry per root, newest first. Read state is per browser (`localStorage` `kanban-notifications:<pubkey>`, `{rb, ri}` as gitworkshop). gitworkshop's own bell does not read kind 1985, so assignments and review requests show there only as the events they are.

### Encrypted boards (*ext*)

A board created with `publishState: 'encrypted'` publishes its board (30301), cards (30302), snapshots (30303) and comments (1111) sealed, like NIP-51 private list items:

- Public tags: only what relays need for lookups, plus the board key id. 30301: `d`, `ek`. 30302 and 30303: `d`, `a`, `ek`. 1111: `A`, `ek`.
- `ek`: `["ek", <board key pubkey>, "30301:<owner>:<d>"]`, the board key the event is sealed with and the board it belongs to. A client looks the key up only for that board and refuses an `ek` whose board differs from the event's own (board: `30301:<signer>:<d>`; cards and snapshots: their `a`), so a key someone handed out for their own board never encrypts another board's data. Every encrypted board has its own random key pair; writers (owner and editors, each signing their own copies) use the `ek` of the newest board event they can read, which only the owner publishes.
- `content`: NIP-44 v2 of `JSON.stringify({ tags, content })` with every other tag (`title`, `alt`, `state`, `col`, `p`, `s`, `ts`, `archived`, `e`, `K`, `P`, …) and the original content, encrypted with the conversation key of the board key with itself (`getConversationKey(boardSk, boardPk)`), so anyone holding the board secret can read it. Boards from before board keys (no `ek`) are encrypted by the author to their own pubkey and cannot be shared.
- Key delivery: the owner sends a NIP-59 gift wrap (kind 1059, one per recipient, also to the owner for other devices). Its rumor has kind 30305, `["a", "30301:<owner>:<d>"]` and content `{"keys": {"<board pubkey>": "<board secret>", …}}` with every key the board has had, so history stays readable. A client accepts a key rumor only when the seal is signed by the board's owner. The wrap carries a multi-letter marker tag `["kanban-board-key"]` so clients open only key wraps, not the user's NIP-17 messages; relays don't index it. A key for someone else's board is the invitation (the board's `p` tags are encrypted).
- Removing an editor: the owner creates a new board key, republishes the board under it and wraps all keys to the remaining editors and themselves. Existing cards are not re-encrypted (the removed person already read them). The removed person's copies stop counting as for any removed editor.
- Readers that hold the key decrypt and merge the tags back, then parse the event as usual. An event whose `content` is a NIP-44 payload but cannot be decrypted is dropped, not shown as an empty board.
- `d` stays the random hex id, so no name is visible. Kind 5 deletions and the presence heartbeat (20000, `a` only) are not sealed.
- Relays still see kinds, the author pubkey, timestamps, the number of cards and edits, and which events reference the same board.
- Only the owner invites to an encrypted board. Encrypted boards cannot be read by Kanbanstr or NoorNote. Encryption is chosen when the board is created and cannot be switched.
- Not hidden: an editor who has not fetched a new key yet writes with the previous one for a while; the removed person keeps what they already decrypted; relays see that someone received a board-key wrap.

Implementation: `src/lib/nostr/sealed.ts` (`seal` in `SyncManager.signAndPublish`, `unseal` in `query()` and `liveEvents()`), `src/lib/nostr/boardKeys.ts` (keyring per account), `src/lib/nostr/giftWrap.ts`, `src/lib/stores/boardstore/boardKeySync.ts` (send and collect keys).

### Removed: kind 8571 (column order patch)

The project-private column order patch event is no longer published or subscribed. Column add, rename, reorder and delete are owner-only (they go through the board event). Maintainers can move cards between columns (card `s` and `rank`) but cannot change the column set.

### Migration

When the owner opens their own board while logged in, the client republishes in v2 only what is still legacy: the board event if it is legacy (owner in `p`, non-empty `content`, multi-value `t`), and each card whose winning version is legacy (`col_label`, `label` or `r`), with a fresh `ts`. Cards already in v2 are left alone. This is silent and resets `updatedAt` only of the migrated cards. A legacy card whose column cannot be resolved (`s` and `col_label` both miss) is shown in the first column and not republished. Duplicate column names are made unique first. The check looks only at winning versions, so it is idempotent.

### Open questions for the NIP-100 draft

Gaps we hit while making this app interoperate with Kanbanstr and NoorNote (2026-11). Each is something
the draft (nostr-protocol/nips#1665) does not define, so clients diverged. Kept here as input for a
proposal to the NIP.

1. **Bin, archive and delete are three different things, and the draft defines none.**

   | Client | Tag | Meaning | Reversible |
   |---|---|---|---|
   | Kanbanstr | `["binned"]` | Card is in the bin; hidden by default, a toggle shows it | Yes, un-bin |
   | NoorNote | `["archived","1"]` | Ticket is done and out of the way; real deletion is a separate NIP-09 kind 5 | Not in the UI |
   | This app | both tags | Card was deleted | No UI to restore |

   Because we write both tags, a card deleted here appears in Kanbanstr's bin and a maintainer can
   restore it there. We also cannot tell an incoming "binned" from an incoming "archived": both are
   simply hidden. A NIP rule should name the states separately, for example one tag with a value
   (`["status-flag","binned"|"archived"|"deleted"]`) or distinct tags with defined meaning, and say which
   of them a client may undo. It should also say how a delete works for a card that several
   maintainers have published versions of, since NIP-09 only removes the signer's own version.
2. **`s` holds the column name.** Renaming a column forces a republish of every card in it, and a card
   whose `s` matches no column is lost or parked. A column id in `s` (the `col` tag already has one)
   would make renames free.
3. **Card identity across authors is implied, not specified.** The draft says the latest event by a
   maintainer wins, but not that cards are folded by `d` across pubkeys, nor how ties in the same
   second are broken. We use an extra `ts` tag (milliseconds, capped at the second after `created_at`) and the larger event id.
4. **Who may publish a card.** The draft allows owner and maintainers only. NoorNote accepts the
   card's original author as well (open intake), so its user tickets are invisible in Kanbanstr.
5. **Comments are not specified.** NoorNote and this app use NIP-22 (kind 1111); a card has one
   address per editor, so a reader must query all of them.
6. **Tracker cards reuse the `a` tag** for the tracked event, next to the `a` tag for the board. A
   reader has to pick the board by its `30301:` prefix. Kanbanstr also treats a *board* event that
   carries any `a` tag as its legacy format, so a board cannot link to anything with an `a` tag.
7. **Fields a client does not know are dropped on edit.** Kanbanstr rewrites a card from its own
   model, so our ext tags (author, colour, image, state) disappear after an edit there. This client restores
   those four from the card's earlier own version (see Identity above); a NIP rule to carry unknown tags
   forward would fix it for every client.
8. **Board `content` is not constrained.** Kanbanstr parses a non-empty board `content` as JSON (its
   old format) and drops the board when that fails, so a board with a plain-text description in
   `content` is invisible there. The draft should say `content` is empty.
9. **No way to link a board to a repo.** This app adds a board tag `["repo","30617:<pk>:<id>","<relay>"]`
   to collect a repo's issues for placing as tracker cards. Other clients drop it on edit (see 7). A
   NIP-defined tag (or allowing a non-legacy `a` tag on boards, see 6) would let it survive.
10. **Two publishes of one address within a second.** `created_at` has whole-second resolution and
   relays keep one event per address, so the second publish is dropped. The draft's "use the event
   timestamp to resolve conflicts" does not cover this; we defer the second publish to the next second.

Status: not raised upstream. The draft's pull request is still open (last author activity
2025-02); these notes are ours until someone turns them into a comment or proposal there.

### Tracker Card Event

In case one wants to just track another nostr event (like a tracker card, without modifying the original event), one can designate a tracker card using a `k` tag to denote kind and `e` tag to denote the nostr event to be tracked.  

```javascript
{
    "created_at": 34324234234, //<Unix timestamp in seconds>
    "kind": 30302,
    "tags": [
        ["d", "<new-tracker-card-d-identifier>"],
        ["k", "1"], //this one tracks a text note
        ["e", "<event-id>", "<relay-url>"] // as per NIP-10 
        // other fields as per card event above...
    ],
}
```
In case of tracking a replaceable event, one can use `a` tag instead of the `e` tag above.

In case of tracking another Kanban card (30302) event, one cannot use 'a' tag as that is already used for board association.  Hence, we use tags similar to git issues (NIP-34)
```javascript
{
    "created_at": 34324234234, //<Unix timestamp in seconds>
    "kind": 30302,
    "tags": [
        ["d", "<new-tracker-card-d-identifier>"],
        ["k", "30302"], //this one tracks a text note
        ["refs/board", "30301:<target-board-creator-pubkey>:<target-board-d-identifier>"], // very much like git issues
        ["refs/card", "<tracked-card-d-identifier>"
    ],
}
```

The clients MAY display this tracker card like they display the tracked event, or using the 'alt' tag of the original event if not supported.

Any `30302` event with a `k` tag will be treated as a tracker card.

#### Automatic movement of tracker cards

In case of tracked card, its status is deemed to be the `s` tag value of the event it tracks. 

This allows the automatic movement of a card (like a Git issue) across different columns as the card's status changes in the source system, without any manual updates in the board.  

If the tracked event does not have an `s` tag, then tracker card event's `s` tag is shown as the status of the card.

### Linking a card to another card

To establish relationships like parent-child, blocked by, etc, we need the possibility link a card to another card using a relationship.

In order to link any card to an existing card, we add a `refs/link` tag to it with the following format

```javascript
['i','kanban:<target-board-creator-pubkey>:<target-board-d-identifier>:<linked-card-d-identifier>','link label','link label for the reverse direction']
```

For example, to designate a card as a child of another card, you could add the tag

```javascript
['i','kanban:<board-of-parent-card-creator-pubkey>:<board-of-parent-card-d-identifier>:<parent-card-d-identifier>','is a child of','is a parent of']
```

In order to say that the current card is blocked by another card, you could add the tag

```javascript
['i','kanban:<board-of-blocker-card-creator-pubkey>:<board-of-blocker-card-d-identifier>:<blocker-card-d-identifier>','is blocked by','blocks']
```

Clients MAY show easy drop-downs to designate the link labels so that the users don't have to type it.



### Event Kinds

- 30301: Kanban Board Definition
- 30302: Kanban Card
- 30303: Board Snapshot (project extension, addressable)
- 1111: Card comment (NIP-22); legacy kind 1 comments are still read
- 8571 (column order patch) was removed, see "Wire format v2"

### Required Tags

#### Board Events (kind: 30301)
- `d`: Unique identifier for the board
- `title`: Board name

#### Card Events (kind: 30302)
- `d`: Unique identifier for the card
- `title`: Card title
- `a`: This points to the board that this card belongs to

### Access Control

1. Only the board creator can:
   - Modify board

2. Only the board maintainers can:
   - Add a card to the board
   - Publish edits to the existing cards (including the status)

   Column add, rename, reorder and delete are owner-only (board event); maintainers cannot change the column set.

3. Any user can:
   - View the board and cards
   - React, comment, zap on board and cards

### Client Behavior

Clients MAY:
- Display boards in a visual column layout
- Allow drag-and-drop card movement for authorized users
- Implement proper authorization checks before allowing modifications
- Implement additional features like card labels, due dates, or assignments
- Support board templates
- Provide filtering and search capabilities
- Prioritize to show the maintainer comments on cards

## Security Considerations

1. Clients MUST verify event signatures and delegation tokens before allowing modifications
2. Relays MAY implement additional spam prevention measures
3. Relays MAY choose to retain only a few recent versions of board and card events.

## Implementation Notes

To maintain a consistent board state:

1. Clients should handle concurrent updates by:
   - Using the event timestamp to resolve conflicts
   - Maintaining card order within columns

2. For performance, clients can:
   - Cache board and card data locally
   - Use efficient subscription filters when requesting updates

## Client-Relay Communication Example

```javascript
// Subscribe to the cards of a board
{
"kinds": [30302],
"#a": ["30301:<board-creator-pubkey>:<board-d-identifier>"]
}

// Subscribe to the comments of a card (all card addresses, NIP-22)
{
"kinds": [1111],
"#A": ["30302:<card-version-pubkey>:<card-d-identifier>"]
}
```

### Private & Collaborative Boards

To support private boards accessible only to a specific group of users, this NIP proposes the use of **NIP-59 Gift Wrap**. All events associated with a private board MUST be wrapped within a `kind: 1059` (GiftWrap) event. This allows for efficient filtering using a context tag on the outer wrapper.

**Principle:** A unique, non-human-readable context tag is created by hashing the board's unique address (`<kind>:<pubkey>:<d-tag>`). This hash is added as a `t`-tag to the outer `kind: 1059` wrapper, allowing clients to fetch only events related to a specific board.

---

#### Example 1: Creating a Private Board

Let's assume a board with two members: `<creator-pubkey>` and `<member1-pubkey>`.

**1. Define Board Address and Context Hash:**
-   Board Address: `30301:<creator-pubkey>:my-private-project`
-   Context Hash (`t`-tag): `sha256("30301:<creator-pubkey>:my-private-project")` -> `8c8a...`

**2. Create the Inner Board Event (`kind: 30301`):**
This is a standard board event, but it **must** include `p`-tags for all maintainers (the owner is the event pubkey and gets none).

```javascript
// Inner Event (The "Gift")
{
    "kind": 30301,
    "pubkey": "<creator-pubkey>",
    "created_at": ...,
    "tags": [
        ["d", "my-private-project"],
        ["title", "My Secret Project"],
        ["description", "A private board for planning world domination."],
        ["p", "<member1-pubkey>"]
        // ... other board tags like "col"
    ],
    "content": ""
}
```

**3. Wrap it in a `kind: 1059` Event:**
This is the event that gets published to relays.

```javascript
// Outer Wrapper (Published Event)
{
    "kind": 1059,
    "pubkey": "<creator-pubkey>",
    "created_at": ...,
    "tags": [
        ["p", "<creator-pubkey>"],
        ["p", "<member1-pubkey>"],
        ["t", "8c8a..."] // The context hash for efficient filtering
    ],
    "content": "<encrypted JSON of the inner kind: 1111 event>"
}
```

---

## 3. Snapshot Event (Kind 30303)

**Status:** Addressable (30000-39999); uniqueness comes from the `d` tag  
**Purpose:** Manual snapshots of complete board state for version control & rollback

```javascript
{
    "kind": 30303,           // Addressable, unique d tag per snapshot
    "created_at": 1730000000,
    "tags": [
        ["d", "<board-d-identifier>:<unix-seconds>"],  // without a unique d, relays keep only the newest snapshot per author
        ["a", "30301:<board-creator-pubkey>:<board-d-identifier>"],
        
        // Snapshot Metadata
        ["v", "Sprint-3 Planning"],  // User label (not version number!)
        ["r", "manual"],              // Reason: 'manual' (user-clicked button)
        ["t", "1730000000"]           // Timestamp
    ],
    "content": "{...complete board JSON with all cards...}"
}
```

**Content Format:**
```json
{
    "id": "project-alpha",
    "name": "Project Alpha",
    "description": "Board Description",
    "columns": [
        {
            "id": "col1",
            "name": "Backlog",
            "cards": [
                { "id": "card1", "heading": "Task 1", "content": "...", ... }
            ]
        }
    ],
    "publishState": "private",
    "author": "<board-creator-pubkey>"
}
```

**Key Points:**
- ✅ **No overwrites:** The unique `d` tag makes every snapshot its own event
- ✅ **Complete state:** Full board JSON in content (no need to fetch old 30302s)
- ✅ **User-labeled:** `v` tag contains user description (e.g. "Before Refactor")
- ✅ **Rollback:** Restore to any snapshot by loading JSON + reconstructing board

**Relay Query (load all snapshots for a board):**
```javascript
{
    "kinds": [30303],
    "#a": ["30301:<board-creator-pubkey>:<board-d-identifier>"]
}
```

---

## 4. Ephemeral "Now Editing" Event (Kind 20001)

**Status:** Ephemeral (not persisted)  
**Purpose:** Soft lock - indicate that a user is currently editing a card

```javascript
{
    "kind": 20001,           // Ephemeral (TTL ~5 min)
    "created_at": 1730000000,
    "tags": [
        ["a", "30302:<card-creator-pubkey>:<card-d-identifier>"],
        ["d", "editing-<card-id>"],
        ["expires", "1730000300"]  // 5 min TTL
    ],
    "content": "{ \"user\": \"Alice\", \"clientId\": \"xyz...\", \"startedAt\": \"2025-10-26T10:00:00Z\" }"
}
```

**Key Points:**
- ✅ **Ephemeral:** Not persisted by relays (expires after TTL)
- ✅ **Warning signal:** Other clients see this event and show warning (Anna is editing)
- ✅ **Soft lock:** Not a hard lock - Paul can still edit, but sees warning
- ✅ **Auto-refresh:** Client republishes every 4 min (before expiration)

**Use Case (Conflict Prevention):**
```
09:00 Anna opens card → publishes Kind 20001 event
09:02 Paul opens same card → sees ephemeral event, shows warning
09:05 Anna saves → Conflict detection runs (3-way merge)
09:10 Both changes merged & published
```

---

## Reference: Tag Summary

| Tag | Kind | Purpose | Example |
|-----|------|---------|---------|
| `d` | 30301, 30302, 30303 | Event ID (snapshot: `<board-id>:<unix-seconds>`) | `"project-alpha"` |
| `a` | 30303, 20001 | Reference to other event | `"30301:pubkey:board-id"` |
| `v` | 30303 | Version/Snapshot label | `"Sprint-3 Planning"` |
| `r` | 30303 | Reason (manual/auto) | `"manual"` |
| `t` | 30301, 30302, 30303 | Board tag / card label (one per value); snapshot: timestamp | `"physics"` |
| `title` | 30301 | Board name | `"Project Alpha"` |
| `description` | 30301 | Board description | `"..."` |
| `pub` | 30301, 30302 | Publish state | `"private"` or `"published"` |
| `col` | 30301 | Column definition | `["col", "id", "name", "order", "color"]` |
| `s` | 30302 | Column reference (column NAME) | `"In Progress"` |
| `alt` | 30301, 30302 | Human-readable summary (NIP-31) | `"Kanban card: ..."` |
| `author` | 30302 | Original author pubkey (ext) | `"82341f..."` |
| `archived` | 30302 | Delete tombstone (ext, NoorNote) | `"1"` |
| `binned` | 30302 | Delete tombstone (ext, Kanbanstr, no value) | `["binned"]` |
| `p` | 30301, 30302, 30303 | Pubkey (board: maintainer, never the owner; card: assignee) | `"82341f..."` |
| `u` | 30302 | URL attachment (title as 3rd element) | `["u", "https://...", "Title"]` |
| `expires` | 20001 | Expiration timestamp | `"1730000300"` |

---
````"
}
```

---

#### Example 2: Adding a Card to the Private Board

**1. Create the Inner Card Event (`kind: 30302`):**
The card references the board via the `a`-tag; its `p` tags are plain assignees.

```javascript
// Inner Event (The "Gift")
{
    "kind": 30302,
    "pubkey": "<creator-pubkey>",
    "created_at": ...,
    "tags": [
        ["d", "new-card-123"],
        ["title", "Design the Lair"],
        ["description", "The lair needs a volcano."],
        ["a", "30301:<creator-pubkey>:my-private-project"],
        ["s", "Backlog"],
        ["p", "<member1-pubkey>"]
    ],
    "content": ""
}
```

**2. Wrap it in a `kind: 1059` Event:**
The wrapper uses the **same context hash (`t`-tag)** as the board.

```javascript
// Outer Wrapper (Published Event)
{
    "kind": 1059,
    "pubkey": "<creator-pubkey>",
    "created_at": ...,
    "tags": [
        ["p", "<creator-pubkey>"],
        ["p", "<member1-pubkey>"],
        ["t", "8c8a..."] // The SAME context hash
    ],
    "content": "<encrypted JSON of the inner kind: 30302 event>"
}
```

---

#### Example 3: Commenting on a Private Card

**1. Create the Inner Comment Event (`kind: 1111`, NIP-22):**
The comment references the card via the `A`/`a` tags.

```javascript
// Inner Event (The "Gift")
{
    "kind": 1111,
    "pubkey": "<member1-pubkey>",
    "created_at": ...,
    "tags": [
        ["A", "30302:<creator-pubkey>:new-card-123"], ["K", "30302"], ["P", "<creator-pubkey>"],
        ["a", "30302:<creator-pubkey>:new-card-123"], ["e", "<card-event-id>"],
        ["k", "30302"], ["p", "<creator-pubkey>"]
    ],
    "content": "A shark tank would also be a great addition."
}
```

**2. Wrap it in a `kind: 1059` Event:**
Again, the wrapper uses the same board context hash.

```javascript
// Outer Wrapper (Published Event)
{
    "kind": 1059,
    "pubkey": "<member1-pubkey>",
    "created_at": ...,
    "tags": [
        ["p", "<creator-pubkey>"],
        ["p", "<member1-pubkey>"],
        ["t", "8c8a..."] // The SAME context hash
    ],
    "content": "<encrypted JSON of the inner kind: 1111 event>"
}
```