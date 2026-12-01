# Issue tracker cards: ngit issues on a board

Status: draft for approval (2026-11-30)

## Intent

laoc wants to manage ngit issues on a board: see every issue of the repos a project consists of,
put them into the board's own columns (Backlog, Next, In progress, …), order them, and see at a
glance whether an issue is still open. A project board may cover several repos.

Today the app recognises NIP-100 tracker cards (a kind 30302 card with a `k` tag) and drops them
(`handlers/card.ts`, `kanbanStore.svelte.ts` `loadCardsFromNostr`). Nothing renders or creates them.

## Goals

1. A board can be linked to one or more ngit repos (NIP-34 announcements, kind 30617).
2. All open issues (kind 1621) of the linked repos that are not yet on the board appear in an
   **Inbox** lane, without anyone adding them by hand.
3. Dragging an issue from the Inbox into a column publishes a standard NIP-100 tracker card. From
   then on it is moved and ordered like any card.
4. A tracker card shows the issue's subject, body, labels, repo name and current status
   (open / draft / resolved / closed), and links to the issue on gitworkshop.dev.
5. Tracker cards published by another NIP-100 client for a kind-1621 issue are shown the same way.

## Non-goals (this spec)

- Changing an issue's status from the board (publishing kinds 1630–1633). Next step after this one.
- Creating issues from the board.
- Showing or writing the issue's own comment thread. The card links to gitworkshop for that.
- Adding a single issue by pasting its link. The Inbox is the only way to place an issue.
  (My call: with repos linked it is redundant; add it later if issues from unlinked repos are needed.)
- Pull requests / patches (kinds 1617, 1618) and tracker cards for any other kind. Those stay skipped.
- Automatic movement between columns. The draft's rule (take the tracked event's `s` tag) does not
  apply to git issues, which have no `s` tag.

## Anti-goals

- The board must never show an issue status set by someone without the right to set it.
- Linking a repo must not make the board unreadable in Kanbanstr or NoorNote.
- Issue text must not be copied into the card event as if it were the card's own content, where it
  would go stale and be editable.

## Constraints

- Columns are owner-only and live in the board event. The Inbox is therefore **not** a column: it is
  a lane the app draws, and it is never written to the board event.
- A board event must not carry an `a` tag: Kanbanstr treats a board with any `a` tag as its legacy
  format (`docs/GUIDES/Kanban-NIP.md`, open question 6).
- Card identity is the `d` tag across authors; the newest version among owner and maintainers wins
  (existing fold). Only the board's owner and maintainers may publish cards.
- Issues and their status events live on the repo's relays, usually not the board's relays.
- AGENTS.md rules apply: all mutations through `boardStore`, every new model field goes through
  `getContextData()` and `reconstructBoard()`, documentation DoD.
- e2e runs against the local relay only; its kind allowlist (`docker-relay-config.toml`) needs
  30617, 1621 and 1630–1633.

## Approaches considered

- **A. Hand-picked tracker cards.** Paste an issue link, get a tracker card. Smallest, but new issues
  never appear on their own, so the board is never complete. Not enough for issue management.
- **B. Board linked to repos, with an Inbox (chosen).** New issues appear without action; columns and
  order stay the board's own; placed issues are ordinary tracker cards other clients can read.
  laoc chose this and added that a board must be able to span several repos.
- **C. Status board.** Fixed columns from the issue states, drag = status change. No own columns or
  order, needs repo rights for every move, and duplicates gitworkshop's list.

## Design

### Wire format

**Board (30301)** gets one tag per linked repo, repeatable:

```
["repo", "30617:<announcement pubkey>:<identifier>", "<relay hint>"]
```

Our own tag, not in the draft. Only the owner can change it (it is part of the board event).
Known limit: if the owner edits the board in Kanbanstr, the tag is dropped like any tag Kanbanstr
does not know; the repos then have to be linked again. Placed tracker cards are not affected.

**Tracker card (30302)**, per the draft:

```
["d", "<board d>-<issue event id>"]  // deterministic, see below
["k", "1621"]
["e", "<issue event id>", "<relay hint>"]
["title", "<issue subject at placement time>"]
["alt", "Git issue: <subject>"]
["s", "<column name>"], ["rank", "…"], ["a", "30301:<owner>:<board>"]
+ this app's usual tags (ts, author, state, color)
```

- `d` is built from the board's `d` and the issue's event id. Two maintainers who place the same
  issue on the same board produce the same card, and the existing fold merges them. The board part
  is needed because a card's address has no board in it: with the bare issue id, placing an issue
  on a second board would replace the card on the first. One issue can therefore sit on several
  boards, as separate cards.
- An issue counts as **placed** on a board when a winning, non-tombstoned tracker card of that board
  has an `e` tag with the issue's id, whatever its `d`. A foreign tracker card with a different `d`
  for an already placed issue is shown as a second card (accepted; rare).
- `title`/`alt` are a snapshot so that clients without tracker support show something readable.
  This app always prefers the live issue subject. No `description` is written.
- Removing the card writes the usual tombstone. The issue then counts as not placed and returns to
  the Inbox if it is still open.

### Reading issues

- For each linked repo: load the announcement (30617) from the hint relay and the board's relays.
  Its `relays` tag gives the relays to read issues and status from; its `maintainers` tag plus the
  announcement's pubkey gives the people trusted for status.
- Issues: kind 1621 with an `a` tag pointing at the repo. Query the coordinate of every trusted
  maintainer (`30617:<maintainer>:<identifier>`), since issues may reference any of them.
- Status of an issue: the newest event of kinds 1630 (open), 1631 (resolved), 1632 (closed),
  1633 (draft) that references the issue and is signed by the issue's author or a trusted
  maintainer. No such event means open.
- Trust for a repo that is not linked to the board is taken from the announcement named in the
  issue's `a` tag. That is safe: the only person who can choose that tag is the issue's author, who
  may set the status anyway.
- Everyone who can see the board sees tracker cards with live issue data, including viewers who are
  not logged in. Only the Inbox is limited to people who may publish cards.
- While the board is open, new issues and status changes arrive live (`liveEvents`).
- A tracker card whose issue cannot be loaded shows the snapshot title and a note that the issue is
  not reachable. A tracker card for an issue of a repo that is not linked to the board is still
  shown; its repo is taken from the issue's `a` tag for name and status trust.

### Model

`Card` gets an optional `tracked` field: `{ kind, eventId, relay?, repo? }`, plus a cached copy of
what was last read from the issue (subject, body, labels, status), so the card renders after a
reload and offline. The cached copy is local only: it is never written to a Nostr event. It is part
of board export and of the AI context. `Board` gets `repos: { coord, relay? }[]`. Both go through `getContextData()`,
`reconstructBoard()`, and the event builders/parsers in `nostrEvents.ts`
(`isTracker` is replaced by the parsed `tracked` data; kinds other than 1621 are still skipped).

### UI

```
┌ Inbox (7) ──────┐ ┌ Backlog ───────┐ ┌ In progress ───┐
│ [repo ▾ all]    │ │ ● kanban-editor│ │ ● edufeed-app  │
│ ○ Heartbeat …   │ │ Demo board …   │ │ Login fails …  │
│   kanban-editor │ │ open           │ │ resolved ✓     │
│ ○ Termi crash … │ └────────────────┘ └────────────────┘
│   edufeed-app   │
└─────────────────┘
```

- **Inbox lane**: left of the first column, only when the board has linked repos, and only for people
  who may publish cards on this board (owner, maintainers). Lists unplaced issues whose status is open (drafts, resolved and closed are left out), newest
  first, with a repo filter when more than one repo is linked. Not sortable, not a drop target.
  Dragging an entry into a column places it; a "place in column" menu on each entry does the same for keyboard users.
- **Tracker card**: repo name, subject, status badge, labels. Subject, body and labels are
  read-only in the card dialog; the dialog links to the issue on gitworkshop.dev. Column, order,
  colour and the card's own board comments work as for any card.
- **Linking repos**: a section in the board settings, owner-only. Accepts an `naddr`, a
  `nostr://` URL or a gitworkshop.dev repo link; lists linked repos by name with a remove button.
- The AI assistant sees tracker cards in the board context and may move them, but must not edit
  their text.

### Delivery in two steps

1. **Read**: parse and render tracker cards for kind 1621 (model, issue + status loading, card and
   dialog display). Testable with a tracker card published by hand.
2. **Link and place**: `repo` tag on the board, settings UI, Inbox, placing by drag, live updates.

## Left to the builder

- Where the issue/status loading lives (a small store beside the board store is the obvious shape)
  and how results are cached.
- Exact gitworkshop.dev URL form for an issue; verify against the live site.
- Whether the maintainer set needs more than one level (`maintainers` of maintainers). Start with
  one level; ngit v3 rosters may need more, check with `ngit repo --json` on a multi-maintainer repo.
- Drag from Inbox into `svelte-dnd-action` columns; fall back to a "place in column…" menu on the
  Inbox entry if a cross-zone drag does not fit the existing setup. Keyboard users need that menu
  in either case.
- Limits for large repos (page size, how many closed issues to fetch for placed cards).

## Open risks

- Interop is unverified: it is not known how Kanbanstr or NoorNote show a kind-1621 tracker card.
  A live check as in `nip100-interop-live-check` belongs to step 1.
- The `repo` board tag is not part of any spec; worth raising with the NIP-100 draft.

## Addendum 2026-12-01: board kind on creation

**Why:** an issue board needs other columns than a learning board and is useless without linked repos; asking once at creation saves the detour through the board settings.

**Approaches:** (a) fixed git relay in `config.json` as the place to look for the user's repos; (b) the user's NIP-65 relay list; (c) the NIP-34 user grasp list (kind 10317). Chosen: (c). Checked against a real account: the grasp list names the git relays, the NIP-65 list held none, and the app's own relays held only part of the announcements.

**Design**

- "Neues Board" opens a dialog: name (prefilled "Neues Board") and kind, "Lern-Board" (default) or "Issue-Board".
- Lern-Board: columns from the settings (`defaultColumns`), as before.
- Issue-Board: columns `To Do`, `In Progress`, `Review`, `Done` (the Inbox is the backlog). The dialog shows the user's repos as a checklist in two groups, "Meine Repos" and "Gefolgt", plus the same paste field as the board settings. Chosen repos become the board's `repo` tags at creation.
- Repo lookup for a pubkey (read-only):
  1. kinds 10317 and 10018 by the user, from the app relays plus `wss://relay.ngit.dev`;
  2. git relays = `g` tags of the 10317, else `wss://relay.ngit.dev`; all through `hintRelays`;
  3. own repos = kind 30617 by the user on the git relays, newest per `d`;
  4. followed repos = `a` tags of the 10018 that are valid `30617:` coordinates, without the own ones; names from one batched 30617 query, identifier as fallback.
- A failed lookup shows a message; the paste field still works and the board can be created.
- Board creation without the dialog (automatic board after deleting the last one) is unchanged.

**Not built:** more kinds, editable templates, repos where the user is only a maintainer (not queryable; paste or follow them), the fallback relay as a config entry.
