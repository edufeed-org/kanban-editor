# Nostr via applesauce (neben NDK)

**Status:** NDK wird entfernt (Migration `feat/ndk-to-applesauce`). Neuer Code nutzt nur diese Module; bestehende NDK-Aufrufer wechseln schrittweise.

## Module (`src/lib/nostr/`)

| Modul | Zweck |
|-------|-------|
| `store.ts` | `eventStore` (applesauce `EventStore`): prueft Signaturen (`verifyEvent`), dedupliziert, behaelt nur die neueste Version ersetzbarer Events, wendet NIP-09 an. |
| `signer.svelte.ts` | `currentSigner()` / `setSigner()` (reaktiver `$state`) und `sign(template)`; wirft `Nicht angemeldet` ohne Signer. |
| `pool.ts` | `pool` (`RelayPool`), `defaultRelays()` / `setDefaultRelays()`, `authOpts()`, `query()`, `publish()`. |
| `ndkSignerBridge.ts` | **Temporaer**: spiegelt einen NDK-Signer als `ISigner`; `authStore` ruft `setSigner(ndkSignerBridge(...))` bei jedem Login, `setSigner(null)` beim Logout. Entfaellt mit NDK. |

## Regel: `authOpts()`

Jeder `pool.request` / `pool.subscription` / `pool.publish`-Aufruf bekommt `...authOpts()`, damit NIP-42 AUTH den **aktuell** gesetzten Signer nutzt (nicht den bei Pool-Erzeugung).

## query / publish

- `query(filters, { relays?, timeoutMs? })`: `pool.request` -> `eventStore` -> zurueck kommt, was der Store haelt. Ein langsamer/fehlerhafter Relay ergibt `[]` statt eines Fehlers. Einzelevent: `(await query(f))[0] ?? null`.
- `publish(eventOrTemplate, relays?)`: Templates werden via `sign` signiert; wirft, wenn kein Relay `ok` meldet; `{ event, acceptedBy }`.

## `pool.status$`

`Record<url, RelayStatus>` mit u.a. `url`, `connected`, `authenticated`, `authenticatedPubkeys`.
