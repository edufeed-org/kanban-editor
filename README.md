# Nostr-basiertes KI-Kanban-Board für kollaborative Unterrichtsentwicklung

Ein Kanban-Board mit KI-Unterstützung, das Boards und Karten dezentral über Nostr-Relays speichert. Gebaut mit Svelte 5 (Runes) und TypeScript.

Produkt-Vision und Use Cases: [KONZEPT.md](./KONZEPT.md). Aktueller Stand: [ROADMAP.md](./docs/COLLABORATION/ROADMAP.md) und [CHANGELOG.md](./CHANGELOG.md).

## Features

- **Nostr-basiert:** Boards (Kind 30301) und Karten (Kind 30302) im Kanban-NIP-Format, kompatibel mit Kanbanstr und NoorNote
- **Offline-First:** Änderungen werden lokal gespeichert und beim Reconnect publiziert
- **Kollaboration:** Boards mit Maintainern teilen, Live-Sync über Relay-Subscriptions
- **KI-Assistent:** 17 Tools (Function Calling) zum Anlegen, Bearbeiten und Verschieben von Karten und Spalten
- **OER-Suche und URL-Import:** Karten aus offenen Bildungsressourcen, Webseiten und Nostr-Links erzeugen
- **Kommentare:** NIP-22-Kommentare (Kind 1111) an Karten
- **Issue-Tracker-Karten:** Karten, die ein ngit-Issue (Kind 1621) live abbilden
- **Export/Import:** JSON und komprimierte Share-Links, außerdem Kurzlinks für Boards
- **Demo-Boards:** Start ohne Login

## Quick Start

```sh
pnpm install
pnpm run dev              # Dev-Server
pnpm run preview          # Production-Build auf http://127.0.0.1:4173
```

Der Preview-Start bricht ab, wenn Port 4173 belegt ist.

### Lokales Relay

```sh
docker compose up -d      # nostr-rs-relay auf ws://localhost:7000
```

`ws://localhost:7000` steht bereits in `static/config.json`. Weitere Relays werden dort unter `nostr.relaysPublic` eingetragen.

### Tests

```sh
pnpm run test:unit        # Vitest, Specs liegen neben dem Code (*.spec.ts)
pnpm run test:e2e         # Playwright, Szenarien in e2e/
pnpm run check            # svelte-check
pnpm run lint
```

Details: [TEST-RUNNER.md](./docs/GUIDES/TEST-RUNNER.md).

## Architektur

```
UI-Komponenten (Svelte 5)
    ↓
BoardStore ($state + $derived)
    ↓                    ↓
BoardModel-Klassen    SyncManager (Offline-Queue)
    ↓                    ↓
Nostr Events → applesauce RelayPool → Relays
```

Stack: Svelte 5, TypeScript, applesauce v7 (core, relay, signers), nostr-tools, shadcn-svelte, Tailwind CSS 4, Vitest, Playwright.

Änderungen am Board laufen immer über `boardStore`-Methoden, nie direkt über das Model. Warum, steht in [AGENTS.md](./AGENTS.md).

## Dokumentation

| Thema | Datei |
|-------|-------|
| Einstieg nach Rolle, alle Dokumente | [docs/_INDEX.md](./docs/_INDEX.md) |
| Technische Spezifikation | [AGENTS.md](./AGENTS.md) |
| Stores | [docs/ARCHITECTURE/STORES/README.md](./docs/ARCHITECTURE/STORES/README.md) |
| Nostr-Anbindung (applesauce) | [docs/ARCHITECTURE/NOSTR-APPLESAUCE.md](./docs/ARCHITECTURE/NOSTR-APPLESAUCE.md) |
| Event-Format | [docs/GUIDES/Kanban-NIP.md](./docs/GUIDES/Kanban-NIP.md) |
| KI-Assistent | [docs/ARCHITECTURE/AGENT/README.md](./docs/ARCHITECTURE/AGENT/README.md) |
| Board-Sharing | [docs/ARCHITECTURE/BOARD-SHARING.md](./docs/ARCHITECTURE/BOARD-SHARING.md) |
| UI-Regeln (shadcn-svelte) | [docs/ARCHITECTURE/UX-RULES.md](./docs/ARCHITECTURE/UX-RULES.md) |

## Contributing

Das Repository liegt auf Nostr (NIP-34), Issues und Pull Requests laufen über [ngit](https://gitworkshop.dev/ngit):

```sh
git clone nostr://npub1r30l8j4vmppvq8w23umcyvd3vct4zmfpfkn4c7h2h057rmlfcrmq9xt9ma/relay.ngit.dev/kanban-editor
```

Richtlinien: [CONTRIBUTING.md](./docs/COLLABORATION/CONTRIBUTING.md). Code-Änderungen ohne passendes Docs-Update werden nicht gemergt, siehe [DOCUMENTATION-RULES-v3.md](./docs/DOCUMENTATION-RULES-v3.md).

## Lizenz

MIT License

## Credits

- [Nostr Protocol](https://github.com/nostr-protocol/nostr)
- [hzrd149/applesauce](https://github.com/hzrd149/applesauce)
- [vivganes/kanbanstr](https://github.com/vivganes/kanbanstr) (Kanban-NIP)
- [Svelte 5](https://svelte.dev/)
