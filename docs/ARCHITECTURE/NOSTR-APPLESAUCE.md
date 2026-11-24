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

## Publish-Pfad (SyncManager)

- Builder in `utils/nostrEvents.ts` liefern `EventTemplate` (ohne `ndk`); Parser nehmen `NostrEvent`.
- `syncManager.publishOrQueue(eventOrTemplate, type, priority, publishState, targetRelays)` signiert einmal (Echo-Tracking braucht die ID), ruft `publish()` und gibt das signierte `NostrEvent` zurueck (oder `undefined` wenn gequeued/lokal).
- Die localStorage-Queue (`nostr-event-queue`) kann signierte oder unsignierte Alt-Events (NDK `rawEvent()`) enthalten; beide werden publiziert.
- Relay-Zaehler (`lastConnectedCount`/`lastTotalCount`) kommen aus `pool.status$`. Die handgeschriebene NIP-42-Logik und `reconnectAuthRelays` entfallen.

## Lesen & Live-Subscriptions (Board-Store)

- Einmal-Abfragen: `await query(f)` (Array). Fuer "neuestes Event" sortieren die Aufrufer lokal nach `created_at` (`fetchLatest` in `kanbanStore.svelte.ts` / `sharing.ts`). Kind-5-Events kommen durch, daher funktioniert die Tombstone-Revalidierung (`revalidateSharedBoardTombstone`).
- Live: `liveEvents(filters, handler, relays = defaultRelays())` in `boardstore/nostr/subscriptions.ts` = `pool.subscription(relays, filters, authOpts())`. Jedes Event geht zuerst durch `eventStore.add`; `null` (falsche Signatur, abgelaufen) wird verworfen. Rueckgabe ist eine rxjs `Subscription`; Aufraeumen per `.unsubscribe()`.
- `subscribeToUpdates()` sammelt alle Board-Subscriptions in einer `Subscription`; `NostrIntegration.dispose()` (auch beim Board-Wechsel) ruft `.unsubscribe()`. Kommentar-Subscriptions (`nostr/comments.ts`) sind ref-counted pro Karte.
- `pool.subscription` liefert kein EOSE. Die Column-Order-Patches brauchen es (Catch-up puffert nur das neueste Patch bis EOSE) und abonnieren daher pro Relay (`pool.relay(url).subscription`), Ende des Catch-ups = erstes EOSE bzw. erster Relay-Fehler.
- `NostrIntegration.ready` ersetzt `getNDK()`; `boardStore.initializeNostr()` hat keinen `ndk`-Parameter mehr. Sharing-Methoden (`BoardSharingOperations.*`) nehmen kein `ndk` mehr und pruefen den Signer ueber `currentSigner()`.
- Relay-Hints (naddr) werden einfach zusaetzlich abgefragt: `query(f, { relays: [...defaultRelays(), ...hints] })`; der Pool verbindet lazy, es gibt kein "nur verbundene Relays" mehr (Snapshots fragen die Default-Relays inkl. privater).

## `pool.status$`

`Record<url, RelayStatus>` mit u.a. `url`, `connected`, `authenticated`, `authenticatedPubkeys`.
