# Nostr via applesauce

**Status:** Migration abgeschlossen (2026-11-24, `feat/ndk-to-applesauce`): NDK ist vollständig entfernt, die gesamte Relay-I/O, Events und Signer laufen auf applesauce v7. Frühere NDK-Doku: [`docs/archive/NDK.md`](../archive/NDK.md).

## Module (`src/lib/nostr/`)

| Modul | Zweck |
|-------|-------|
| `store.ts` | `eventStore` (applesauce `EventStore`): prueft Signaturen (`verifyEvent`), dedupliziert, behaelt nur die neueste Version ersetzbarer Events, wendet NIP-09 an. |
| `cache.ts` | Event-Cache in IndexedDB (`nostr-idb`): `persistEventsToCache` kopiert jedes Event, das der `eventStore` annimmt (von Relays oder eigene Publishes), dorthin; nostr-idb behaelt die 10 000 zuletzt genutzten. `readCache(filters)` liest ihn (Events per `markFromCache` markiert). Ohne IndexedDB (SSR, Tests) kein Cache. |
| `signer.svelte.ts` | `currentSigner()` / `setSigner()` (reaktiver `$state`) und `sign(template)`; wirft `Nicht angemeldet` ohne Signer. |
| `pool.ts` | `pool` (`RelayPool`), `defaultRelays()` / `setDefaultRelays()`, `authOpts()`, `query()`, `publish()`, NIP-65: `relayList()`, `outboxRelays()`. |

## Regel: `authOpts()`

Jeder `pool.request` / `pool.subscription` / `pool.publish`-Aufruf bekommt `...authOpts()`, damit NIP-42 AUTH den **aktuell** gesetzten Signer nutzt (nicht den bei Pool-Erzeugung).

AUTH bekommen nur konfigurierte Relays (`defaultRelays()`, URL-normalisiert) und die eigenen NIP-65-Relays des Signers (Kind 10002); jedes andere Relay, auch die Outbox-Relays anderer Nutzer, wird mit Fehler abgelehnt, sein Request laeuft ohne AUTH weiter bzw. scheitert, die anderen Relays nicht. Relay-Hinweise aus fremden Eingaben (`naddr` beim Paste / in der URL) laufen durch `hintRelays(hints)`: nur `wss://` (plus `ws://localhost`/`127.0.0.1` fuer Dev/E2E), dedupliziert, max. 5 zusaetzlich zu den Standard-Relays.

## query / publish

- `query(filters, { relays?, timeoutMs? })`: `pool.request` -> `eventStore` -> zurueck kommt, was der Store haelt. Events, die nicht zu den Filtern passen (`matchFilters`), werden verworfen. Ein langsamer/fehlerhafter Relay ergibt `[]` statt eines Fehlers. `query` und `publish` brechen pro Relay nach 10 s ab (`RELAY_TIMEOUT_MS`, applesauce-Default waere 30 s). Die Default-Relays setzt `+layout.svelte` erst nach dem Merge von `config.json` (`settingsStore.configReady`) und danach bei jeder Aenderung der Relay-Settings. Einzelevent: `(await query(f))[0] ?? null`.
- `query(..., { cache })`: `'only'` liest nur den Event-Cache, kein Relay (sofortige Anzeige); `'also'` nimmt die gecachten Events zur Relay-Antwort dazu (offline sichtbar; mit `requireRelay` wirft ein Relay-Fehler nur, wenn auch der Cache leer war). Ohne `cache` wird der Cache nicht gelesen. **Nur fuer Anzeige-Lesepfade** (Issue-Inbox, Profile): der Cache enthaelt eigene Publishes, er darf nie beantworten, ob etwas auf dem Relay liegt (z.B. Wiederherstellung offener Publishes in `boardstore/nostr.ts`).
- `publish(eventOrTemplate, relays?)`: Templates werden via `sign` signiert; wirft, wenn kein Relay `ok` meldet; `{ event, acceptedBy }`.

## NIP-65 Outbox-Modell

`query`, `publish` und `liveEvents` routen selbst, kein Aufrufer muss Relays kennen:

- **Regel** (`outboxRelays(filterOderEvent, base)`): `base` (Default-Relays bzw. die uebergebenen) plus die **Write**-Relays der Autoren (`authors` im Filter, `pubkey` des Events) plus die **Read**-Relays der getaggten Nutzer. Getaggt heisst: `p`/`P` oder der Pubkey einer `a`/`A`-Adresse. So landet die Karte eines Maintainers (`a 30301:<owner>:<d>`) auf den Read-Relays des Owners, und wer das Board liest, fragt genau dort.
- **Relay-Listen** (`relayList(pubkey)`): Kind 10002 einmal gebuendelt von den Default-Relays (3 s), Cache pro Sitzung (eine spaeter geaenderte Liste zaehlt erst nach Reload). Nur oeffentliche `wss://`-Hosts (kein `ws://`, `localhost`, keine IP-Literale, kein `.local`/`.internal`/`.lan`/`.home`, kein Wildcard-DNS wie `nip.io`/`sslip.io`/`localtest.me`, Punkt am Ende zaehlt nicht), max. 3 pro Richtung. Ein Name, der auf eine private Adresse aufloest, bleibt moeglich; dagegen schuetzt die Private-Network-Access-Pruefung des Browsers. Eine fehlgeschlagene Abfrage (offline, noch kein Relay konfiguriert) ergibt leere Listen, nie einen Fehler, und wird nicht gecacht. Gift Wraps (Kind 1059) werden nur an den Empfaenger geroutet, nicht nach dem Einmal-Schluessel des Absenders.
- **Erfolg beim Publish** zaehlt nur fuer die Relays des Aufrufers: Meldet nur ein Outbox-Relay `ok`, wirft `publish` (der SyncManager queued dann), denn ein fremdes Relay koennte `ok` vortaeuschen. `acceptedBy` enthaelt nur Relays des Aufrufers.
- **Grenzen**: max. 10 Pubkeys pro Aufruf nachgeschlagen, max. 10 Relays zusaetzlich zu `base`.
- **Leere `base`** bleibt leer: lokale Boards (`relaysFor` = `[]`) gehen nirgendwohin. `query(f, { outbox: false })` schaltet das Routing ab (nur fuer die 10002-Abfrage selbst).
- **Eigene Relay-Liste verbreiten**: Nach einem erfolgreichen `publish` geht das eigene Kind 10002 (falls bekannt) einmal pro Sitzung an jedes Relay, das das Event angenommen hat, damit andere die Liste dort finden.
- Kind 10002 wird nur gelesen, die App bearbeitet es nicht. "Nicht gelistete" Boards folgen der Regel wie alle anderen (sie sind ohnehin unverschluesselt auf den Default-Relays).
- Nicht umgesetzt: Kind 10050 (NIP-17-DM-Relays) fuer Gift Wraps, NIP-70 (`["-"]`), Indexer-Relays fuer die 10002-Suche.

## Publish-Pfad (SyncManager)

- Builder in `utils/nostrEvents.ts` liefern `EventTemplate` (ohne `ndk`); Parser nehmen `NostrEvent`.
- `syncManager.publishOrQueue(eventOrTemplate, type, priority, publishState, targetRelays)` signiert einmal (Echo-Tracking braucht die ID), ruft `publish()` und gibt das signierte `NostrEvent` zurueck (oder `undefined` wenn gequeued/lokal).
- Die localStorage-Queue (`nostr-event-queue`) kann signierte oder unsignierte Alt-Events (NDK `rawEvent()`) enthalten; beide werden publiziert.
- Relay-Zaehler (`lastConnectedCount`/`lastTotalCount`) kommen aus `pool.status$`. Die handgeschriebene NIP-42-Logik und `reconnectAuthRelays` entfallen.

## Lesen & Live-Subscriptions (Board-Store)

- Einmal-Abfragen: `await query(f)` (Array). Fuer "neuestes Event" sortieren die Aufrufer lokal nach `created_at` (`fetchLatest` in `kanbanStore.svelte.ts` / `sharing.ts`). Kind-5-Events kommen durch, daher funktioniert die Tombstone-Revalidierung (`revalidateSharedBoardTombstone`).
- Live: `liveEvents(filters, handler, relays = defaultRelays())` in `boardstore/nostr/subscriptions.ts` = `pool.subscription(relays, filters, { ...authOpts(), reconnect: Infinity, resubscribe: { delay: 5000 } })` (wie NDK: nach Verbindungsabbruch/CLOSED immer neu abonnieren). Sobald die NIP-65-Relays bekannt sind, kommt eine zweite Subscription auf den zusaetzlichen Relays dazu (nur wenn die erste noch offen ist); ein `seen`-Set pro Aufruf laesst jedes Event nur einmal zum Handler (applesauce dedupliziert nur innerhalb einer Subscription). Jedes Event muss zu den Filtern passen (`matchFilters`) und geht dann durch `eventStore.add`; `null` (falsche Signatur, abgelaufen) wird verworfen. Rueckgabe ist eine rxjs `Subscription`; Aufraeumen per `.unsubscribe()`.
- `subscribeToUpdates()` sammelt alle Board-Subscriptions in einer `Subscription`; `NostrIntegration.dispose()` (auch beim Board-Wechsel) ruft `.unsubscribe()`. Kommentar-Subscriptions (`nostr/comments.ts`) sind ref-counted pro Karte und fragen Kind 1111 per `#A` plus Legacy Kind 1 per `#a` ab, jeweils fuer alle Karten-Adressen (Owner, Maintainer, Card-`author`).
- `pool.subscription` liefert kein EOSE. Seit NIP-100 v2 braucht das niemand mehr: Kind 8571 (Column-Order-Patch) mit seinem EOSE-Catch-up ist entfernt, Spalten kommen allein aus dem Board-Event des Owners. Wire-Format: `docs/GUIDES/Kanban-NIP.md`.
- `NostrIntegration.ready` ersetzt `getNDK()`; `boardStore.initializeNostr()` hat keinen `ndk`-Parameter mehr. Sharing-Methoden (`BoardSharingOperations.*`) nehmen kein `ndk` mehr und pruefen den Signer ueber `currentSigner()`.
- Relay-Hints (naddr) werden einfach zusaetzlich abgefragt: `query(f, { relays: hintRelays(hints) })`; der Pool verbindet lazy, es gibt kein "nur verbundene Relays" mehr (Snapshots fragen die Default-Relays inkl. privater).

## `pool.status$`

`Record<url, RelayStatus>` mit u.a. `url`, `connected`, `authenticated`, `authenticatedPubkeys`.

## Praesenz, Soft-Locks, Relay-Status

- Praesenz (Kind 20000) und Soft-Locks (Kind 20001) abonnieren ueber `liveEvents` und publizieren ueber `publish()`; `stopTracking()` bzw. `SoftLockManager.destroy()` beenden die Subscription. Profilnamen: neuestes Kind 0 per `query`.
- `RelayStatusInfo` listet `defaultRelays()`; Verbindungsstatus aus `pool.status$`, Fehler nur aus `relay.error$`. Ein Relay ohne Socket ist inaktiv (OK). "Reconnect" sendet je nicht verbundenem Relay `query({kinds:[0], limit:1}, {relays:[url]})`, da der Pool lazy verbindet.
- Relay-Hinweise aus Links (`/cardsboard/[naddr]`) gehen nur per `hintRelays(hints)` in die jeweilige Abfrage, nie in die Standard-Relays (kein NIP-42 AUTH an Hint-Relays).

## AuthStore (Signer)

- Logins setzen applesauce-Signer direkt per `setSigner(...)`: NIP-07 `ExtensionSigner`, nsec `PrivateKeySigner.fromKey(nsec)` (nsec nur in sessionStorage `nostr-nsec-temp`), Bunker `NostrConnectSigner.fromBunkerURI(uri, { pool, permissions })`, QR `new NostrConnectSigner({ relays, pool })` + `getNostrConnectURI({ name, url, permissions })` + `waitForSigner(signal)`. `logout()` setzt `setSigner(null)`.
- NIP-46-Relays (Bunker-URI) sind keine Default-Relays, bekommen also kein AUTH. NIP-46 wird beim Reload weiterhin nicht wiederhergestellt.
- Profile: neuestes Kind 0 per `query` + `JSON.parse`; Profil-Edit per `publish({ kind: 0, ... })`. Login-Methoden liefern `SessionUser` `{ pubkey, npub, profile? }` statt `NDKUser`.
- Nach Login/Restore mit Signer: `getSyncManager().syncQueue()` (Offline-Queue sofort senden).
- `initializeAuth()` hat keinen `ndk`-Parameter mehr; `ndkSignerBridge.ts` ist entfernt. Details: `docs/ARCHITECTURE/STORES/AUTHSTORE.md`.
