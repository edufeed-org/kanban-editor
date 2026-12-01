# E2E tests (Playwright)

End-to-end tests run the built app (`pnpm preview:ci`, port 4173) in Chromium against the local Nostr relay
`ws://localhost:7000`. Only localhost is resolvable in the test browser (see `playwright.config.ts`), so test data
never reaches public relays.

## Run

```bash
docker compose up -d          # local relay on :7000 (config: docker-relay-config.toml)
pnpm run test:e2e             # swaps static/config.json for config.ci.json during the run
pnpm run test:e2e e2e/board-sharing.spec.ts -g "Viewer"
```

If a run is interrupted, restore the config with `git checkout static/config.json` and delete
`static/config.json.backup`. After changing `docker-relay-config.toml` restart the relay container
(`docker compose restart nostr-relay`).

## Suites

| File | Covers |
|------|--------|
| `auth-flows.spec.ts` | NIP-07 and nsec login, nsec only in sessionStorage, logout, session expiry, tampered session |
| `board-with-auth.spec.ts` | Board access, cards (create, comment, edit, move, reload), columns (counts, add, quick adds), persistence across sessions (loaded from the relay) |
| `board-sharing.spec.ts` | Owner invites editor, editor/viewer permissions (column controls owner-only, viewer read-only), demo board, concurrent editors, edit/move round trip, column rename, card tombstone, comments across users, invite errors |

`test.fixme` marks a test that exposes a known application bug; the reason names the bug.

## Writing tests

- Every test starts in a fresh browser context (empty storage) and uses its own identity from `newIdentity()`,
  so tests do not share boards on the relay and can run in parallel. Multi-user tests open one context per user.
- Use the helpers in `test-helpers.ts` (`loginAs`, `createBoard`, `addCard`, `openCard`, `column`, `card`,
  `addEditor`, `moveCard`, …). New boards have the columns from `config.ci.json`: Material, Einstieg,
  Erarbeitung, Sicherung.
- Controls inside the board are clicked normally; `toBeEnabled()` / `toBeDisabled()` tell the truth there (the
  dnd zones no longer carry `aria-disabled`).
- Wait on conditions (`expect(...).toBeVisible()`, `expect.poll`), never fixed sleeps. Changes from another
  user or a new session come over the relay and the same board/card is published at most once per second, so
  cross-user assertions use a longer timeout.

## Cleanup of test events

The suite deletes what it creates on the local relay (`ws://localhost:7000`). After each test, the auto fixture in
`test-helpers.ts` closes the extra contexts the test opened, then publishes kind 5 deletions (by event id) for all
events of the identities that test made with `newIdentity()`. The fixed `TEST_NSEC` key is shared by all workers, so
`global-teardown.ts` deletes its events once after the whole run. Cleanup failures only log a warning. The kind 5
events themselves stay on the relay. Events of earlier runs (keys no longer known) are not cleaned up.
