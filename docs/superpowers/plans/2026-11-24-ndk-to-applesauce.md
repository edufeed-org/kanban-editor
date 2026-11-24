# NDK → applesauce Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full switch from `@nostr-dev-kit/ndk` + `@nostr-dev-kit/svelte` to applesauce v7 (the stack edufeed-app and worksheet-editor already use), with no user-visible behaviour change. End state: no `@nostr-dev-kit` anywhere. All relay I/O goes through `applesauce-relay`'s `RelayPool`, every event passes through an `applesauce-core` `EventStore`, and every signer comes from `applesauce-signers`.

**Architecture:** Three tiny module singletons in `src/lib/nostr/`, shaped like `../worksheet-editor/src/lib/nostr/`: the pool, the event store, and the current signer. Callers import them and use applesauce directly (`pool.subscription(...)`, `pool.status$`, `signer.signEvent`). There is no app-level client class or NDK look-alike API. Only two Promise helpers exist (`query`, `publish`), because the codebase is async/await throughout and both carry rules every call needs: AUTH, store-dedup, "≥1 relay accepted". Because the singletons are imported, the `ndk: NDK` parameter threaded through ~30 functions is *deleted*, not renamed. NDK runs beside applesauce until Task 6, linked by a temporary signer bridge, so every task ends with the app working.

**Tech Stack:** SvelteKit, Svelte 5 runes, TypeScript, `applesauce-core`/`applesauce-relay`/`applesauce-signers` `^7`, `rxjs` `^7.8`, `nostr-tools` `^2.26` (`nip19`, `verifyEvent`, types), Vitest, Playwright.

**Spec:** None. Scope agreed in chat 2026-11-24 ("plan the migration from NDK to applesauce", "the goal is a full switch to applesauce"). The NDK surface was measured from the code (below).

## Global Constraints

- applesauce `^7`, the same major as the sibling apps. Packages: `applesauce-core`, `applesauce-relay`, `applesauce-signers`, `rxjs`. Not used: `-accounts` (authStore keeps its session handling, including nsec in sessionStorage only), `-actions`, `-loaders`, `-common`, and `EventFactory` (the builders already produce exact Kanban-NIP tags).
- **nostr-tools must move from `~2.14.2` to `^2.26`**: applesauce-core/-relay v7 require `^2.26.0`. Drop the global `pnpm.overrides["nostr-tools"]`. If NDK 2.14.2 breaks on the new nostr-tools during the coexistence phase, scope the pin instead: `"@nostr-dev-kit/ndk>nostr-tools": "~2.14.2"`, removed in Task 6.
- Event kinds, tag schemas, `d`-tags and the relay lists from `settingsStore` stay byte-identical. Events published before and after the migration are interchangeable.
- Edufeed relays need NIP-42 AUTH. Every `request`/`subscription`/`publish` passes `authOpts()` → `{ onAuthRequired: ({ relay }) => relay.authenticate(currentSigner()) }`, which reads the signer *at call time*. The hand-written AUTH code in `syncManager.svelte.ts` (~lines 860–1010) and `reconnectAuthRelays` are deleted, not ported.
- `nip19` comes from `nostr-tools/nip19` (applesauce builds on nostr-tools; it is not an NDK remnant).
- Runes stores stay `.svelte.ts`. Mutations still go through `boardStore.*` (AGENTS.md §IV).
- DoD per AGENTS.md: one CHANGELOG `## Unreleased` line per task, and the `docs/` sections that name NDK APIs for the touched subsystem.
- Gate after every task: `pnpm check`, `pnpm test:unit -- --run`, `pnpm test:e2e`.

## NDK surface (measured 2026-11-24, non-spec files)

`ndk.fetchEvent` 26 · `ndk.fetchEvents` 15 · `ndk.subscribe` 11 · `event.publish` 14 · `event.sign` 4 · `ndk.signer` 22 · `ndk.pool.*` 33 · `NDKRelayStatus` 42 (3 files) · `NDKRelaySet` 4 · `nip19` from NDK 27 (11 files) · `ndk.getUser/fetchUser` 4 · NIP-46 signer 3. 32 files import NDK; most only `import type NDK` to pass it along.

## Review Focus

1. **AUTH-gated edufeed relay on the first publish after login.** The signer is set after the pool exists. Test: Task 1 `publish authenticates with the signer set after pool creation`.
2. **Partial relay failure.** `publish` resolves when ≥1 relay accepts and rejects only when none do, so SyncManager queues correctly. Tests: Task 1 `publish resolves with accepting relays` / `publish rejects when no relay accepts`.
3. **Replaceable versions across relays.** `query` for a 30301 board returns only the newest `created_at`. Test: Task 1 `query keeps newest replaceable version`.
4. **Offline queue written by the old build.** `localStorage['nostr-event-queue']` holds NDK `rawEvent()` JSON and must still sync. Sign it if `sig` is missing. Test: Task 2 `syncQueue publishes legacy NDK-queued event`.
5. **Subscriptions closed on board switch.** NDK's `sub.stop()` becomes `Subscription.unsubscribe()`. Test: Task 3 `board switch unsubscribes previous board's subscriptions`.

---

### Task 1: applesauce singletons beside NDK

**Files:**
- Modify: `package.json` (add the four packages. `nostr-tools` → `^2.26`. Override change per Global Constraints)
- Create: `src/lib/nostr/store.ts`: `export const eventStore = new EventStore()` with `verifyEvent` from nostr-tools wrapped in try/catch (as in worksheet-editor's `store.js`)
- Create: `src/lib/nostr/signer.svelte.ts`
- Create: `src/lib/nostr/pool.ts`
- Create: `src/lib/nostr/ndkSignerBridge.ts` (temporary, deleted in Task 5)
- Test: `src/lib/nostr/pool.spec.ts`
- Modify: `src/routes/+layout.svelte` (`setDefaultRelays(allRelays)` beside the NDK setup)
- Modify: `src/lib/stores/authStore.svelte.ts` (wherever it assigns `this.ndk.signer = X`, also `setSigner(ndkSignerBridge(X, this.ndk))`. On logout, `setSigner(null)`)

**Interfaces (produced; later tasks use exactly these):**
```ts
// signer.svelte.ts
export function currentSigner(): ISigner | null;        // reads a $state
export function setSigner(s: ISigner | null): void;
export function sign(t: EventTemplate): Promise<NostrEvent>; // throws 'Nicht angemeldet' without signer
// pool.ts
export const pool: RelayPool;
export function defaultRelays(): string[];
export function setDefaultRelays(urls: string[]): void;  // also used for addRelay (append)
export function authOpts(): { onAuthRequired: (ctx: { relay: Relay }) => Promise<unknown> };
export function query(filters: Filter | Filter[], opts?: { relays?: string[]; timeoutMs?: number }): Promise<NostrEvent[]>;
export function publish(event: NostrEvent | EventTemplate, relays?: string[]): Promise<{ event: NostrEvent; acceptedBy: string[] }>;
```
`query` = `pool.request(relays, filters, { ...authOpts(), timeout })` → `toArray` → each event through `eventStore.add` → return what the store holds (deduped, newest replaceable). This is worksheet-editor's `keep()` logic, and `catchError(() => of([]))` keeps a slow relay from failing the call. The single-event case is `(await query(f))[0] ?? null` at the call site, with no extra helper. `publish` signs templates via `sign`, calls `pool.publish(relays, event, authOpts())`, puts the event into `eventStore`, and throws if no `ok`. `ndkSignerBridge(s: NDKSigner, ndk: NDK): ISigner` provides `getPublicKey` via `s.user()` and `signEvent` via `new NDKEvent(ndk, t).sign(s)` → `rawEvent()`.

- [ ] **Step 1: Failing tests** in `pool.spec.ts` (`vi.spyOn(pool, 'publish' | 'request')`, real `PrivateKeySigner`):
  - `publish resolves with accepting relays`: `[{from:'wss://a',ok:true},{from:'wss://b',ok:false}]` → `acceptedBy` is `['wss://a']`
  - `publish rejects when no relay accepts`
  - `publish signs a template with the current signer`: `verifyEvent(result.event)` is true and the pubkey matches
  - `publish authenticates with the signer set after pool creation`: invoke the passed `onAuthRequired` with a stub relay → `relay.authenticate` receives the signer set after import
  - `query keeps newest replaceable version`: 30301 with the same `d`, `created_at` 100/200 → one result, 200
  - `query drops events with bad signatures`
  - `sign throws without signer`
- [ ] **Step 2:** `pnpm test:unit -- --run src/lib/nostr` → FAIL
- [ ] **Step 3:** Implement the four files.
- [ ] **Step 4:** PASS. Then run the full `pnpm test:unit -- --run` and `pnpm test:e2e`. This catches NDK breaking on the nostr-tools bump; if it does, apply the scoped override.
- [ ] **Step 5:** Wire the layout and authStore. Manual: nsec login in dev, then in the console `(await import('/src/lib/nostr/signer.svelte.ts')).currentSigner().getPublicKey()` equals `authStore.getPubkey()`
- [ ] **Step 6:** CHANGELOG line. New `docs/ARCHITECTURE/NOSTR-APPLESAUCE.md` (the three modules, `authOpts` rule, "NDK being removed"). `_INDEX.md` entry. Commit `feat(nostr): applesauce pool, store and signer beside NDK`

### Task 2: Event builders + publish path (SyncManager)

**Files:**
- Modify: `src/lib/utils/nostrEvents.ts`: builders return `EventTemplate` and lose the `ndk` param. Parsers/validators take `NostrEvent`. `resolveShortlink*`/`checkSlugCollision` use `query`. `nip19` from nostr-tools
- Modify: `src/lib/stores/syncManager.svelte.ts`: `initializeSyncManager(config?)` (no ndk/signer). `publishOrQueue(event: EventTemplate | NostrEvent, …unchanged params): Promise<NostrEvent | undefined>` calls `publish`. `updateSigner` is deleted. Relay counts come from `pool.status$`. The manual NIP-42 block and `reconnectAuthRelays` are deleted. `syncManager.ndk` is deleted
- Modify callers: `boardstore/nostr/publish.ts`, `boardstore/nostr/handlers/columnOrderPatch.ts`, the publish parts of `boardstore/nostr.ts`, `utils/ambPublisher.ts`, `utils/mergeEngine.ts`, the shortlink parts of `kanbanStore.svelte.ts`, `routes/b/[slug]/+page.svelte`. Delete the 8 `getSyncManager().updateSigner` calls and the `reconnectAuthRelays` calls in `authStore.svelte.ts`
- Test: `utils/nostrEvents.spec.ts`, `stores/syncManager.svelte.spec.ts`, `utils/ambPublisher.spec.ts`, `utils/mergeEngine.spec.ts`. Mock with `vi.mock('$lib/nostr/pool', …)` instead of NDK mocks

**Interfaces:**
- Consumes: Task 1 `publish`, `query`, `sign`, `pool`
- Produces: `boardToNostrEvent(board): EventTemplate`, `cardToNostrEvent(card, columnName, rank, boardRef): EventTemplate`, and `createCommentEvent`, `createDeletionEvent`, `createSoftLockEvent`, `createColumnOrderPatchEvent`, `createShortlinkEvent` with their current params minus `ndk`, all returning `EventTemplate`. `nostrEventToBoard(e: NostrEvent)`, `nostrEventToCard(e: NostrEvent)`.

- [ ] **Step 1: Update specs.** The existing tag assertions stay and only the construction changes. New in `syncManager.svelte.spec.ts`:
  - `publishOrQueue publishes template` → mocked `publish` called once with the template
  - `publishOrQueue queues when publish rejects` → `getQueuedEvents().length === 1`
  - `syncQueue publishes legacy NDK-queued event`: queue seeded with `{event: JSON.stringify({kind:30302,tags,content,created_at,pubkey})}` (no `sig`) → `publish` receives it, and the queue ends empty
  - The existing draft-publishState behaviour spec keeps passing unchanged
- [ ] **Step 2:** FAIL → **Step 3:** implement: `new NDKEvent(ndk)…; ev.publish()` → `publish(template, relays)`. `NDKRelaySet.fromRelayUrls(urls)` → pass `urls`.
- [ ] **Step 4:** unit + e2e PASS. Manual: create a card while logged in, then `nak req -k 30302 -a <pubkey> --limit 1 <edufeed relay>` shows it
- [ ] **Step 5:** CHANGELOG + docs mentioning `publishOrQueue`/`NDKEvent`. Commit `refactor(nostr): publish path on applesauce`

### Task 3: Board-store reads & live subscriptions

**Files:**
- Modify: `boardstore/nostr/subscriptions.ts`, `boardstore/nostr/comments.ts`, the remaining parts of `boardstore/nostr.ts`, `boardstore/sharing.ts` (7 `ev.publish()` → `publish`), `kanbanStore.svelte.ts` (`initializeNostr()` loses its `ndk` param), `utils/cardEditingFlow.ts`, `utils/liascriptExport.ts`, `paste/types.ts`, `paste/handlers/NostrEventHandler.ts`
- Test: `nostr.subscribeToComments.spec.ts`, `sharing.editors/leaveBoard/leaveRequests.spec.ts`, `operations.card-integration.spec.ts` (currently uses real `NDK` + `NDKPrivateKeySigner` → use the real `PrivateKeySigner` + mocked `pool`), `kanbanStore.reload-from-nostr.spec.ts`, `kanbanStore.upsertBoardFromNostr.*.spec.ts`

**Interfaces:**
- Consumes: Task 1 and Task 2 exports
- Produces: subscription helpers return rxjs `Subscription`s, and callers that called `sub.stop()` call `.unsubscribe()`. Pattern: `pool.subscription(relays ?? defaultRelays(), filters, authOpts()).pipe(onlyEvents()).subscribe(handler)`. Use `onlyEvents` from `applesauce-relay` only if `subscription()` emits EOSE markers; otherwise filter `e !== 'EOSE'`.

- [ ] **Step 1:** Port the specs, keeping their assertions. Add `board switch unsubscribes previous board's subscriptions` (spy on the returned `Subscription.unsubscribe`)
- [ ] **Step 2:** FAIL → **Step 3:** implement: `ndk.fetchEvents(f)` (a `Set`) → `query(f)` (an array), so drop the `Array.from(...)` wrappers. The `NDKRelaySet(connectedRelays)` fetch at `nostr.ts:1019` → `query(f, { relays: connected })`, with `connected` read once from `pool.status$`
- [ ] **Step 4:** unit + e2e PASS. Manual: a board shared from a second account receives live card updates
- [ ] **Step 5:** CHANGELOG + docs (`ndk.subscribe` in STORES/sharing docs). Commit `refactor(nostr): board-store reads & subscriptions on applesauce`

### Task 4: Presence, soft locks, relay status, UI components

**Files:**
- Modify: `stores/presenceStore.svelte.ts`, `utils/softLockManager.svelte.ts`, `routes/cardsboard/RelayStatusInfo.svelte` (`const status = pool.status$`, then `{$status}` in the template: an rxjs Observable satisfies the Svelte store contract), `components/board/FollowBoardDialog.svelte`, `ShareDialog.svelte` (nip19 only), `ShareToCommunitiesDialog.svelte`, `routes/cardsboard/PublicBoardsDialog.svelte`, `routes/cardsboard/[naddr]/+page.svelte` (relay hint: `setDefaultRelays([...defaultRelays(), url])`), `routes/test/debug-communities/+page.svelte`
- Test: create `stores/presenceStore.svelte.spec.ts`

- [ ] **Step 1:** Test `presence publishes heartbeat, shows peers, unsubscribes on stop` (mocked pool: the heartbeat reaches `publish`, an emitted peer event appears in the store, and `stop()` unsubscribes)
- [ ] **Step 2:** FAIL → **Step 3:** implement. `NDKRelayStatus` comparisons → the fields of the `pool.status$` record (read the type in `node_modules/applesauce-relay`)
- [ ] **Step 4:** unit + e2e PASS (`board-sharing.spec.ts` covers the dialogs). Manual: two browser profiles see each other's avatars. The public-boards dialog lists boards. RelayStatusInfo shows connected/auth state
- [ ] **Step 5:** CHANGELOG. Commit `refactor(nostr): presence, relay status and UI on applesauce`

### Task 5: AuthStore on applesauce signers

**Files:**
- Modify: `stores/authStore.svelte.ts`. Delete: `src/lib/nostr/ndkSignerBridge.ts`
- Test: `stores/authstore.svelte.spec.ts`, `stores/authstore.profile-cache.spec.ts`, e2e `auth-flows.spec.ts`

**Interfaces:**
- Consumes: `setSigner`, `query`, `publish`, `pool`
- Produces: `initializeAuth()` (no ndk). The public API (`loginWithNIP07`, `loginWithNsec`, bunker, nostrconnect QR, `getUserName/getPubkey/getNpub`, `restoreSession`, `logout`) keeps its signatures. `NDKUser` returns become the existing session-user shape `{ pubkey, npub, profile? }`

- [ ] **Step 1:** Port the specs. New:
  - `restoreSession nsec from sessionStorage sets signer` (`currentSigner()` pubkey equals the stored pubkey)
  - `bunker login uses NostrConnectSigner.fromBunkerURI with pool` (mock the static)
  - `nostrconnect URI carries client pubkey, relays and metadata`
  - `profile is newest kind 0 and cached` (existing cache assertions)
- [ ] **Step 2:** FAIL → **Step 3:** implement: `NDKNip07Signer` → `ExtensionSigner`. `NDKPrivateKeySigner(nsec)` → `PrivateKeySigner.fromKey(nsec)`. `NDKNip46Signer.bunker` → `NostrConnectSigner.fromBunkerURI(uri, { pool })`. QR flow → `new NostrConnectSigner({ relays, pool })` + `getNostrConnectURI({...})` + `waitForSigner(signal)`. Profiles → `query({kinds:[0],authors:[pk]})` + `JSON.parse`. `currentUser.publish()` → `publish({kind:0, content, tags:[], created_at})`. NIP-46 is still not restored on reload (unchanged)
- [ ] **Step 4:** unit + `auth-flows` e2e PASS. Manual: NIP-07, nsec and bunker each log in and publish a card. The QR flow with Amber is tested on the dev deploy (per commit fa7b4bf)
- [ ] **Step 5:** CHANGELOG + `NOSTR-USER.md` / `docs/GUIDES/AUTHSTORE-INTEGRATION-GUIDE.md` signer sections. Commit `refactor(auth): applesauce signers`

### Task 6: Remove NDK

**Files:**
- Modify: `routes/+layout.svelte` (delete `getOrCreateNdk`, `createReactivePool`, `setContext('ndk')`)
- Modify: `package.json` (remove `@nostr-dev-kit/ndk`, `@nostr-dev-kit/svelte`, and any NDK-scoped override)
- Delete: `src/lib/utils/mockNdk.ts`
- Docs: move `NDK.md` → `docs/archive/` with a migration notice → `docs/ARCHITECTURE/NOSTR-APPLESAUCE.md`. AGENTS.md: dependency table + the §V–§VII NDK samples replaced by a pointer to that doc. ROADMAP entry. Consolidate the Unreleased lines into `docs/CHANGELOG/2026-Q4.md`

- [ ] **Step 1:** `grep -rE "@nostr-dev-kit|NDK|getContext\(['\"]ndk" src e2e` → nothing, apart from historical comments, which should be deleted
- [ ] **Step 2:** `pnpm install && pnpm check && pnpm build && pnpm test:unit -- --run && pnpm test:e2e` → all PASS. Note the bundle size before/after in the CHANGELOG
- [ ] **Step 3:** Commit `chore: remove NDK`

---

**Not done (named):** applesauce-accounts/AccountManager (it duplicates authStore's session handling, and its `toJSON` includes the nsec, so it would need the same sessionStorage-only care; worth it once multi-account is wanted), EventFactory, loaders/outbox, IndexedDB event cache, NIP-46 restore on reload (`getNbunksec()` makes it cheap later). Afterwards, rebase the Blossom uploads plan: its kind-24242 auth signing becomes `sign(template)`.
