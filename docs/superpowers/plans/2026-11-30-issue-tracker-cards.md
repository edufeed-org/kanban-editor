# Issue Tracker Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show ngit issues (kind 1621) as NIP-100 tracker cards on a board, and let a board linked to one or more repos offer their open, unplaced issues in an Inbox lane.

**Architecture:** A tracker card is an ordinary `Card` with one extra field, `tracked`. Its `heading`, `content` and `labels` hold the last copy read from the issue, so all existing rendering and storage work unchanged; the event builder leaves that copy out of the event. One new module reads repos, issues and status from the repo's relays; one small runes store feeds the Inbox.

**Tech Stack:** Svelte 5 runes, TypeScript, applesauce v7 via `$lib/nostr/pool` (`query`, `publish`) and `liveEvents` (`src/lib/stores/boardstore/nostr/subscriptions.ts`), `nostr-tools` `nip19`, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-issue-tracker-cards-design.md`

## Global Constraints

- All board mutations go through `boardStore` methods; never mutate `board` from UI.
- Every new model field goes through `getContextData()` and `BoardStorage.reconstructBoard()`.
- A board event must not carry an `a` tag. Repo links use `["repo", "30617:<pubkey>:<identifier>", "<relay hint>"]`.
- Tracker card `d` = `` `${boardId}-${issueEventId}` ``. Tags: `["k","1621"]`, `["e", issueId, relayHint]`, `title` = issue subject, `alt` = `Git issue: <subject>`. No `description`, no `t` tags.
- "Placed" = a non-tombstoned tracker card on this board whose `tracked.eventId` is the issue id (never matched by `d`).
- Status kinds: 1630 open, 1631 resolved, 1632 closed, 1633 draft. Only the issue's author and the repo's trusted pubkeys (announcement pubkey + its `maintainers` tag, one level) count. No status event = open.
- The Inbox is never written to the board event and is not a column.
- Tracker cards for any kind other than 1621, or without an `e` tag, stay skipped.
- UI text is German, components from `$lib/components/ui`, icons from `@lucide/svelte/icons/<name>`.
- Documentation DoD (`docs/DOCUMENTATION-RULES-v3.md`): `CHANGELOG.md` + `docs/CHANGELOG/2026-Q4.md`, `docs/GUIDES/Kanban-NIP.md`, `docs/TESTS/STATUS.md`.
- Tests run with `pnpm vitest run <file>`; type check with `pnpm check`.

## Review Focus

1. A status event signed by someone who is neither the issue author nor a trusted maintainer must be ignored (Task 2 test).
2. The same issue placed by two maintainers yields one card; an issue with a tombstoned card counts as unplaced (Task 1 and Task 4 tests).
3. Repo relay unreachable: the board still loads, the card shows its snapshot title and "Issue nicht erreichbar" (Task 3 test).
4. A tracker card of another kind (`k` = `1`, or tracked by `a`) is still skipped, and normal cards are untouched (Task 1 test).
5. Moving or recolouring a tracker card republishes it with `k`/`e` and without the issue body; a Kanbanstr edit that drops `k`/`e` does not turn it into a normal card (Task 1 test).

---

### Task 1: Model and wire format

**Files:**
- Modify: `src/lib/classes/BoardModel.ts` (CardProps, Card, BoardProps, Board, both `getContextData`)
- Modify: `src/lib/stores/boardstore/storage.ts` (`reconstructBoard`)
- Modify: `src/lib/utils/nostrEvents.ts`
- Test: `src/lib/utils/nostrEvents.spec.ts`, `src/lib/stores/boardstore/storage.spec.ts`

**Interfaces:**
- Produces (in `BoardModel.ts`):
  ```ts
  export type IssueStatus = 'open' | 'draft' | 'resolved' | 'closed';
  export interface TrackedRef {
    kind: number; eventId: string; relay?: string;
    repo?: string;      // "30617:<pubkey>:<identifier>", filled when the issue was read
    repoName?: string; status?: IssueStatus; unreachable?: boolean;
  }
  export interface RepoLink { coord: string; relay?: string }
  // CardProps.tracked?: TrackedRef   BoardProps.repos?: RepoLink[]
  ```
- Produces (in `nostrEvents.ts`): `trackerCardId(boardId: string, issueId: string): string`; `ParsedCard.tracked?: TrackedRef` (set only for `k` = `1621` with an `e` tag; `isTracker` keeps meaning "any `k` tag"); `nostrEventToBoard` returns `repos`.

- [ ] **Step 1: Write failing tests** in `nostrEvents.spec.ts`:
  - `cardToNostrEvent` for a card with `tracked: {kind: 1621, eventId: 'e1', relay: 'wss://r'}`, `heading: 'Bug'`, `content: 'body'`, `labels: ['x']` → has `['k','1621']`, `['e','e1','wss://r']`, `['title','Bug']`, `['alt','Git issue: Bug']`; has no `description` and no `t` tag.
  - `nostrEventToCard` of that event → `tracked` equals `{kind: 1621, eventId: 'e1', relay: 'wss://r'}`, `isTracker: true`.
  - `nostrEventToCard` with `['k','1']` + `e`, and with `['k','1621']` + `a` only → `tracked` undefined, `isTracker: true`.
  - `boardToNostrEvent` with `repos: [{coord: '30617:pk:repo', relay: 'wss://r'}]` → tag `['repo','30617:pk:repo','wss://r']`, and no `a` tag on the event; `nostrEventToBoard` round-trips `repos`.
  - `foldCardEvents` with an own version (has `ts`, `k`, `e`) and a newer version without `ts`, `k`, `e` → winner carries `k` and `e`.
  - `trackerCardId('b1','e1')` → `'b1-e1'`.
  In `storage.spec.ts`: a board with `repos` and a card with `tracked` survives `getContextData(true)` → `reconstructBoard`.
- [ ] **Step 2: Run** `pnpm vitest run src/lib/utils/nostrEvents.spec.ts src/lib/stores/boardstore/storage.spec.ts` — expect the new tests to fail.
- [ ] **Step 3: Implement.** Add the fields to props, classes, constructors, `update`, `getContextData`, `reconstructBoard`. In `nostrEvents.ts`: builder and parser as tested; add `'k'` and `'e'` to `INHERITED_TAGS` and to `localCardTags` (from `card.tracked`).
- [ ] **Step 4: Run** the two spec files and `pnpm check` — expect pass, 0 errors.
- [ ] **Step 5: Commit** `feat(tracker): model and wire format for issue tracker cards and repo links`.

### Task 2: Reading repos, issues and status

**Files:**
- Create: `src/lib/nostr/gitIssues.ts`
- Test: `src/lib/nostr/gitIssues.spec.ts`

**Interfaces:**
- Consumes: `query` from `$lib/nostr/pool`, `IssueStatus`, `RepoLink` from Task 1.
- Produces:
  ```ts
  export interface Repo { coord: string; name: string; relays: string[]; trusted: string[] }
  export interface Issue { id: string; pubkey: string; subject: string; body: string; labels: string[];
    repo: string; createdAt: number; status: IssueStatus }
  export function parseRepoRef(input: string): RepoLink | null;
  export function resolveStatus(issue: { id: string; pubkey: string }, statusEvents: NostrEvent[], trusted: string[]): IssueStatus;
  export async function loadRepo(link: RepoLink, extraRelays?: string[]): Promise<Repo | null>;
  export async function loadIssues(repo: Repo): Promise<Issue[]>;          // all issues with status
  export async function loadIssue(eventId: string, relays: string[]): Promise<{ issue: Issue; repo: Repo | null } | null>;
  export function issueUrl(issue: Issue): string;                          // gitworkshop.dev link
  ```

- [ ] **Step 1: Write failing tests** (mock `$lib/nostr/pool` `query`):
  - `parseRepoRef`: an `naddr` of kind 30617 → coord + first relay; `nostr://<npub>/relay.ngit.dev/kanban-editor` → coord with hex pubkey, relay `wss://relay.ngit.dev`; `https://gitworkshop.dev/<npub>/kanban-editor` → coord; an `naddr` of kind 30301 and `'foo'` → `null`.
  - `resolveStatus`: no events → `'open'`; newest of author's 1632 and maintainer's later 1630 → `'open'`; a later 1632 by a stranger → ignored; 1631 → `'resolved'`; 1633 → `'draft'`; an event whose `e` tag names another issue → ignored.
  - `loadRepo`: announcement with `['name','Kanban']`, `['relays','wss://a','wss://b']`, `['maintainers','m1']` → `name: 'Kanban'`, `relays: ['wss://a','wss://b']`, `trusted: [announcement pubkey, 'm1']`; no announcement → `null`.
  - `loadIssues`: queries `{kinds:[1621], '#a': [one coord per trusted pubkey]}` on `repo.relays`; returns subject from the `subject` tag, labels from `t` tags, status resolved.
  - `loadIssue`: issue not found → `null`; found → `repo` loaded from the issue's first `30617:` `a` tag.
- [ ] **Step 2: Run** `pnpm vitest run src/lib/nostr/gitIssues.spec.ts` — expect fail.
- [ ] **Step 3: Implement.** `loadRepo` queries `{kinds:[30617], authors:[pk], '#d':[identifier]}` on the hint relay plus `extraRelays` plus the default relays. Status query: `{kinds:[1630,1631,1632,1633], '#e': issueIds}` on the repo's relays. `issueUrl`: verify the form against gitworkshop.dev before fixing it (`https://gitworkshop.dev/<npub>/<identifier>/issues/<nevent>` is the expected shape).
- [ ] **Step 4: Run** the spec and `pnpm check` — expect pass.
- [ ] **Step 5: Commit** `feat(tracker): read ngit repos, issues and their status`.

### Task 3: Load and show tracker cards (delivers step 1 of the spec)

**Files:**
- Modify: `src/lib/stores/kanbanStore.svelte.ts` (`loadCardsFromNostr` skip, new `refreshTrackedCards`, `editCard` guard)
- Modify: `src/lib/stores/boardstore/nostr/handlers/card.ts:55` (skip rule)
- Modify: `src/routes/cardsboard/Card.svelte`, `src/routes/cardsboard/CardDetailsDialog.svelte`, `src/routes/cardsboard/types.ts`
- Test: `src/lib/stores/kanbanStore.tracker.spec.ts` (new), `src/lib/stores/boardstore/nostr/handlers/card.foreign-edit.spec.ts` (one case)

**Interfaces:**
- Consumes: `loadIssue`, `issueUrl` (Task 2); `ParsedCard.tracked` (Task 1).
- Produces: `boardStore.refreshTrackedCards(): Promise<void>` — for every card with `tracked` on the current board, reads the issue and writes `heading`, `content`, `labels`, `tracked.repo`, `tracked.repoName`, `tracked.status`, `tracked.unreachable` locally (storage + UI update, **no publish**). It must not change the card's `updatedAt`: a refreshed copy must never win over a newer remote version of the card.

- [ ] **Step 1: Write failing tests** in `kanbanStore.tracker.spec.ts` (mock `gitIssues`):
  - a loaded card event with `k`=1621 and `e` is added to its column; one with `k`=1 is not.
  - `refreshTrackedCards` with `loadIssue` returning subject `'New'`, status `'closed'`, repo name `'Kanban'` → card heading `'New'`, `tracked.status === 'closed'`, `tracked.repoName === 'Kanban'`, and nothing is published.
  - `loadIssue` returning `null` → heading unchanged, `tracked.unreachable === true`; `loadIssue` rejecting → same, no throw.
  - `refreshTrackedCards` leaves `updatedAt` of the card unchanged.
  - `editCard(id, { heading: 'x', content: 'y', labels: ['z'], color: 'c' })` on a tracked card changes only `color`.
  In `card.foreign-edit.spec.ts`: a live event with `k`=1621 + `e` reaches the board; one with `k`=1 does not.
- [ ] **Step 2: Run** both spec files — expect fail.
- [ ] **Step 3: Implement.** Both skip sites become `isTracker && !tracked`. Call `refreshTrackedCards()` (not awaited) after `loadCardsFromNostr` and after the live handler adds a tracked card. Relays for `loadIssue`: `tracked.relay` plus the default relays.
- [ ] **Step 4: UI.** `Card.svelte`: for a tracked card show the repo name above the title and a status `Badge` (offen / Entwurf / erledigt / geschlossen); "Issue nicht erreichbar" when `unreachable`. `CardDetailsDialog.svelte`: title, description and labels read-only, plus a link button "Issue öffnen" (`issueUrl`, new tab). Follow section X of `AGENTS.md`: the template reads the local state variables, not the props.
- [ ] **Step 5: Run** `pnpm vitest run` (whole suite) and `pnpm check` — expect pass.
- [ ] **Step 6: Commit** `feat(tracker): show issue tracker cards with live issue text and status`.

### Task 4: Repo links and Inbox data

**Files:**
- Modify: `src/lib/stores/kanbanStore.svelte.ts` (`updateCurrentBoardMeta` accepts `repos`; new `placeIssue`), `src/lib/stores/boardstore/operations.ts` (`updateBoardMetadata`)
- Create: `src/lib/stores/issueInbox.svelte.ts`
- Test: `src/lib/stores/issueInbox.svelte.spec.ts`, `src/lib/stores/kanbanStore.tracker.spec.ts`

**Interfaces:**
- Consumes: `loadRepo`, `loadIssues`, `Issue`, `Repo` (Task 2); `trackerCardId` (Task 1); `liveEvents`.
- Produces:
  ```ts
  // kanbanStore
  placeIssue(issue: Issue, columnId: string, repo?: Repo): string   // creates + publishes the tracker card, returns its id
  // issueInbox.svelte.ts
  export function unplaced(issues: Issue[], placedIds: Set<string>): Issue[]   // status 'open', not placed, newest first
  export const issueInbox: { repos: Repo[]; issues: Issue[]; loading: boolean; watch(links: RepoLink[]): void; stop(): void }
  ```
  `issueInbox.issues` holds all issues of the linked repos; the lane applies `unplaced` with the current board's placed ids.

- [ ] **Step 1: Write failing tests.**
  - `unplaced`: drops `draft`, `resolved`, `closed`; drops ids in `placedIds`; sorts by `createdAt` descending.
  - `issueInbox.watch([linkA, linkB])` → `repos` has both, `issues` is the union; a repo whose `loadRepo` returns `null` is left out without failing the other; `watch([])` clears both; calling `watch` again with the same links does not reload.
  - `placeIssue(issue, colId)` → card id `trackerCardId(board.id, issue.id)`, `tracked.eventId === issue.id`, heading = subject, one publish; calling it twice for the same issue keeps one card; placing, deleting the card, then placing the same issue again shows the card again (the deleted-cards record in `boardstore/deletedCards.ts` must not block the reused id); a non-owner non-maintainer is refused (existing permission check for creating cards).
  - `updateCurrentBoardMeta({ repos })` as owner stores and publishes; as maintainer it is refused.
- [ ] **Step 2: Run** the spec files — expect fail.
- [ ] **Step 3: Implement.** `watch` loads repos and issues, then opens one `liveEvents` subscription per repo on its relays for `{kinds:[1621], '#a': coords}` and `{kinds:[1630,1631,1632,1633], '#a': coords}` since now; any event reloads that repo (debounced 1 s) and calls `boardStore.refreshTrackedCards()`. `stop` closes the subscriptions.
- [ ] **Step 4: Run** `pnpm vitest run` and `pnpm check` — expect pass.
- [ ] **Step 5: Commit** `feat(tracker): link repos to a board and collect their open issues`.

### Task 5: Inbox lane, repo settings, e2e, docs (delivers step 2 of the spec)

**Files:**
- Create: `src/routes/cardsboard/IssueInbox.svelte`
- Modify: `src/routes/cardsboard/Board.svelte` (render the lane left of the columns), `src/routes/cardsboard/+layout.svelte` (`$effect` calling `issueInbox.watch(boardStore.data?.repos ?? [])`, `stop` on teardown), `src/routes/cardsboard/Topbar.svelte` (repo section beside tags/licence in the board settings)
- Modify: `docker-relay-config.toml` (allow 30617, 1621, 1630, 1631, 1632, 1633)
- Create: `e2e/issue-tracker.spec.ts`; Modify: `e2e/test-helpers.ts` (helper that publishes a repo announcement and an issue to the local relay)
- Modify: `CHANGELOG.md`, `docs/CHANGELOG/2026-Q4.md`, `docs/GUIDES/Kanban-NIP.md`, `docs/TESTS/STATUS.md`, `AGENTS.md` (Event-Mapping table: one row)

**Interfaces:**
- Consumes: `issueInbox`, `unplaced`, `boardStore.placeIssue`, `boardStore.updateCurrentBoardMeta({ repos })`, `parseRepoRef`, `issueUrl`.

- [ ] **Step 1: Write the failing e2e test** `e2e/issue-tracker.spec.ts`: owner creates a board, links a repo seeded on the local relay with two open issues and one closed issue → the Inbox shows the two open ones; placing one into the first column via its menu shows the card there with badge "offen" and removes it from the Inbox; after a reload the card is still in the column and the Inbox still shows one; a second logged-out session opening the board link sees the card and no Inbox.
- [ ] **Step 2: Implement `IssueInbox.svelte`.** Shown only when the board has `repos` and the user may create cards. Header "Inbox (n)", a repo filter (`Select`) when more than one repo, one entry per unplaced issue (subject, repo name, link to the issue), and per entry a dropdown "In Spalte legen" listing the board's columns → `boardStore.placeIssue`. Keyboard reachable.
- [ ] **Step 2b: Drag from the Inbox.** The entry list is a `dragHandleZone` like the card zones in `Column.svelte` (same default type), with `dropFromOthersDisabled: true`. Its items are `CardItem`-shaped: `id` = `trackerCardId(board.id, issue.id)`, `name` = subject, plus the `issue` itself. On its own `finalize` the lane resets its items from the store. In the drop path of the receiving column (`Column.svelte` `onDrop` → `Board.svelte`, before `syncBoardState`): for every dropped item that carries `issue` and is not yet a card on the board, call `boardStore.placeIssue(issue, columnId)` first, so that the sync finds the card and only sets its position (`syncBoardState` aborts on unknown card ids). Add an e2e drag case with stepped mouse moves if it runs stable three times in a row; if not, leave drag to the live check and say so in the report.
- [ ] **Step 3: Implement the repo section in `Topbar.svelte`.** Owner-only: an input that takes an `naddr`, `nostr://` URL or gitworkshop link (`parseRepoRef`; invalid → inline error "Kein gültiger Repo-Link"), the list of linked repos by name with a remove button.
- [ ] **Step 4: Run** unit suite, `pnpm check`, and e2e:
  `pnpm run test:e2e --config /tmp/claude-1000/-home-laoc-coding-edufeed-kanban-editor/b8e3376d-de9b-4e95-a21d-5c2edabf53da/scratchpad/e2e/pw.nixos.config.ts` (restart the relay container first so the new allowlist applies) — expect all pass.
- [ ] **Step 5: Docs** per Global Constraints; in `Kanban-NIP.md` replace "Tracker cards are skipped by the loader for now" with the rules above and add the `repo` tag to the open questions for the draft.
- [ ] **Step 6: Commit** `feat(tracker): inbox lane and repo settings for issue boards`.

---

## Deliberately left out (named so nobody builds them)

- Status changes from the board, creating issues, issue comment threads, PRs/patches, automatic movement, pasting a single issue link, maintainer sets deeper than one level, paging for very large repos.

## After the last task (controller, not a task)

- Live check on the local relay with a repo announcement and issues published by a recorded test key (`nostr-test-identities` rules), including how Kanbanstr shows a kind-1621 tracker card and what a Kanbanstr edit does to it.
