# Tracker PRs, reviewers, live updates and a notification bell

Date: 2026-12-09 · Branch: `pr/issue-assignees` (builds on the issue-assignee commit 19b2bc8)

## Intent

Issue boards (columns To Do / In Progress / Review / Done) should cover code review, not only issue work. People who are assigned or asked to review must find out, in this app (a bell like gitworkshop's) and, because it is Nostr, in other clients that show events tagging them. Cards must follow changes made elsewhere without a reload.

## Goals

1. **PR tracker cards.** Pull requests (kind 1618) and root patches (kind 1617 with `["t","root"]`) from the linked repos can be placed on a board, like issues today.
2. **Reviewers** on PR/patch cards, per the wiki article `edufeed-git-assignees-reviewers` (role `reviewer`; set by maintainers or the PR/patch author). Assignees work on PR cards too.
3. **Live updates** of status, labels, assignees and reviewers on every tracker card of the open board.
4. **Notification bell** in the top bar: activity on git threads that concern the user, grouped per thread, with unread state.

## Non-goals

- Reviewers on issues (decided: reviewers live on PRs/patches only, as the spec says).
- Review verdicts (approve / request changes): no such event exists; reviewers comment.
- Moving cards automatically (a merged PR does not jump to Done).
- Showing diffs, commits or merging from the app; the card links to gitworkshop for that.
- Cross-device read state (gitworkshop syncs it with an encrypted NIP-78 event under a generated key; too much for now).
- Zaps and repo stars in the bell (gitworkshop has them; not about the work).
- PR updates (kind 1619) as separate cards; they belong to their PR.

## Anti-goals

- A bell that shows strangers' spam: anything that claims a role or a status must pass the same trust rules as on the cards.
- A bell that is noisier than gitworkshop's: no "all activity in repos I maintain".
- Breaking existing issue cards or their events.

## Constraints

- applesauce v7 pool (`$lib/nostr/pool`: `query`, `publish`, `hintRelays`, `relayList`), live subscriptions via `liveEvents` in `src/lib/stores/boardstore/nostr/subscriptions.ts`.
- Store rules from AGENTS.md: all changes through `boardStore` methods and `triggerUpdate`; tracker data stays local (never in card events or snapshots, as today: `snapshotData` reduces `tracked` to `kind`, `eventId`, `relay`).
- Kind 1621 is hard-coded today in: `nostrEvents.ts` (card parse `tag('k') === '1621'`, `issueCommentTags` with `K`/`k 1621`), `issueInbox.svelte.ts` (live filter), `kanbanStore.placeIssue` (`kind: ISSUE`), `gitIssues.ts` (loaders). These become "tracker kinds" 1621/1618/1617.
- New signed kinds: none beyond 1985 (already added) and 1111 (already signed for comments).
- Documentation governance (AGENTS.md): CHANGELOG two layers, `docs/GUIDES/Kanban-NIP.md`, AGENTS.md event table.

## Approaches (bell content)

| | What the bell shows | Trade-off |
|---|---|---|
| A | Only assignments and review requests | Small, exactly the roles feature; misses replies and status changes |
| **B (chosen)** | A full git activity feed like gitworkshop: new items, comments, status changes, assignments and review requests that concern me | About three times the work; the useful day-to-day view |
| C | A plus a NIP-22 comment per assignment so other clients surely notify | Rejected: fills every thread with "assigned to" noise |

Chosen: **B**, with gitworkshop's defaults where the user said "use sensible defaults, look at gitworkshop".

## Design

### 1. Tracker kinds and PR cards

- `TRACKER_KINDS = [1621, 1618, 1617]` in `gitIssues.ts`. The `Issue` type becomes a general tracked item with `kind`; PR/patch specifics: `kind`, plus for patches only root patches (`["t","root"]`) are listed.
- Loading: `loadIssues` / `loadIssuesById` query all three kinds (`#a` repo coords, or `ids`). Subject: `subject` tag; for a patch without one, the first line of the `Subject:` header in the patch content (`git format-patch`), else "Patch". Body: PR `content` (markdown); patch: the commit message part of the patch, not the diff.
- Status: same events 1630–1633 and the same trust rule (author or maintainer). For PRs/patches, 1631 is shown as **"merged"** (issues keep "resolved"). `IssueStatus` gains no new value; the label is chosen by kind in the UI.
- Card event (kind 30302): `["k", "<1621|1618|1617>"]`, `["e", <id>, <relay>]`, `d = <board-d>-<id>`, `alt` `Git issue: …` / `Pull request: …` / `Patch: …`. The parser accepts the three kinds. Placement guard and tombstone logic unchanged.
- Comments on PR/patch cards: NIP-22 with `K`/`k` set to the tracked kind (today fixed `1621`); reading by `#E`/`#e` on the id is already kind-agnostic.
- Inbox: the existing panel gets two tabs, **Issues** and **PRs** (PRs + root patches together, as gitworkshop's "proposals"). Same drag-to-board and preview dialog; the preview shows the PR description, status and a gitworkshop link (`…/prs/<nevent>`; patches the same path).
- Card face: a small kind marker (git-pull-request icon) for PR/patch cards.

### 2. Reviewers

- `resolveRoles(targetId, kind, events, trusted, targetAuthor)` returns `{ assignees, reviewers }`; it generalises `resolveAssignees`. Validity per the wiki article: `assignee` from maintainers; `reviewer` from maintainers or the target's author; `reviewer` only on 1618/1617.
- `publishRole(targetId, role, repo, pubkeys)` replaces `publishAssignees` (same monotonic `created_at` per target and role).
- `tracked.reviewers` stored locally like `assignees`. Store: `setTrackedRole(cardId, role, pubkeys)` replacing `setIssueAssignees`; permission: fresh `loadRepo`, then maintainer, or (reviewer only) the PR/patch author.
- Dialog: a "Review:" line under "Zugewiesen:" on PR/patch cards, same popover pattern; candidates as today (maintainers, participants, current holders). Card face: reviewers with an `eye` icon next to the assignees.

### 3. Live updates

- While a board is open, one subscription per relay set of its tracker cards: `{kinds: [1630,1631,1632,1633,1985,1619], "#e": [tracked ids], since: <now at subscribe>}` on the cards' relay hints plus the linked repos' relays. Any event → debounced (1 s) `refreshTrackedCards()` for the affected card ids only.
- Resubscribe when the set of tracked ids changes (card placed or removed, board switch). The existing inbox subscriptions (`#a`) stay; status events without an `a` tag are now caught by the `#e` subscription.
- Comments already have their own live subscription (`comments.ts`), unchanged.

### 4. Notification bell

**What reaches me** (gitworkshop's rule plus roles):

- `{kinds: [1111], "#P": [me], "#K": ["1617","1618","1621"]}`: comments in threads I opened.
- `{kinds: [1621,1618,1617,1619,1630,1631,1632,1633], "#p": [me]}`: new items, updates and status changes that tag me (NIP-34 tags the repo owner and the root author in status events, so owners hear about new items in their repos and authors about status changes).
- `{kinds: [1985], "#p": [me], "#L": ["role"]}`: assignments and review requests.
- **Threads where I hold a role** *(call made in the design, beyond gitworkshop: being assigned or asked to review is pointless if the replies never arrive)*: for every root where I am in the current assignee or reviewer list, `{kinds: [1111, 1619, 1630, 1631, 1632, 1633], "#E"/"#e": [those root ids]}`. The id set is recomputed when role entries change and the subscription restarted. Threads I only commented in do not count (as in gitworkshop).
- Initial load `limit: 50` per filter, then a live subscription with `since` = load time.
- **Relays, independent of the open board** *(call made in the design)*: my NIP-65 read relays (`relayList(me).read`), `GIT_FALLBACK_RELAY`, and the relays of my own and followed repos from `loadUserRepos(me)` (already exists, loaded once per login). The bell does not resubscribe on a board switch.

**Validation** (no strangers' spam):

- Own events are dropped.
- Status events count only if valid for their root (author or maintainer), as on the cards; roles only if valid and **current** (I am in the newest valid list for that target and role). Needs the root event and its repo announcement; both are cached (`loadRepo` cache, event cache).
- New items (1621/1618/1617) that tag me count only if their repo announcement loads and I am its owner or a maintainer *(call made in the design: anyone can publish an issue with a made-up `a` tag that tags me)*. Comments count when their root is mine (my thread) or I hold a role on it; a comment that only tags me counts if its root loads.
- An entry whose root cannot be loaded is not shown.
- A thread already marked read becomes unread again on newer activity (read state is per event, grouped per thread).
- 1619 (PR update) shows as "neue Commits" in the bell and only triggers a card refresh on the board. Draft PRs (status 1633) are listed in the PRs tab with a draft badge.

**Model:** one entry per root thread (issue/PR/patch id), newest activity first, with the latest reason ("neuer Kommentar", "zugewiesen", "Review angefragt", "gemergt", "geschlossen", "neues Issue", …) and the repo name.

**Read state:** per browser, localStorage `kanban-notifications:<pubkey>`: a read-before timestamp plus read ids after it (gitworkshop's `{rb, ri}` model, compacted the same way: the cutoff only moves forward). Actions: open an entry (marks it read), "Alle gelesen". No archive.

**UI:** a bell button in `Topbar.svelte` with an unread count badge (capped "99+"), opening a popover list. Clicking an entry: if a card for that root is on the open board, open its dialog; else open the item on gitworkshop in a new tab. Only shown when logged in.

**Store:** `notificationStore.svelte.ts` (`$state` entries, unread count), started on login, stopped on logout; logic (filters, grouping, read model) in a plain `.ts` module with unit tests.

**Interop note:** gitworkshop's bell does not query kind 1985, so assignments and review requests reach gitworkshop users only through our bell (or clients that show `#p`-tagged 1985). Comments, new items and status changes reach them in gitworkshop as before.

## Order of work

1. Live updates (smallest, independent).
2. Tracker kinds + PR/patch cards + inbox tab.
3. Reviewers.
4. Notification bell.

Each step ships with its tests and doc updates; one PR per step or one PR with four commits — builder's call.

## Left to the builder

- Exact German UI strings beyond those named above.
- Popover layout details, icon choices within lucide.
- Whether patch body extraction uses a small parser or the first paragraph after `Subject:`.
- Debounce values and batching of `#e` ids per filter (ngit batches up to 480).
