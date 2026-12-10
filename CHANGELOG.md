# Changelog

Diese Datei ist die kompakte Stakeholder-Ansicht.

- Fokus: Nutzen, Wirkung, Risiko, noetige Aktionen
- Umfang: Unreleased + aktuelle Releases
- Vollstaendige Historie: docs/CHANGELOG/archive-legacy-2026-02-20.md

## Unreleased

- Verknüpfte Issues: PR-Karten (und der Inbox-Reiter "PRs") zeigen die Issues, die der PR schließt, mit Issue-Status-Symbol; der Karten-Dialog listet sie unter "Schließt". Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-10---verknüpfte-issues-auf-pr-karten).

- Verknüpfte PRs: Issue-Karten zeigen PRs, die das Issue erwähnen (oder die ein Maintainer bzw. der PR-Autor im Issue verlinkt), mit Status-Symbol wie auf GitHub; der Karten-Dialog listet sie unter "Entwicklung"; auch die Issue-Inbox zeigt sie schon. Fix: Die Inbox zeigte gemergte PRs als offen, weil Relays lange Antworten kappen; Issues, PRs und ihr Status werden jetzt seitenweise geladen. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-10---verknüpfte-prs-auf-issue-karten).

- Git-Tracker: Tracker-Karten aktualisieren sich live (Status, Labels, Zuweisungen). Pull Requests und Root-Patches lassen sich wie Issues als Karten aufs Board legen (Inbox-Reiter "PRs", Entwürfe mit Badge, PR-Symbol auf der Karte, Status "gemergt"). PR-Karten haben Reviewer, gesetzt von Maintainern oder vom PR-Autor. Neue Benachrichtigungs-Glocke in der Kopfzeile für Git-Aktivität (Kommentare, Zuweisungen, Review-Anfragen, Statuswechsel, neue Commits). Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-10---git-tracker-live-prs-reviewer-glocke).

- Issue-Zuweisungen: Issue-Karten zeigen, wem das Issue zugewiesen ist; Repo-Maintainer weisen im Karten-Dialog zu ("Zuweisen"). Gespeichert als NIP-32-Rollen-Event (Kind 1985, `L role`) nach dem Wiki-Artikel `edufeed-git-assignees-reviewers`. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-09---issue-zuweisungen).

- KI-Oberfläche abschaltbar und standardmäßig aus: KI-Panel, Bot-Button in der Topbar, Menüpunkt "KI-Anbindung", LLM-Tab in den Einstellungen, "KI-Vorschläge" beim Edufeed-Publish, "Zum AI-Kontext hinzufügen" (Button, Strg+Klick, Long-Press) und der KI-FAQ-Eintrag erscheinen nur noch mit `"llm": { "enabled": true }` in `static/config.json`; die Startseite `/willkommen` wirbt ohne den Schalter nicht mehr mit KI. Der Code bleibt erhalten. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-09---ki-oberfläche-abschaltbar).

- Nostr-Links und Issue-Labels: `nostr:nevent1…`/`npub1…`/`naddr1…` in Beschreibungen und Kommentaren sind klickbare, gekürzte Links (öffnen njump.me); Kommentare im Karten-Dialog werden als Markdown gezeigt. Issue-Karten zeigen auch Labels, die nachträglich vergeben wurden (Kind 1985, vom Autor oder von Maintainern). Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-09---nostr-links-und-nachträgliche-issue-labels).

- Kommentare: Der Lade-Kreisel neben einem gerade gesendeten Kommentar dreht nicht mehr endlos; nach dem Veröffentlichen zeigt der Dialog den Status "gesendet" (bzw. "fehlgeschlagen").

- Event-Cache im Browser: Nostr-Events werden in IndexedDB gespeichert (applesauce `persistEventsToCache` + `nostr-idb`). Die Issue-Inbox zeigt beim Board-Wechsel und nach dem Neuladen sofort die zuletzt geladenen Issues und bleibt auch ohne Relay-Verbindung gefüllt; Profile kommen ebenfalls aus diesem Cache (die eigene localStorage-Kopie der Profile entfällt). Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-09---event-cache-im-browser).

- Konsole aufgeräumt: die App schreibt keine Ablauf-Logs (`console.log`/`info`/`debug`) mehr, nur noch Warnungen und Fehler. Zum Debuggen `localStorage.setItem('kanban-debug', '1')` oder `?debug` an die URL. Markdown-Beschreibungen, die schon beim Server-Rendern da waren, blieben nach dem Laden leer; behoben. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-09---konsole-aufgeräumt).

- Issue-Boards und Karten: Karten lassen sich am ganzen Körper ziehen (kein Griff mehr; Enter öffnet, Leertaste hebt per Tastatur an). Inbox-Issues öffnen per Klick einen Lesedialog mit Text, Opener und Kommentaren, von dort lassen sie sich in eine Spalte legen. Tracker-Karten zeigen, wer das Issue eröffnet hat, und die Kommentare am Issue; neue Kommentare gehen ans Issue und erscheinen so auch in gitworkshop (nicht bei verschlüsselten Boards). Profilbilder und Namen laden in Karten (auch bei wackliger Verbindung: Zeitüberschreitungen werden wiederholt, geladene Profile im Browser gespeichert und beim nächsten Laden sofort gezeigt), Issue-Karten zeigen alle Beteiligten. Karten lassen sich überall in eine Spalte fallen lassen ("Karte hinzufügen" steht jetzt am Spaltenende). Auf Boards mit Repo fragt "Karte hinzufügen": normale Karte oder neues Issue (mit Repo-Auswahl). Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-08---issue-boards-ziehen-ansehen-kommentieren).

- NIP-65 Outbox: Boards, Karten, Kommentare und Einladungen gehen zusaetzlich an die Relays, die Nutzer in ihrer Relay-Liste (Kind 10002) angeben, und werden von dort gelesen, auch live. Wer andere Relays als die der Instanz nutzt, wird so trotzdem gefunden. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-08---nip-65-outbox).

- Verschluesselte Boards teilen: Der Owner kann einem verschluesselten Board Editoren geben; sie bekommen den Board-Schluessel als NIP-59 Gift Wrap und sehen das Board unter "Einladungen". Wer entfernt wird, kann neue Aenderungen nicht mehr lesen (neuer Board-Schluessel). Bunker werden jetzt auch um NIP-44-Verschluesselung gebeten. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-08---verschluesselte-boards-teilen).

- Verschluesselte Boards: Beim Anlegen kann ein Board "Verschluesselt (nur ich kann es lesen)" werden. Titel, Spalten, Karten, Kommentare und Snapshots gehen nur NIP-44-verschluesselt an die Relays; auf einem zweiten Geraet mit demselben Schluessel ist das Board lesbar. Teilen, Kurzlinks, LiaScript- und Edufeed-Veroeffentlichung sind fuer diese Boards aus, die Wahl ist nicht umstellbar. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-08---verschluesselte-boards-nur-owner).

- Private Relays entfernt: Alle Events gehen an die normalen Relays. "Privat" heisst jetzt "Nicht gelistet", weil solche Boards unverschluesselt und fuer jeden mit Relay-Zugang lesbar sind; sie erscheinen nur nicht unter "Oeffentliche Boards". Boards, die bisher nie auf einem Relay waren, bleiben lokal, bis der Owner in den Board-Einstellungen speichert. Instanzen mit eigenem privatem Relay muessen es unter `relaysPublic` eintragen. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-08---private-relays-entfernt).

- Releases ueber ngit: `scripts/release.sh` baut ein Archiv der Seite ohne `config.json` (die schreibt jede Instanz selbst), `.ngit/release.yaml` veroeffentlicht es auf Blossom (signiert von Antiope). Vorab-Versionen (Kanal `dev`) fuer dev.kanban.edufeed.org: `4.8.0-dev.1` (2026-12-07), `4.8.0-dev.2` (2026-12-08, mit verschluesselten Boards und NIP-65 Outbox), `4.8.0-dev.3` (2026-12-09, Issue-Boards: ziehen, ansehen, kommentieren, neue Issues; Profile; ruhige Konsole), `4.8.0-dev.4` (2026-12-10, Issue-Zuweisungen, PR-Karten mit Reviewern, Live-Updates, Benachrichtigungs-Glocke, Event-Cache, verknüpfte PRs/Issues, KI-Oberfläche standardmäßig aus, Inbox lädt seitenweise).

- Editor entfernen: Die letzten Aenderungen des entfernten Editors an Karten bleiben erhalten (auch neu angelegte und geloeschte Karten), statt auf aeltere Versionen zurueckzufallen. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-07---editor-entfernen-behaelt-seine-aenderungen).

- Einladungen: Ein Board, das jemand Neues mit dir teilt, erscheint in der Board-Liste unter "Einladungen" mit Annehmen/Ablehnen, statt sofort gespeichert und per Meldung angekuendigt zu werden. Boards von Personen, von denen du schon ein Board hast, erscheinen wie bisher direkt. Angenommene Boards gelten auf allen deinen Geraeten. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-04---einladungen-fuer-geteilte-boards).

- Zusammenarbeit, Review-Fixes: Farbnamen aus Events werden geprueft (kein CSS-Einschleusen ueber Karten- oder Spaltenfarbe); geteilte Boards verlieren Tags und Repo-Verknuepfungen nicht mehr, wenn der Owner sie aendert; eigene Boards, die laenger als 90 Tage unveraendert sind, erscheinen wieder auf neuen Geraeten; eine falsch gehende Uhr kann eine Karte nicht mehr blockieren. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-04---review-der-zusammenarbeit).

- Spalten: Im Spaltenmenue legt der Board-Owner mit "Spalte links" / "Spalte rechts" eine neue Spalte direkt neben der aktuellen an.

- Sicherheit: Issue-Text (Inhalt, Labels) von Tracker-Karten gelangt nicht mehr in den System-Prompt der KI und nicht in die Board-Zusammenfassung, die OER-Suche aus einer Tracker-Karte ist gesperrt; Titel werden auf 120 Zeichen gekuerzt. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-12-01---tracker-karten-text-nicht-im-ki-prompt).

- Neues Board: Ein Dialog fragt Name und Art (Lern-Board oder Issue-Board). Ein Issue-Board bekommt die Spalten To Do, In Progress, Review, Done und die gewaehlten Repos (eigene und gefolgte aus den ngit-Listen des Nutzers, oder per Link). Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-30---issue-tracker-karten).

- Drag & Drop: Ein Kartendrop verschiebt keine anderen Karten mehr zurueck in eine alte Spalte (betraf Karten, die zuvor per Menue, Tastatur oder von einem anderen Editor verschoben wurden); dasselbe gilt fuer das Umsortieren von Spalten. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-30---issue-tracker-karten).

- Issue-Boards: Der Board-Owner kann in den Board-Einstellungen ngit-Repos verknuepfen. Owner und Maintainer sehen links eine Inbox mit den offenen Issues dieser Repos und legen sie per Menue oder Drag als Karte in eine Spalte; Titel, Text und Status kommen live vom Issue (nur lokal, nie in Events oder Snapshots). Alle, die das Board sehen, sehen diese Karten. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-30---issue-tracker-karten).

- Praesenz: Bearbeiten eines Boards oder eingehende Ereignisse starten die Praesenz-Verfolgung nicht mehr neu; der Heartbeat kommt wieder alle 30 s statt mehrfach in kurzer Folge. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-28---praesenz-heartbeat-ohne-neustart).

- Demo-Board-Arbeit geht beim Login nicht mehr verloren: Hat das Konto schon Boards, wird ein veraendertes Demo-Board als zusaetzliches lokales Board "Meine Demo-Arbeit" uebernommen (nicht publiziert); ein unveraendertes wird wie bisher verworfen. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-27---demo-board-arbeit-bei-bestehenden-boards).

- Lokales Test-Relay: Kind 8571 (Column Order Patch, existiert nicht mehr) aus der Allowlist entfernt.

- Karten, die in Kanbanstr bearbeitet wurden, behalten in unserer App Farbe, Bild, urspruenglichen Autor und Veroeffentlichungsstatus (aus der letzten eigenen Version). Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-27---fremde-bearbeitungen-behalten-unsere-zusatz-tags).

- Zweite Nachbesserung der E2E-Fehlerbehebungen: Nachgereichte Aenderungen blockieren den Start nicht mehr durch einen Zeitstempel in der Zukunft, ueberschreiben nach dem Laden keinen neueren Board-Stand, werden bei einem Kontowechsel nicht unter dem neuen Konto signiert, und ein nachgereichter Karten-Tombstone enthaelt nur noch das Noetigste und geht an die Relays seines Boards; eine nach Reload neu angelegte Spalte wird nicht mehr von einer aelteren Relay-Version verdraengt. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-26---review-runde-2-zu-den-e2e-fehlerbehebungen).

- Nachbesserung der E2E-Fehlerbehebungen: Nachgereichte Aenderungen ueberschreiben keine neuere Version auf dem Relay mehr und werden vor dem Signieren geprueft; Sitzungen mit unbekanntem oder deaktiviertem Anmeldetyp werden verworfen; die Browser-Extension kann nicht mehr unter einem anderen Konto signieren; das Demo-Board bleibt erhalten, wenn der Relay nicht erreichbar war. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-26---review-runde-1-zu-den-e2e-fehlerbehebungen).

- Fehlerbehebungen aus der E2E-Pruefung: Eine Aenderung kurz vor Reload/Schliessen des Tabs geht nicht mehr verloren (wird beim naechsten Start nachgereicht); eine gespeicherte Sitzung, deren Pubkey nicht zum gehaltenen Schluessel passt, wird verworfen statt angemeldet angezeigt; ein offener Karten-Dialog behaelt die Eingabe, wenn eine fremde Aenderung eintrifft; jede neue Anmeldung legt kein weiteres "Mein erstes Board" mehr an; Screenreader melden das Board nicht mehr als deaktiviert. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-26---fehlerbehebungen-aus-der-e2e-pruefung).

- Nostr-Format NIP-100 v2: Boards und Karten sind jetzt auch in Kanbanstr und NoorNote lesbar und bearbeitbar; Boards mit Beschreibung erscheinen damit erstmals in Kanbanstr. Kommentare werden als Kind 1111 (NIP-22) geschrieben (alte Kind-1-Kommentare werden weiter gelesen). Ein Board wird automatisch umgestellt, sobald sein Owner es oeffnet; zurueckgesetzt werden dabei nur die "aktualisiert"-Zeiten von Karten, die noch im Legacy-Format waren. Maintainer koennen keine Spalten mehr anlegen, umbenennen, umsortieren oder loeschen (nur der Owner). Karten loeschen setzt einen Archiv-Tombstone; Snapshots ueberschreiben sich nicht mehr. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-25---nip-100-v2-interop).

- Kommentar-Loeschungen aus dem Karten-Dialog erreichen jetzt Nostr (Kommentare speichern den Pubkey als Autor, den Namen separat). Kurzlink-Dialog haengt nicht mehr an langsamen Relays (Timeout 10 s); Tests und Dev-Builds publizieren nicht mehr auf oeffentliche Relays, bevor `config.json` geladen ist. Pre-commit-Hook laeuft wieder. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-25---e2e-pruefung).

- Kurzlinks enthalten jetzt den Autor: `/b/<nip05 oder npub>/<slug>` statt `/b/<slug>`, damit niemand fremde Slugs kapern kann; Editoren koennen eigene Kurzlinks erstellen, alte Links funktionieren weiter. Geloeschte eigene Kommentare verschwinden jetzt auch bei anderen Nutzern. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-24---audit-follow-ups).

- Sicherheit & Datenverlust (Audit 2026-11-24): Karten-/Board-Texte anderer Nutzer werden jetzt bereinigt angezeigt (kein Skript-Ausfuehren mehr), fremde Karten/Boards/Kurzlinks werden ignoriert, Offline-Queue verliert keine Aenderungen mehr, Boards behalten Karten und Zeitstempel bei Updates, die KI fragt vor dem Loeschen nach. Ca. 3.000 Zeilen und 14 Pakete entfernt. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md#2026-11-24---audit-fixes).

- Nostr: NDK ist vollstaendig durch applesauce v7 ersetzt (Anmeldung/Signer, Lesen und Live-Subscriptions, Sharing, Praesenz, Publish, Relay-Status); Client-Bundle ca. 10 % kleiner. Keine sichtbare Aenderung ausser der robusteren Relay-Verbindung. Details: [docs/CHANGELOG/2026-Q4.md](docs/CHANGELOG/2026-Q4.md).
- LLM Einstellungen: Im Settings Panel gibt es jetzt einen direkten Link auf eine neue Ollama-Anleitung fuer Windows, macOS und Linux. Das User Manual enthaelt dafuer das neue Kapitel `13 - Ollama lokal nutzen`.
- AI Panel / LLM Settings: Lokales Ollama auf einer oeffentlichen App-URL wird jetzt explizit als unterstuetztes Browser-Setup behandelt. Bei CORS-Blockaden erklaert die Fehlermeldung den fehlenden Origin-Grant, und im LLM-Tab erscheint ein konkreter Hinweis zu `OLLAMA_ORIGINS`.
- Kanban Board: Nach dem Hinzufuegen einer neuen Spalte scrollt die horizontale Board-Ansicht jetzt automatisch weich nach rechts, damit die neue Spalte sofort sichtbar ist. Der Scroll wird nur fuer lokal angestossene Column-Creates ausgeloest und wartet auf den echten Render der neuen Spalte.
- TipTap Editor: Mehrzeilige Beschreibungen behalten ihre Absatz- und Zeilenumbruch-Struktur jetzt auch nach Speichern und erneutem Oeffnen. Ursache war eine zu enge Markdown-Erkennung im Editor-Load-Pfad; reiner Mehrzeilen-Text wurde beim Reopen als flacher Plaintext geladen.
- Card UX: Der Card-Drag ist wieder auf den kleinen Grip-Button im Header begrenzt. Das reduziert die Interaktions-Komplexitaet; normale Header-Klicks laufen wieder direkt in den Dialog, waehrend Drag nur noch explizit ueber den Handle startet.
- Card UX: Dialog oeffnet jetzt nur bei echtem Klick ohne Drag; nach Karten-Drag wird der nachfolgende Click kurz unterdrueckt, damit `isDialogOpen` nicht versehentlich getriggert wird.
- Kanban DnD UI: Hover-Effekt fuer Card- und Column-Drag-Handle vereinheitlicht - beide zeigen jetzt einen `--accent`-basierten Hintergrund (`hover:bg-accent/40`) und Foreground-Highlight.
- Kanban DnD UI: Column-Drag-Handle optisch an Card-Handle angeglichen (gleiches Lucide-Icon `GripVertical` sowie identische Groessen-/Style-Klassen), damit beide konsistent wirken.
- Kanban DnD: Card-Drag-Handle auf den gesamten Card-Header ausgeweitet (statt nur kleinem Icon), damit Karten leichter und konsistenter gegriffen werden koennen.
- Kanban DnD: Column-Reorder final auf echtes Handle-only umgestellt (`Board.svelte` nutzt `dragHandleZone`; Handle in `Column.svelte` mit `use:dragHandle`). Neben der Card anfassen verschiebt damit keine ganze Spalte mehr.
- Kanban DnD: Column-Drag-Handle-Hitbox verkleinert - Spalten lassen sich jetzt nur noch ueber einen kleinen dedizierten Handle im Column-Header ziehen, um versehentliches Verschieben ganzer Spalten zu vermeiden.
- Kanban DnD: Dropzone-Reaktion bei Drag-Handle korrigiert - `centreDraggedOnCursor` fuer Karten-Zone aktiviert, damit die Drop-Annahme an der Mausposition ausgerichtet ist (kein erforderliches "oberhalb"-Positionieren des Handles mehr).
- Kanban DnD: Karten-Drag auf expliziten Handle umgestellt (`dragHandleZone` + `use:dragHandle`), damit grosse Karten stabil und kontrolliert verschoben werden koennen, ohne unbeabsichtigte Drags aus dem Card-Inhalt.
- Kanban DnD: Preview-Verkleinerung beim Draggen wieder entfernt, da sie in der Praxis zu instabilem Verhalten (kurzes Flackern/abbrechender Drag) fuehrte. Drag bleibt jetzt stabil ohne Resize der gezogenen Karte.
- Kanban DnD: Preview-Clamp beruecksichtigt jetzt den tatsaechlichen Grab-Punkt in der Karte; die verkleinerte Drag-Preview bleibt unter der Maus und der Drag bricht bei langen Karten nicht mehr durch Hoehenkappung ab.
- Kanban DnD: Preview-Flackern bei sehr grossen Karten behoben - die verkleinerte Drag-Preview bleibt jetzt stabil bis `dragend` (urspruengliche Kartenhoehe wird pro Drag gecacht).
- Kanban DnD: Follow-up fuer grosse Karten - Drag bleibt jetzt am tatsächlichen Grab-Punkt unter dem Cursor (`centreDraggedOnCursor: false`), damit die Karte beim Anfassen nicht nach oben wegrutscht und der Drag nicht abbricht.
- Kanban DnD: Sehr grosse Karten werden waehrend des Draggens nur als kompakte Preview angezeigt (Clamp ab `> 33vh` auf max. `25vh`), damit Drop-Ziele besser erreichbar bleiben.
- Kanban DnD: Drag-Verhalten fuer hohe/lange Karten verbessert - Karten werden beim Ziehen am Cursor zentriert, damit die Mausposition fuer das Droppen massgeblich ist (kein erzwungenes Treffen ueber die Kartenmitte mehr).
- Kanban DnD: Follow-up Fix fuer leere Spalten-Dropzone - der `Karte hinzufuegen`-Button bleibt im Normalzustand an seiner gewohnten Position; zusaetzliche Drop-Flaeche wird nur waehrend aktivem Drag eingeblendet.
- Kanban DnD: Leere Spalten zeigen waehrend aktivem Karten-Drag jetzt eine sichtbare Dropzone mit Hinweis `Karte hier ablegen`, damit Karten zuverlaessig in leere Spalten gezogen werden koennen.
- UI & Layout: Neues Farbschema `Shine` hinzugefuegt (RPI-Overlay). In den Einstellungen ist `Shine` jetzt unter `Farbschema` waehlbar; Theme-Klassen setzen `rpi + shine` (inkl. Dark-Variante `:root.rpi.dark.shine`).
- OER-ImagePicker: Plugin-Import bleibt verpflichtend; TypeScript-Kompatibilitaet fuer Web-Component `bind:this` wurde durch angepasste lokale Typen und Modul-Deklaration stabilisiert.
- Boards-Liste (Light): Board-Kacheln nutzen jetzt denselben sehr hellen Hintergrund wie die Board-Flaeche (`--board-bg`), Dark Mode bleibt bei `--card`.
- Test-Runner (Windows): `test:e2e` ruft das Shell-Skript jetzt explizit ueber `bash` auf; zusaetzlich wurden Zeilenenden des Skripts auf LF normalisiert.
- DX/Editor: VS-Code CSS-`unknownAtRules` Warnungen fuer Tailwind-v4 Direktiven (`@config`, `@custom-variant`) im Workspace unterdrueckt.
- Boards-Liste (A11y): Status-/Aktions-Icons sind jetzt immer sichtbar und als kleine, rechts angepinnte Kreis-Badges umgesetzt; der Inhaltsbereich der Board-Kachel wurde rechts reduziert.
- UI Light Mode: Cards nutzen jetzt einen weissen Hintergrund, der Board-Hintergrund ist auf ein sehr helles Grau angepasst.
- UI Karten: Karten-Schatten wurde verstaerkt und auf feste RGBA-Werte umgestellt; Schattenfall ist jetzt konsistent nach rechts/unten (Light und Dark).
- Navigation: Klick auf das Sidebar-Logo `Kanban-Editor` leitet jetzt auf die Basis-URL der App (`base`) weiter.
 - UI Tiefenwirkung: Rechte Sidebar (Desktop) erhielt einen rechten Kanten-Schatten, Topbar einen unteren Schatten fuer klarere Layer-Trennung im Board-Layout.
- AMB Publishing: `a`-Tag im Kind-30142 Event nutzt jetzt das kanonische Address-Format `30301:<pubkey>:<d-tag>` (optional mit Relay-Hint) statt `naddr`, damit Referenzen NIP-konform und robuster aufloesbar sind.
- AMB Publishing: Optionaler `r`-Tag mit oeffentlicher Board-Web-URL (naddr-Pfad) wird zu Snapshot- und AMB-Events hinzugefuegt; lokale/private Origins (`localhost`, private IP-Ranges) werden dabei automatisch ausgeschlossen.
- Sidebar-Branding: App-Name `Kanban-Editor` mit periodischem Accent-Shine (links→rechts) und statischem Gradient-Finish (light: foreground→accent, dark: foreground→accent) in `cardsboard` Layout.
- AI Panel: Bei LLM-Kontaktfehlern wird in der Chat-Nachricht ein CTA `Einstellungen pruefen` angezeigt, der direkt den Dialog `LLM Einstellungen` (Tab `llm`) oeffnet.
- AI Panel: CTA `Einstellungen pruefen` greift jetzt auch bei weiteren LLM-Fehlertypen (`LLM API Error`, Netzwerk-/Fetch-Fehler, `LLM nicht konfiguriert`) und wird zusaetzlich im Summary-Fehlerblock angezeigt.
- Nostr Publishing: Toast-Warnung `Keine privaten Relays konfiguriert` enthaelt jetzt den CTA `Einstellungen pruefen`, der direkt den Dialog `Nostr Relay Einstellungen` oeffnet.

## Releases 2026 — PRs (kompakt)

| Datum | PR | Was | Details |
|---|---|---|---|
| 2026-02-21 | [#123](https://github.com/edufeed-org/kanban-editor/pull/123) | FOERBICO Design System: 4 OKLCH-Themes, Farbschema-Wechsel, A11y Dark-Mode, Lucide Icons | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |

## Direkt Pushes 2026 (kompakt)

| Datum | Was | Details |
|---|---|---|
| 2026-02-23 | Bugfix: Karten-Reihenfolge inkonsistent zwischen Browsern (rank-Sortierung), Board-Import Fix, Kurzlink-Resolver Cache, ShareDialog Publish-Guard | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |
| 2026-02-21 | FOERBICO Design System: Farbschema (OKLCH), Roboto Condensed Font, Tailwind v4 `@config` Fix, Dark-Mode Fix | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |
| 2026-02-21 | Kurzlink-Feature (PR #122): Dezentraler URL-Shortener via Nostr Kind 30491 (ShareDialog, /b/[slug] Route) | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |
| 2026-02-21 | Automatische Gespraechs-Zusammenfassung (LLM + lokaler Fallback) | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |
| 2026-02-21 | LLM Proxy 400-Fehler behoben (tool_choice, Umlaute, Retry) | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |
| 2026-02-20 | Paste-System: Editable-Target Guard | [2026-Q1.md](docs/CHANGELOG/2026-Q1.md) |

## Releases 2026 (kompakt)

| Version | Datum | Was ist neu? | Business Impact | Action Required |
|---|---|---|---|---|
| Post-4.7.96 (PR #123) | 2026-02-21 | FOERBICO Design System: 4 OKLCH-Themes, Farbschema-Wechsel, A11y Dark-Mode Kontrast, Lucide Icons | Konsistenteres visuelles Erscheinungsbild, bessere Zugaenglichkeit im Dark Mode | Nein |
| Post-4.7.96 (PR #121) | 2026-02-20 | Security-Guards fuer Column-Patch- und Card-Events (nur Owner/Maintainer autorisiert) | Hoehere Integritaet bei kollaborativen Events | Nein |
| Post-4.7.96 (PR #120) | 2026-02-20 | OER-Finder auf Local Search umgestellt | Schnellere und robustere OER-Bildsuche | Nein |
| Post-4.7.96 (PR #119) | 2026-02-19 | Shared-Board-Sync Fixes (owner-signierte Events, updatedAt, Maintainer-Resubscribe) | Deutlich stabilerer Shared-Board-Betrieb | Nein |
| Post-4.7.96 (PR #118) | 2026-02-19 | Permalink/Follow fuer Fremd-Boards, neuer `cardsboard`-Layout-Flow, bessere Lade-Guards | Bessere Discovery und weniger Reload-/Auto-Switch-Probleme | Nein |
| Post-4.7.96 (Direct) | 2026-02-19 bis 2026-02-20 | Rollenlogik (Owner/Editor/Viewer), Save-CTA, Request-Write-Flow, invalid pubkey fix, Theme-Race-Condition Fix | Klarere Rechtefluesse und weniger UX-Irritationen | Nein |
| Post-4.7.96 (PR #112) | 2026-02-11 | Docker Image Publishing Workflow ergaenzt | Bessere CI/CD und Deploy-Pipeline | Optional fuer Self-Hosting |
| Post-4.7.96 (PR #108) | 2026-02-06 | OIDC Session-/Logout- und Token-Endpoint Fixes | Stabilere Auth-Session und weniger Token-Last | Nein |
| 4.7.96 | 2026-02-05 | Footer-Menue neu sortiert | Klarere Navigation | Nein |
| 4.7.95-4.7.71 | 2026-02-04 | Sync/AI Stabilisierung (Delete/Tombstones, Publish-Guards, Column/Card-Patches) | Hohe Stabilitaetsverbesserung in kurzer Sprint-Phase | Nein |
| 4.7.70-4.7.62 | 2026-02-03 | Mobile/UI Polishing und Svelte-5 Fixes | Sichtbar bessere Usability auf Mobile | Nein |
| 4.7.61-4.7.30 | 2026-02-02 | Communikey- und Sharing-Verbesserungen, Editor-Request-Flows | Zuverlaessigere Kollaboration und Rollenlogik | Nein |
| 4.7.29-4.7.26 | 2026-02-01 | Shared-Board Sichtbarkeit und ShareDialog-Performance | Stabilerer Einstieg in Shared-Workflows | Nein |
| 4.7.25 | 2026-01-31 | Inline-Editing und Mobile UX | Schnellere Bearbeitung im Board | Nein |
| 4.7.24 | 2026-01-30 | OER-Suche (Multi-Source + Bildungsstufe) | Bessere Trefferqualitaet bei Materialsuche | Nein |
| 4.7.23 | 2026-01-29 | Edufeed Publishing auf oeffentlichen Relays | Reichweite fuer veroeffentlichte Inhalte erhoeht | Nein |
| 4.7.22-4.7.19 | 2026-01-26 | Paste-/Import-Flow fuer Nostr-Links + SSR-Link-Fix | Weniger Reibung beim Erfassen externer Inhalte | Nein |

## Releases 2025 (kompakt)

| Version | Datum | Was ist neu? | Business Impact | Action Required |
|---|---|---|---|---|
| 4.7.18 | 2025-12-16 | Reload-Fix fuer Shared Boards (Editor) | Stabilere Kollaboration im Alltag | Nein |
| 4.7.0 | 2025-12-03 | Board Snapshots / Versionshistorie | Nachvollziehbarkeit und Restore verbessert | Nein |
| 4.6.1 | 2025-11-20 | Demo-Board Migration Fix | Zuverlaessiger Start fuer neue Nutzer | Nein |
| 4.5.0 | 2025-11-13 | Kaskadierende Loeschung | Konsistentere Daten bei Delete-Prozessen | Nein |
| 4.4.0 | 2025-11-10 | Nostr Sync Sprint abgeschlossen | Deutlich stabilere Sync-Basis | Nein |
| 4.3.0 | 2025-11-09 | Metadata-System Elimination (Breaking) | Vereinfachte Architektur, weniger Fehlerquellen | Ja (Migration) |
| 4.2.0 | 2025-11-09 | Echo-Loop Prevention & Cross-Browser Sync Fix | Weniger Duplikate, stabilerer Multi-Client-Betrieb | Nein |
| 4.1.0 | 2025-11-09 | localStorage Consolidation | Robustere Persistenz und Recovery | Nein |
| 4.0.0 | 2025-11-06 | AI Agent & ChatBot Infrastruktur | Grundlage fuer KI-gestuetzte Workflows | Nein |
| 3.6.0 | 2025-10-31 | Import/Export Feature abgeschlossen | Bessere Portabilitaet der Boards | Nein |
| 3.5.0 | 2025-10-31 | Share-Link Feature | Einfacheres Teilen von Boards | Nein |
| 3.4.0 | 2025-10-30 | UI/Theme Standardisierung | Konsistentere Bedienung und Designbasis | Nein |
| 3.3.0 | 2025-10-29 | Card UI Redesign (Phase 1) | Verbesserte Nutzerfuehrung im Board | Nein |
| 3.2.0 | 2025-10-29 | Documentation Governance v3.0 | Verlaesslichere Code- und Doku-Qualitaet | Nein |
| 3.1.0 | 2025-10-23 | Author Field Attribution | Klarere Ownership- und Sync-Logik | Nein |
| 3.0.0 | 2025-10-23 | Kommentare-Branch konsolidiert | Basis fuer kollaborative Kommunikation | Nein |
| 2.0.0 | 2025-10-17 | AGENTS.md Erweiterungen | Technische Leitplanken fuer Umsetzung | Nein |

## Fruehere Meilensteine

| Version | Kernfortschritt |
|---|---|
| 4.7.0 | Board Snapshots / Versionshistorie |
| 4.6.0 | Demo-Board System fuer anonyme Nutzer |
| 4.5.0 | Kaskadierende Loeschung |
| 4.4.0 | Nostr Sync Sprint abgeschlossen |
| 4.0.0 | AI Agent und ChatBot Infrastruktur (Foundation) |
| 3.6.0 | Import/Export Feature abgeschlossen |

## Detail-Historie

- Vollstaendige Legacy-Historie: docs/CHANGELOG/archive-legacy-2026-02-20.md
- Quartalsuebersicht 2026 Q1: docs/CHANGELOG/2026-Q1.md
- Quartalsuebersicht 2025 Q4: docs/CHANGELOG/2025-Q4.md
- Quartalsuebersicht 2024 Q4: docs/CHANGELOG/2024-Q4.md
- Changelog-Navigation: docs/CHANGELOG/README.md
- Technische Deep-Dives bleiben in den jeweiligen Architektur- und Feature-Dokumenten unter docs/.
