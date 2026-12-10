# Tracker PRs, reviewers, live updates and notification bell: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tracker cards follow remote changes live. Pull requests and root patches can be placed as cards and carry reviewers. A top-bar bell lists the git activity that concerns the user.

**Architecture:** Nostr logic lives in plain `.ts` modules with unit tests: `src/lib/nostr/gitIssues.ts` (existing) and a new `src/lib/nostr/notifications.ts`. Reactive state lives in `.svelte.ts` stores: `kanbanStore`, `issueInbox` and a new `notificationStore`. Svelte components only read the stores and call their methods. Tracker data stays local, as it is today.

**Tech Stack:** Svelte 5 runes, TypeScript strict, applesauce v7 through `$lib/nostr/pool` (`query`, `publish`, `hintRelays`, `relayList`), `liveEvents` from `src/lib/stores/boardstore/nostr/subscriptions.ts`, Vitest, shadcn-svelte (`popover`, `tabs`, `badge`, `checkbox`), lucide icons via `@lucide/svelte/icons/<name>`.

**Spec:** `docs/superpowers/specs/2026-12-09-tracker-prs-notifications-design.md`

## Global Constraints

- Work in the worktree `~/coding/edufeed/kanban-editor.worktrees/issue-assignees` on branch `pr/issue-assignees`.
  - Symlink `node_modules` from the main checkout for test runs, and remove the link before every commit.
  - Run `npx svelte-kit sync` once, before the first svelte-check.
- Store rule (AGENTS.md): every board change goes through a `boardStore` method. Tracker changes are local only and use `triggerUpdate({ publish: false })` with `updatedAt: card.updatedAt` left unchanged.
- `snapshotData` keeps reducing `tracked` to `{ kind, eventId, relay }`. No new field reaches a card event or a snapshot.
- Tracker kinds are exactly `1621` (issue), `1618` (PR) and `1617` (patch). A patch counts only when it has `["t","root"]`.
- Role events follow wiki `edufeed-git-assignees-reviewers`:
  - kind 1985 with `["L","role"]`, exactly one `["l","assignee"|"reviewer","role"]`, exactly one `e`, and one `p` per person;
  - the newest valid event wins; on equal `created_at` the lowest id wins;
  - `reviewer` is valid only on 1618 and root 1617, and may be set by maintainers or the target's author;
  - `assignee` may be set by maintainers only.
- Status 1631 reads "merged" on PR and patch cards and "resolved" on issues. `IssueStatus` gets no new value.
- UI strings are German. Use the strings fixed in the spec: "Review:", "Zugewiesen:", "neue Commits", "Alle gelesen", "99+", "Issues", "PRs".
- Never sign as laoc. ngit pushes use the Antiope identity, after checking `ngit account`.
- DoD per task: CHANGELOG.md `## Unreleased` line, `docs/CHANGELOG/2026-Q4.md` detail, `docs/GUIDES/Kanban-NIP.md` when the wire format changes, and the AGENTS.md event-mapping row when a kind changes.
- Verification per task:
  - `npx vitest run <spec files>` is green;
  - before each commit, `npx vitest run` passes in full (940 tests today, more after each task);
  - `npx svelte-check` reports 0 errors.

## Review Focus

1. **A follow-up patch (kind 1617 without `t root`) shows up as a card or as an inbox item.** Expected: it is never listed, and placing it is impossible. Test in Task 2: `loadIssues ignores non-root patches`.
2. **A stranger publishes a role event naming me, or a status for my issue.** Expected: no card change and no bell entry. Tests:
   - Task 3: `resolveRoles ignores a reviewer list by a non-author non-maintainer`;
   - Task 5: `classify drops a role event whose signer is not trusted`.
3. **A live event arrives after a board switch.** Expected: the old board's cards are not refreshed, and the new board is not refreshed for ids it doesn't hold. Test in Task 1: `trackerLive ignores events after rewatch`.
4. **localStorage throws (private window) or holds junk.** Expected: the bell still works and treats everything as unread. Test in Task 5: `readState survives a throwing or corrupt storage`.
5. **An old card event with `["k","1621"]` is read after the change.** Expected: it parses exactly as before. The existing nostrEvents tests stay green. Task 2 adds `parses k=1618 and k=1617 tracker cards` beside them.

---

### Task 1: Live updates of tracker cards

**Files:**
- Create: `src/lib/stores/trackerLive.ts`
- Create: `src/lib/stores/trackerLive.spec.ts`
- Modify: `src/lib/nostr/gitIssues.ts` (export `trackedFilter`)
- Modify: `src/lib/stores/kanbanStore.svelte.ts:1801` (`refreshTrackedCards` takes an id list)
- Modify: `src/lib/stores/boardstore/nostr/handlers/card.ts:151` (pass `[cardProps.id]`)
- Modify: `src/routes/cardsboard/+layout.svelte` (around line 166, next to the inbox effect)

**Interfaces:**
- Produces:
  - `trackedFilter(ids: string[], since: number): Filter`, which returns `{ kinds: [1630,1631,1632,1633,1985,1619], '#e': ids, since }`.
  - `boardStore.refreshTrackedCards(cardIds?: string[]): Promise<void>`. No argument refreshes all tracker cards.
  - `trackerLive.watch(boardId: string, tracked: { cardId: string; eventId: string; relay?: string }[], repoRelays: string[]): void` and `trackerLive.stop(): void`.
  - The `TrackerLive` class is exported for tests, plus the singleton `trackerLive`.
- Consumes: `liveEvents` and `hintRelays`.

- [ ] **Step 1: Write the failing tests** in `trackerLive.spec.ts`.
  - Mock `liveEvents` so that it records the filters and relays and exposes the handler, and mock `boardStore.refreshTrackedCards`.
  - Use fake timers.
  - `trackedFilter` returns the kinds listed above, `'#e'` and `since`.
  - `subscribes once per watch with #e of all tracked ids on card relays plus repo relays`.
  - `refreshes only the cards whose ids an event names, debounced 1 s`:
    - two events within 1 s that name cards A and B;
    - expect one call, `refreshTrackedCards(['A','B'])`.
  - `same id set does not resubscribe`:
    - call `watch` twice with the same ids;
    - expect `liveEvents` to be called once.
  - `trackerLive ignores events after rewatch`:
    - capture the old handler, `watch` another board, fire the old handler, advance 1 s;
    - expect no refresh with the old ids.
  - `no tracked cards → no subscription`.

- [ ] **Step 2: Run** `npx vitest run src/lib/stores/trackerLive.spec.ts`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement `trackerLive.ts`.**
  - Key the watch by `boardId` plus the sorted event ids, and skip the call when the key is unchanged.
  - A `run` counter guards against late handlers (same pattern as `IssueInbox`).
  - Batch the ids into one filter per 480 ids.
  - `since` is set when the subscription opens.
  - Map an event to cards through its `e` tag values, using the watched `eventId → cardId` map.
  - Accumulate the card ids in a `Set` and flush them after 1000 ms.

- [ ] **Step 4: Change `refreshTrackedCards`** to take `cardIds?: string[]`. Its filter becomes `!cardIds || cardIds.includes(c.id)`. Update the caller in `handlers/card.ts:151` to pass `[cardProps.id]`. Keep the existing tracker tests green.

- [ ] **Step 5: Wire up `+layout.svelte`.**
  - Add a `$derived` JSON string of `boardStore.data` tracker refs: `{ cardId, eventId, relay }`, taken from `columns[].cards[].tracked`.
  - Add an `$effect` that calls `trackerLive.watch(currentBoardId, JSON.parse(str), issueInbox.repos.flatMap(r => r.relays))`, with cleanup `trackerLive.stop()`.

- [ ] **Step 6: Run** `npx vitest run src/lib/stores/trackerLive.spec.ts src/lib/stores/kanbanStore.tracker.spec.ts`. Expected: PASS.

- [ ] **Step 7: Update the docs.**
  - CHANGELOG Unreleased: "Tracker-Karten aktualisieren sich live (Status, Zuweisungen)".
  - The 2026-Q4 detail.
  - Kanban-NIP tracker paragraph: one sentence on the `#e` subscription.

- [ ] **Step 8: Commit** with `feat(tracker): live updates of status and roles on tracker cards`.

---

### Task 2: Tracker kinds, PR and patch data layer

**Files:**
- Modify: `src/lib/nostr/gitIssues.ts`, `src/lib/nostr/gitIssues.spec.ts`
- Modify: `src/lib/utils/nostrEvents.ts:306,492,576-585` and its spec
- Modify: `src/lib/stores/boardstore/nostr.ts:842` (pass the kind to the comment builder)
- Modify: `src/lib/stores/kanbanStore.svelte.ts:1768` (`kind: issue.kind`)
- Modify: `src/lib/stores/issueInbox.svelte.ts:85` (live filter `kinds: TRACKER_KINDS`)

**Interfaces:**
- Produces:
  - Constants: `PR = 1618`, `PATCH = 1617`, `TRACKER_KINDS = [ISSUE, PR, PATCH]`.
  - `Issue` gains `kind: number`. The type name stays `Issue`, so callers don't churn.
  - `isTrackable(e: NostrEvent): boolean`: true for 1621 and 1618, and for 1617 only with `["t","root"]`.
  - `subjectOf(e: NostrEvent): string`:
    1. the `subject` tag;
    2. else, for 1617, the first `Subject:` header line with the `[PATCH …]` prefix removed;
    3. else `'Patch'` for 1617;
    4. else `''`.
  - `bodyOf(e: NostrEvent): string`: the content for 1621 and 1618. For 1617, the text after the header block up to the first line starting with `---` or `diff --git`, trimmed.
  - `issueUrl(issue)` uses `/prs/` instead of `/issues/` when `issue.kind` is 1618 or 1617.
    - Shortcut note: the URL shape is unverified, same as for issues today.
  - `statusLabel(status: IssueStatus, kind: number): string`: returns `'merged'` for `resolved` on 1618 or 1617, otherwise the existing label. Place it wherever the status label is built today (grep `resolved` in `src/routes/cardsboard`). If no shared place exists, create one in `gitIssues.ts`.
  - `createIssueCommentEvent(text, issue: { eventId; relay?; author?; kind?: number })`: `K` and `k` take `String(issue.kind ?? 1621)`.
  - The card parse accepts `k` in `TRACKER_KINDS`. The card `alt` reads `Git issue:`, `Pull request:` or `Patch:` by kind.

- [ ] **Step 1: Write the failing tests.**
  - In `gitIssues.spec.ts`:
    - `loadIssues queries kinds 1621,1618,1617`: assert on the mocked `query` filter.
    - `loadIssues ignores non-root patches`.
    - `subjectOf reads Subject: of a format-patch` with input `"From abc\nSubject: [PATCH 1/3] Fix the thing\n\nBody text\n---\n file | 1 +"`. Expected `'Fix the thing'`; `bodyOf` gives `'Body text'`.
    - `issueUrl of a PR uses /prs/`.
    - `loadIssuesById reads PRs`.
  - In the nostrEvents spec:
    - `parses k=1618 and k=1617 tracker cards`.
    - `ignores k=30023 cards as trackers`.
    - `createIssueCommentEvent sets K/k to the tracked kind`.
    - `alt says Pull request for a 1618 card`.

- [ ] **Step 2: Run** `npx vitest run src/lib/nostr/gitIssues.spec.ts src/lib/utils/nostrEvents.spec.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement the interfaces above.**
  - `toIssue` uses `subjectOf`, `bodyOf` and `kind: e.kind`.
  - `loadIssues` and `loadIssuesById` query `TRACKER_KINDS` and drop events where `!isTrackable(e)`.
  - Update the header comment on signed kinds (unchanged: ISSUE and LABEL).

- [ ] **Step 4: Run** the specs from Step 2 and then the full `npx vitest run`. Expected: PASS. Existing expectations that build an `Issue` gain `kind: 1621`.

- [ ] **Step 5: Update the docs.**
  - Kanban-NIP: the tracker card `k` ∈ {1621, 1618, 1617} and comment `K`/`k`.
  - AGENTS.md tracker row: "Kind 1621/1618/1617".
  - CHANGELOG.

- [ ] **Step 6: Commit** with `feat(tracker): pull requests and root patches as tracker kinds`.

---

### Task 3: PR and patch UI (inbox tabs, card marker, merged label)

**Files:**
- Modify: `src/routes/cardsboard/IssueInbox.svelte`
- Modify: `src/lib/stores/issueInbox.svelte.ts` (`unplaced`)
- Modify: `src/lib/stores/issueInbox.svelte.spec.ts`
- Modify: `src/routes/cardsboard/IssuePreviewDialog.svelte`, `Card.svelte`, `CardDetailsDialog.svelte`

**Interfaces:**
- Consumes: `Issue.kind`, `statusLabel`, and `issueUrl` from Task 2.
- Produces: `unplaced(issues, placedIds, tab: 'issues' | 'prs'): Issue[]`.
  - The issues tab keeps the issues with status `open`.
  - The prs tab keeps kinds 1618 and 1617 with status `open` or `draft`.
  - Both tabs sort newest first.

- [ ] **Step 1: Write the failing tests** in `issueInbox.svelte.spec.ts`:
  - `unplaced issues tab excludes PRs`;
  - `unplaced prs tab includes drafts but not merged`.

- [ ] **Step 2: Run** `npx vitest run src/lib/stores/issueInbox.svelte.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `unplaced` with the tab parameter, and update the UI.**
  - `IssueInbox.svelte` gets a `Tabs` (shadcn `tabs`) with "Issues" and "PRs". The tab state is local `$state('issues')`.
  - Draft items show a `Badge variant="outline"` reading "Entwurf".
  - `Card.svelte` and `CardDetailsDialog.svelte` show a `git-pull-request` icon when `tracked.kind !== 1621`, and show statuses through `statusLabel`.
  - The preview dialog shows the PR description and uses `issueUrl` (gitworkshop link).

- [ ] **Step 4: Run** the spec and `npx svelte-check`. Expected: PASS, 0 errors.

- [ ] **Step 5: Check by hand** with `npm run dev`. On a board with a linked repo that has a PR, the PRs tab lists it, dragging it creates a card with the PR icon, and a merged PR shows "merged".

- [ ] **Step 6: Update the docs** (CHANGELOG and Q4), then commit with `feat(tracker): PR tab in the inbox and PR cards`.

---

### Task 4: Reviewers

**Files:**
- Modify: `src/lib/nostr/gitIssues.ts`, `gitIssues.spec.ts`
- Modify: `src/lib/classes/BoardModel.ts:14` (`TrackedRef.reviewers?: string[]`)
- Modify: `src/lib/stores/kanbanStore.svelte.ts`: `placeIssue`, `refreshTrackedCards`, and `setIssueAssignees` → `setTrackedRole`
- Modify: `src/lib/stores/kanbanStore.tracker.spec.ts`
- Modify: `src/routes/cardsboard/Card.svelte`, `CardDetailsDialog.svelte`

**Interfaces:**
- Produces:
  - `type Role = 'assignee' | 'reviewer'`.
  - `resolveRoles(target: { id: string; pubkey: string; kind: number }, events: NostrEvent[], trusted: string[]): { assignees: string[]; reviewers: string[] }`.
    - It replaces `resolveAssignees`; delete the old function.
  - `publishRole(targetId: string, role: Role, repo: Repo, pubkeys: string[]): Promise<void>`.
    - It replaces `publishAssignees` and keeps the monotonic `created_at`, keyed by `` `${targetId}:${role}` ``.
  - `Issue.reviewers: string[]`.
  - `boardStore.setTrackedRole(cardId: string, role: Role, pubkeys: string[]): Promise<void>`. It replaces `setIssueAssignees`.
    - Permission: run a fresh `loadRepo`; the caller must be in `repo.trusted`, or, for the reviewer role only, be `tracked.author`.
    - Toast when refused: "Nur Maintainer oder der Autor können Reviewer setzen."
    - The other toasts stay as they are.

- [ ] **Step 1: Write the failing tests.** Port the existing `resolveAssignees` and `publishAssignees` tests to the new API, then add:
  - `resolveRoles reads reviewers on a PR set by its author`.
  - `resolveRoles ignores reviewers on an issue`.
  - `resolveRoles ignores a reviewer list by a non-author non-maintainer`.
  - `resolveRoles: author cannot set assignees`.
  - `publishRole emits l reviewer role`.
  - `publishRole keeps assignee and reviewer timestamps independent`.
  - In the store spec:
    - `author sets reviewers on own PR`;
    - `stranger refused`;
    - `author cannot assign`.

- [ ] **Step 2: Run** `npx vitest run src/lib/nostr/gitIssues.spec.ts src/lib/stores/kanbanStore.tracker.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - Validity per role:
    - `assignee` needs `trusted.includes(pubkey)`;
    - `reviewer` needs `target.kind` in {1618, 1617} and `trusted.includes(pubkey) || pubkey === target.pubkey`.
  - Pick the newest valid list per role with the existing sort.
  - `toIssue` fills both `assignees` and `reviewers`.
  - The store copies `reviewers` wherever `assignees` is copied today (`placeIssue`, `refreshTrackedCards`).

- [ ] **Step 4: Update the UI.**
  - `CardDetailsDialog` gets a "Review:" line and a popover on PR and patch cards, reusing the assignee popover markup through a small snippet parameterised by role.
  - `canReview = me ∈ maintainers || me === tracked.author`.
  - `Card.svelte` shows reviewer avatars with `eye` icons next to the assignees, at most 3 plus "+N".

- [ ] **Step 5: Run** the specs, the full suite and svelte-check. Expected: PASS, 0 errors.

- [ ] **Step 6: Update the docs.**
  - Kanban-NIP: reviewers on PR cards, linking the wiki article.
  - CHANGELOG and Q4.

- [ ] **Step 7: Commit** with `feat(tracker): reviewers on PR and patch cards`.

---

### Task 5: Notification logic (pure module)

**Files:**
- Create: `src/lib/nostr/notifications.ts`
- Create: `src/lib/nostr/notifications.spec.ts`

**Interfaces:**
- Consumes: `resolveRoles`, `resolveStatus`, `isTrackable`, `subjectOf`, `TRACKER_KINDS`, `STATUS_BY_KIND` and `Repo` from `gitIssues.ts`.
- Produces:
  - `bellFilters(me: string, roleRoots: string[], since?: number): Filter[]`. Exactly these filters:
    - `{kinds:[1111],'#P':[me],'#K':['1617','1618','1621']}`
    - `{kinds:[1621,1618,1617,1619,1630,1631,1632,1633],'#p':[me]}`
    - `{kinds:[1985],'#p':[me],'#L':['role']}`
    - when `roleRoots` is not empty, also `{kinds:[1111],'#E':roleRoots}` and `{kinds:[1619,1630,1631,1632,1633],'#e':roleRoots}`
    - Each filter gets `limit: 50` without `since`, or `since` when it is given.
  - `type Reason = 'comment' | 'new' | 'commits' | 'assigned' | 'review' | 'merged' | 'closed' | 'reopened' | 'draft'`.
  - `interface Ctx { me: string; root: NostrEvent; repo: Repo | null; roleEvents: NostrEvent[] }`.
  - `rootIdOf(e: NostrEvent): string | undefined`:
    - 1111 → `E`;
    - 1619, status and 1985 → the first `e`;
    - a tracker kind → its own id.
  - `classify(e: NostrEvent, ctx: Ctx): Reason | null`. It returns null when any of these holds:
    - `e.pubkey === me`;
    - a status whose signer is neither the root author nor in `repo.trusted`;
    - a 1985 event that `resolveRoles(root, roleEvents ∪ {e}, trusted)` does not resolve to the current list, with me in it, for that role;
    - a new item (`e.id === root.id`) whose `repo` is null or where `me ∉ repo.trusted`;
    - a comment whose root is not mine, where I hold no role on it, and that does not tag me with `p`.
    - Otherwise it maps the kind to a reason. 1631 counts as `merged` for every kind; the UI shows "gelöst" for issues.
  - `interface Entry { rootId: string; rootKind: number; repo: string; repoName: string; subject: string; reason: Reason; at: number; events: { id: string; at: number }[] }`.
  - `groupEntries(items: { e: NostrEvent; reason: Reason; root: NostrEvent; repo: Repo | null }[]): Entry[]`: one entry per root, carrying the newest reason and `at`, sorted newest first.
  - `interface ReadState { rb: number; ri: string[] }`.
    - `isUnread(entry, s)` is true when some event in `entry.events` was published after `rb` and isn't in `ri`.
  - `markRead(s, entry): ReadState` and `markAllRead(s, now): ReadState`. The latter returns `{ rb: now, ri: [] }`.
  - `loadReadState(pubkey)` and `saveReadState(pubkey, s)` use localStorage key `kanban-notifications:<pubkey>`.
    - Wrap them in try/catch.
    - Junk in storage reads as `{ rb: 0, ri: [] }`.

- [ ] **Step 1: Write the failing tests:**
  - `bellFilters without role roots has three filters`;
  - `bellFilters adds #E and #e filters for role roots`;
  - `classify drops own events`;
  - `classify drops a role event whose signer is not trusted`;
  - `classify drops a superseded assignment`: a newer valid list without me is in `roleEvents`;
  - `classify: new PR in a repo I maintain is 'new', in a made-up repo null`;
  - `classify: 1619 is 'commits'`;
  - `classify: 1631 by the author on a PR is 'merged'`;
  - `groupEntries keeps one entry per root with the newest reason`;
  - `isUnread true again after newer activity`;
  - `markAllRead clears`;
  - `readState survives a throwing or corrupt storage`: stub `localStorage.getItem` to throw, and in a second test to return `'{'`.

- [ ] **Step 2: Run** `npx vitest run src/lib/nostr/notifications.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** per the interfaces.

- [ ] **Step 4: Run** the spec. Expected: PASS.

- [ ] **Step 5: Commit** with `feat(notifications): filters, validation, grouping and read state`. Docs come in Task 6.

---

### Task 6: Notification store and bell UI

**Files:**
- Create: `src/lib/stores/notificationStore.svelte.ts`
- Create: `src/lib/stores/notificationStore.svelte.spec.ts`
- Create: `src/routes/cardsboard/NotificationBell.svelte`
- Modify: `src/routes/cardsboard/Topbar.svelte`. Place the bell next to the existing editor-request bell (around line 324). That one stays as it is.
- Modify: `src/routes/cardsboard/+layout.svelte` (start the bell on login, stop it on logout)

**Interfaces:**
- Consumes: Task 5's exports; `loadUserRepos`, `loadRepo` and `GIT_FALLBACK_RELAY`; `relayList`, `query` and `hintRelays`; `liveEvents`.
- Produces: `notificationStore` with:
  - `entries: Entry[]` (`$state`) and `unread: number` (`$derived`);
  - `start(me: string): Promise<void>`, `stop(): void`, `open(entry: Entry): void`, `markAllRead(): void`, and `isUnread(entry): boolean`.

- [ ] **Step 1: Write the failing tests.** Mock the pool, `loadRepo`, `loadUserRepos` and `liveEvents`.
  - `start queries bellFilters on NIP-65 read + fallback + own/followed repo relays`.
  - `an assignment from a maintainer becomes an unread entry`.
  - `role roots resubscribe when I get assigned`: a second live subscription includes `#E` of that root.
  - `an entry whose root cannot be loaded is hidden`.
  - `open marks read and persists`.
  - `stop unsubscribes and clears entries`.
  - `start for another pubkey drops the previous state` (run guard).

- [ ] **Step 2: Run** `npx vitest run src/lib/stores/notificationStore.svelte.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement the store.**
  - `since` is set before the first load.
  - The initial load uses `query(bellFilters(me, []))`.
  - Load the roots with `query({ ids })`, plus the repos through `loadRepo` (cached per coord) and the role events on those roots (`{kinds:[1985],'#e':rootIds}`).
  - Run `classify` and then `groupEntries`.
  - Compute `roleRoots`: roots where I'm in a current list.
  - Open the live subscription with `liveEvents(bellFilters(me, roleRoots, since), handle, relays)`, and reopen it when `roleRoots` changes.
  - Read state comes from `loadReadState` and `saveReadState`.

- [ ] **Step 4: Build the UI.** `NotificationBell.svelte` is a `Popover`:
  - The trigger is a ghost `Button` with `BellIcon` and a badge that shows when `unread > 0`, capped at `99+`.
  - The list shows the subject, the repo name, a German reason label (table below) and the relative time. Unread rows are bold.
  - The header has an "Alle gelesen" button.
  - Clicking a row calls `notificationStore.open(entry)`:
    - if a card with `tracked.eventId === entry.rootId` is on the open board, it opens that card's dialog through the existing card-open mechanism (grep how `CardDetailsDialog` is opened from outside a card; if there is none, add `boardStore.focusCard(cardId)` as a `$state` that `Card.svelte` watches);
    - otherwise it opens `issueUrl({ id, repo, kind })` in a new tab.
  - Shown only when logged in.

| Reason | Label |
|---|---|
| comment | neuer Kommentar |
| new | neues Issue / neuer PR |
| commits | neue Commits |
| assigned | zugewiesen |
| review | Review angefragt |
| merged | gemergt (issue: gelöst) |
| closed | geschlossen |
| reopened | wieder geöffnet |
| draft | Entwurf |

- [ ] **Step 5: Run** the spec, the full suite and svelte-check. Expected: PASS, 0 errors.

- [ ] **Step 6: Check by hand.** Log in with the dev signer. Then publish, as a second key via `nak`, a role event naming the dev user on an issue in a repo where the second key is a maintainer. Expected: the badge shows 1, and clicking the entry opens the card or gitworkshop. Delete the test key and its events afterwards (skill `nostr-test-identities`).

- [ ] **Step 7: Update the docs.**
  - CHANGELOG: "Benachrichtigungs-Glocke für Git-Aktivität".
  - The Q4 detail, including the interop note: gitworkshop does not show 1985.
  - The Kanban-NIP paragraph on the bell filters.
  - `docs/_INDEX.md` if it lists stores.

- [ ] **Step 8: Commit** with `feat(notifications): bell for git activity in the top bar`.

---

## After all tasks

- Run a whole-branch review, then push `pr/issue-assignees` with ngit only when laoc asks.
