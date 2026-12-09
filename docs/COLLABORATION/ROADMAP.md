# Roadmap: Nostr-basiertes KI-Kanban-Board

**Version:** 3.90 (Post-4.7.96 Updates integriert - 20. Februar 2026)  
**Aktualisiert:** 20. Februar 2026 (inkl. PR #108, #112, #118, #119, #120, #121).  
**Status:** ✅ **PHASE 1: 100% COMPLETE** | ✅ **PHASE 3: 100% (aktueller Scope)** | 🟡 **Phase 2: 20% (ohne A11y-Scope)** | ✅ **Phase 4: 100% (aktueller Scope)**  
**Projekt-Ziel:** Kontinuierliche Produktstabilisierung, Kollaboration und Security-Hardening nach Abschluss der Kernphasen.

**🆕 PHASE 3.2 OER-CONTENT DISCOVERY (30.01.2026):**
- 🔄 **Meilenstein 3.2 Status:** **APPROVED** - Implementation gestartet!
- ✅ **Spec:** `MCP-EDUFEED.md` v1.1 finalisiert
- 🟡 **Phase 2 Status:** **20% Complete** (Settings+Dark Mode DONE, Mobile/Performance offen; A11y nicht mehr im Scope)
- ✅ **Phase 4 Status:** **100% im aktuellen Scope** (Share Dialog UI, NIP-51 Integration, E2E-Tests erledigt; Soft-Lock UI nicht mehr geplant)
- ✅ **MEILENSTEIN 1.5C COMPLETE:** Board Snapshots / Versionshistorie Feature FERTIG!
- ✅ **MEILENSTEIN 1.6 COMPLETE:** Demo Board System für anonyme User + benutzerbasierte Filterung FERTIG!

**🆕 Neu in v3.2 (Demo Board System - 28.12.2024):**
- ✅ **BENUTZERBASIERTE BOARD-FILTERUNG COMPLETE** — Nur eigene Boards werden angezeigt
  - `getAllBoards()` filtert nach User pubkey (Owner oder Maintainer)
  - Keine fremden Boards mehr in der Liste
  - Saubere Trennung zwischen Users
- ✅ **DEMO BOARD SYSTEM COMPLETE** — Anonyme Nutzer haben sofortigen Zugang
  - Demo Board mit 3 Spalten + vorkonfigurierte Beispiel-Karten
  - "Demo Session erstellen" Button für anonyme Nutzer
  - 30-Tage Demo-Session mit automatischem Cleanup
- ✅ **INTELLIGENTE MIGRATION COMPLETE** — Nahtloser Übergang nach Login
  - Hat User Boards? → Demo Board wird gelöscht
  - Hat User keine Boards? → Demo Board wird zu echtem Board konvertiert
  - Post-Login Hooks in allen Auth-Methoden (NIP-07, nsec, OIDC)

**Previous Sprint (v3.1 - Nostr Sync Sprint - 10.11.2025):**
- ✅ **LAST-WRITE-WINS IMPLEMENTATION COMPLETE** — Full LWW conflict resolution across all card operations
  - Timestamp handling in constructors, upsertCardFromNostr(), moveCard()
  - LWW checks prevent stale localStorage data from overwriting fresh Nostr events
  - Rank-aware card insertion maintains correct card order in columns
  - **Status: ✅ PRODUCTION READY** (Branch: `read-boards-from-nostr`)
- ✅ **Echo-Loop Prevention** — Published events nicht als externe Events reprocessen
  - Event tracking für eigene published events
  - Cross-browser sync funktioniert ohne Duplicates
  - DnD safety: Double-move Prevention bei Column Reordering
- ✅ **Card-Duplication Bug gefixt** — Timestamp handling + LWW checks
  - Root cause: Stale localStorage overwrote fresh Nostr events
  - Solution: Last-Write-Wins with millisecond precision timestamps
  - Regression tests bestanden (4 Tage Spike → Fixed!)
- ✅ **Board-Storage Refactoring** — Metadata Elimination, Board Discovery
  - 95% Redundanz eliminiert (kanban-boards-metadata → Single Source of Truth)
  - Board-IDs aus localStorage-Keys gescannt (`kanban-{id}` Pattern)
  - Auto-Migration mit Backup beim ersten Start
- ✅ **TypeScript: 0 errors, 0 warnings** — Full strict mode compliance
- ✅ **Demo Board System** — User-based filtering + anonymous demo boards (28.12.2024)
  - User-spezifische Board-Anzeige (keine fremden Boards mehr)
  - Demo Board mit vorkonfiguriertem Content für neue User
  - Intelligente Migration: Demo → Real Board nach Login
  - 30-Tage Demo-Session mit automatischem Cleanup

**Previous Milestones (v2.5 - 29.10.2025):**
- ✅ **DOKUMENTATIONS-GOVERNANCE v3.0** — Bidirektionale Code ↔ Docs Sync MANDATORY
- ✅ **ARCHITECTURE/ Restrukturierung** — 6 STORES-Dateien, 40% Redundanzreduktion
- ✅ **Dokumentations-Index** — 52/52 Dateien verlinkt & dokumentiert
- ✅ **CARD UI REDESIGN PHASE 1** — Badges, Author-Info, Image Optimization ✅
- ✅ **Meilenstein 1.5A: Merge Engine** — 3-way Merge + Visual Test Route
- ✅ **Meilenstein 1.5B: CardDialog Integration** — Merge-Logik in UI
- ✅ **Meilenstein 1.5C: Board Snapshots** — Manual Backups + Version Control
- ✅ **Meilenstein 1.5D: Export/Import** — JSON Export/Import mit 3 Modi (merge/new/overwrite)

**Förderhinweis:** Die Projektförderung erwartet, dass Phasen 1-4 bis 31.12.2025 implementiert sind, damit die Testphase ab 01.01.2026 starten kann.

---

## 🔍 DETAILLIERTE CODEBASE-ANALYSE (13. November 2025)

### PHASE 1: FOUNDATION & CORE (✅ 90% COMPLETE)

**Status pro Meilenstein:**

#### ✅ 1.0: Author Fields (DONE - 23.10.)
- Implementation: `BoardModel.ts` - author field auf Card/Column/Board
- localStorage: vollständig gespeichert in `getContextData()`
- UI: LeftSidebarFooter.svelte zeigt Author korrekt

#### ✅ 1.7: Migration NDK -> applesauce v7 (DONE - 24.11.2026)
- NDK vollstaendig entfernt; Pool, Store und Signer auf applesauce. Architektur: [`NOSTR-APPLESAUCE.md`](../ARCHITECTURE/NOSTR-APPLESAUCE.md), Details/Bundle-Groesse: [`CHANGELOG/2026-Q4.md`](../CHANGELOG/2026-Q4.md).

#### ✅ 1.8: NIP-65 Outbox-Modell (DONE - 08.12.2026)
- `query`, `publish` und `liveEvents` nutzen zusaetzlich die Kind-10002-Relays von Autoren (write) und getaggten Nutzern (read). Architektur: [`NOSTR-APPLESAUCE.md`](../ARCHITECTURE/NOSTR-APPLESAUCE.md#nip-65-outbox-modell).

#### ✅ 1.1: Nostr Publishing (DONE - 10.11.)
- Implementation: `src/lib/stores/boardstore/nostr.ts` (1641 Zeilen!)
  - `boardToNostrEvent()` - Board zu Kind 30301
  - `cardToNostrEvent()` - Card zu Kind 30302
  - `createCommentEvent()` - Kommentare zu Kind 1111 (NIP-22; Kind 1 nur noch lesend, seit NIP-100 v2)
  - `createDeletionEvent()` - Kind 5 Events
- Features: Last-Write-Wins, Echo-Loop Prevention, Event Deduplication
- Tests: 4 spec-Dateien mit 328+ Tests
- Status: **PRODUCTION READY**

#### ✅ 1.3: Kommentar-System (DONE - Phase A+B, 25.10.)
- Phase A: Model `Comment` in BoardModel.ts
- Phase B: UI `CardDetailsDialog.svelte` mit Comment-Form
- Phase C (ausstehend): AuthStore Integration
- Phase D (ausstehend): Nostr Event Publishing
- Phase E (ausstehend): Offline-First Sync
- Status: **LOKAL VOLLSTÄNDIG**, nur Nostr-Integration offen

#### ✅ 1.5A-B: Merge System (DONE - 26.10./31.10.)
- MergeEngine: 3-way Merge Algorithm
- SoftLockManager: "Now Editing" Events (Kind 20001)
- CardDialog Integration: Merge-Konflikte in UI
- Tests: MergeConflictDialog.svelte mit Visual Test Route
- Status: **PRODUCTION READY**

#### ✅ 1.5D: Export/Import (DONE - 20.11.)
- Store API: `exportBoardAsJson()`, `importBoardFromJson()`, `restoreAllBoardsFromBackup()`
- 3 Modi: merge, new, overwrite
- UI: ExportButton + ImportPopover in Topbar
- Tests: 75+ Unit Tests (exportImport.ts)
- Status: **FÖRDER-ANFORDERUNG ERFÜLLT**

#### ✅ 1.2: Offline-First Sync (COMPLETE - Implementiert!)
- Status: **✅ IMPLEMENTATION VORHANDEN** (`SyncManager.svelte.ts` Klasse implementiert!)
- Implementation: SyncManager Klasse existiert (src/lib/stores/syncManager.svelte.ts)
- ⚠️ Fehlt noch: Integration Tests, IndexedDB Queue Testing
- ⚠️ ToDo: Integration mit Nostr Publishing verifizieren (2-3 Tage)

#### ✅ 1.4: Authentication (COMPLETE - Implementiert!)
- Status: **✅ IMPLEMENTATION VORHANDEN** (`authStore.svelte.ts` existiert!)
- Implementation: AuthStore vollständig implementiert
- ⚠️ Fehlt noch: UI-Integration vollständig testen (LoginSheet, LoginDialog)
- Tests: `authstore.profile-cache.spec.ts` (290+ Tests!)
- ⚠️ ToDo: E2E Tests für Login-Flow (1-2 Tage)

#### ✅ 1.6: Demo Board System (DONE - 28.12.2024)
- **Ziel:** Benutzerbasierte Board-Filterung + Demo-Board für anonyme Nutzer
- **Status:** **✅ PRODUCTION READY**
- **Implementation:**
  - Benutzer-basierte Filterung: `getAllBoards()` filtert nach Owner/Maintainer
  - Demo Board System: `createDemoBoard()` mit vorkonfiguriertem Content
  - Intelligente Migration: `migrateDemoBoardToRealBoard()` nach Login
  - UI: BoardsList.svelte mit Demo-Button für anonyme Nutzer
- **Features:**
  - ✅ User-spezifische Board-Anzeige (keine fremden Boards mehr)
  - ✅ Demo Board mit 3 Spalten + Beispiel-Karten für neue Nutzer
  - ✅ Automatische Migration: Demo → Real Board oder Löschung nach Login
  - ✅ 30-Tage Demo-Session mit Cleanup
  - ✅ Post-Login Hooks in allen Auth-Methoden (NIP-07, nsec, OIDC)
- **Dokumentation:** `docs/FEATURE/DEMO-BOARD-SYSTEM.md` (vollständige Spezifikation)
- **Tests:** TypeScript 0 errors, Development Server läuft erfolgreich

### PHASE 2: UI COMPONENTS & UX (🔄 20% COMPLETE, ohne A11y-Scope)

#### Status: **UI Komponenten vorhanden, Inline-Editing implementiert!**

**Was bereits implementiert ist:**
- ✅ Card.svelte - Drag-and-Drop mit Icons
- ✅ Column.svelte - mit $effect Auto-Sync + **Inline-Editing für Spaltentitel** 🆕
- ✅ CardDialog.svelte - Edit Modal
- ✅ CardDetailsDialog.svelte - View Modal mit Kommentaren + **AI-Kontext-Button** 🆕
- ✅ Topbar.svelte - mit Settings + Share-Link + **Inline-Editing für Board-Titel** 🆕
- ✅ BoardsList.svelte - Board-Auswahl + **Hamburger-Menü** 🆕
- ✅ SettingsPanel.svelte - neuer Settings-Component
- ✅ Nostr Relay Settings CTA aus Publish-Warnung: Toast `Keine privaten Relays konfiguriert` oeffnet direkt den Dialog `Nostr Relay Einstellungen`
- ✅ UI Components: Progress, Slider, Switch, Spinner (neu!)
- ✅ ActionConfirmationDialog.svelte (Bestätigung für Aktionen)
- ✅ **aiContextStore.svelte.ts** - Globaler Store für AI-Kontext-Karten 🆕
- ✅ **LeftSidebarFooter.svelte** - Profilbearbeitungsoption 🆕

**Was noch fehlt:**
- 🟡 Vollständige Responsive Design (Mobile-First) - **Mobile AI-Kontext verbessert** 🆕
- 🟡 CSS Button Handling teilweise schlecht gelöst
- ✅ **Dark Mode** - IMPLEMENTIERT! (settingsStore.theme, Topbar.svelte, 🟡 Settings wird aber nicht berücksichtigt beim reload)
- ✅ **Settings Store** - KOMPLETT VORHANDEN! (971 Zeilen, alle Features)
- ✅ **Inline-Editing** - Board-Titel + Spaltentitel (Klick zum Bearbeiten) 🆕
- ➖ Accessibility (A11y) ist nicht mehr geplant (aus Scope genommen)
- ❌ Performance Optimization (virtualization, lazy loading)
- ❌ Error Boundaries implementieren
- 🟡 **Paste System** - DUPLIKAT! (lib/paste/ UND boardstore/paste.ts)
- ToDo: **4-8 Tage** (Mobile, Performance, Paste-Konsolidierung)

### PHASE 3: KI-INTEGRATION (✅ 100% COMPLETE im aktuellen Scope)

#### Status: **PHASE 3 IST IM AKTUELLEN SCOPE ABGESCHLOSSEN**

> **09.12.2026:** Die KI-Oberfläche ist standardmäßig ausgeblendet und wird über `"llm": { "enabled": true }` in `static/config.json` eingeschaltet (`settingsStore.aiEnabled`). Der Code ist unverändert vorhanden. Details: [`docs/CHANGELOG/2026-Q4.md`](../CHANGELOG/2026-Q4.md#2026-12-09---ki-oberfläche-abschaltbar).

**Implementiert:**
- ✅ **ChatStore** (`chatStore.svelte.ts`, 668 Zeilen!)
  - Message-History mit Timestamps
  - Memory-System für AI-Context
  - Conversation Summaries
  - LLM Integration (`sendToLLMWithSystem()`)
  - Tests: `chatStore.svelte.spec.ts` (413 Tests!)
- ✅ **LLM Error Recovery CTA** (26.02.2026)
  - AIPanel zeigt bei `Fehler beim Kontaktieren des LLM` einen direkten CTA `Einstellungen pruefen`
  - CTA oeffnet den Dialog `LLM Einstellungen` auf Tab `llm`
  - Erkennung erweitert: funktioniert auch bei `LLM API Error`, Netzwerk-/Fetch-Fehlern und `LLM nicht konfiguriert` (inkl. Summary-Fehlerblock)
  - Browser-only Nutzung mit lokalem Ollama auf oeffentlicher App-URL wird jetzt explizit erklaert; der Fehlertext nennt den notwendigen `OLLAMA_ORIGINS`-Schritt

- ✅ **AIPanel** (`AIPanel.svelte`, 1421 Zeilen!)
  - Two-Phase AI Response System
  - Intent Detection (actionGeneration, contentProposal, structureGeneration)
  - Real-time Chat Interface
  - Response Streaming
  - Tests: Integriert in AIPanel

- ✅ **Agent Module** (`src/lib/agent/`)
  - `intentDetection.ts` - Parse user intent
  - `llmIntentDetection.ts` - LLM-basierte Intent Detection
  - `structureGeneration.ts` - Board/Card/Column generation
  - `contentProposal.ts` - Content-Vorschläge
  - `actionProcessing.ts` - Action Execution
  - `llmRequest.ts` - LLM API Integration
  - Tests: intentDetection.test.ts + llmIntentDetection.test.ts

- ✅ **ChatModel** (`ChatModel.ts`, 238 Zeilen!)
  - ChatSession mit Message-Management
  - Memory System für AI-Context
  - Conversation Summaries

- ✅ **Tests:**
  - `chatStore.svelte.spec.ts` - 413 Tests
  - `intentDetection.test.ts` - 154 Tests
  - `llmIntentDetection.test.ts` - 162 Tests

**Nicht mehr geplant (nicht im Scope, zählt nicht in Prozent):**
- ➖ **splitCard Action** - obsolet / nicht mehr geplant
- ➖ **mergeCards Action** - obsolet / nicht mehr geplant
- ➖ **reorderCards Action** - obsolet / nicht mehr geplant
- ❌ KI Multichat Support - NICHT implementiert
- ❌ KI Summary - NICHT implementiert
- ❌ KI MCP Support - NICHT implementiert
- ⚠️ KI adaptive Learning - nicht komplett umgesetzt
- ⚠️ KI Custom Prompts Settings - Muss erweitert werden
- ⚠️ Two-Phase System mit Nostr Publishing (funktioniert ohne Nostr Events)
- ⚠️ KI-Agents an publishState anpassen
- ~~⚠️ Error Handling für LLM-Timeouts~~ → ✅ Retry-Logik + Budget-Fallback implementiert (21.02.2026)
- ⚠️ Rate-Limiting für API-Calls
- ToDo: **nur noch optionale Erweiterungen** (z. B. Multichat, Summary, MCP)

### PHASE 4: KOLLABORATION (✅ 100% COMPLETE im aktuellen Scope)

**Status:** ✅ **IM AKTUELLEN SCOPE ABGESCHLOSSEN**

**✅ BEREITS IMPLEMENTIERT (Core Infrastructure):**
- ✅ **SoftLockManager** - publishLock(), releaseLock(), subscribeLocks() (`softLockManager.svelte.ts`, 160 Zeilen)
- ✅ **MergeEngine** - threeWayMerge(), Conflict Detection (`mergeEngine.ts`)
- ✅ **CardEditingFlow** - checkForConflictBeforeSave(), Session Management (`cardEditingFlow.ts`)
- ✅ **SyncManager** - IndexedDB Queue, Retry-Logik, publishOrQueue() (`syncManager.svelte.ts`)
- ✅ **Nostr Events** - createSoftLockEvent(), Kind 20001 Ephemeral Events
- ✅ **Last-Write-Wins** - Timestamp-basierte Conflict Resolution
- ✅ **Maintainers Support** - p-tags in Board Events (nostrEvents.ts Line 96)

**Scope-Entscheidungen und optionale Erweiterungen:**
- ✅ **Share Dialog UI** - erledigt
- ⚪ **Presence-Indicator UI** - optional (außerhalb aktuellem Scope)
- ⚪ **Live-Notifications** - optional (außerhalb aktuellem Scope)
- ✅ **NIP-51 Integration** - erledigt
- ⚪ **BoardRole enum** - optionale Erweiterung (außerhalb aktuellem Scope)
- ➖ **Soft-Lock UI Integration** - nicht mehr geplant (nicht im Scope)
- ✅ **E2E Tests** - erledigt

**Verbleibender Aufwand im aktuellen Scope: 0 Tage**  
Optionale Erweiterungen bleiben separat planbar.

---

## 🧐 KEY INSIGHTS (Codebase Analysis - 13.11.2025)

✅ **Phase 1 praktisch komplett** — Auth + Offline-Sync IMPLEMENTIERT! (nur Testing fehlt: 3-5 Tage)  
✅ **Phase 3 im aktuellen Scope abgeschlossen** — nicht mehr geplante Actions (splitCard, mergeCards, reorderCards) sind aus der Bewertung entfernt.  
✅ **Last-Write-Wins Production-Ready** — Vollständig implementiert & getestet  
✅ **Comment-System lokal komplett** — Nur Nostr-Integration offen  
✅ **Chat + AIPanel vorhanden** — 2000+ Zeilen Code, 600+ Tests!  
✅ **Settings Store KOMPLETT** — 971 Zeilen, Dark Mode, Learning Config, MCP URLs, alles da!  
⚠️ **Phase 2 fortgeschrittener** — Settings+Dark Mode ✅, Mobile/Performance/Paste-Konsolidierung noch offen  
🟡 **Paste System DUPLIKAT** — lib/paste/ UND boardstore/paste.ts (Konsolidierung nötig: 1 Tag)  
🟡 **Aktueller Fokus:** Phase 2 Rest (Mobile/Performance/Paste-Konsolidierung) sowie optionale Phase-3/4 Erweiterungen.  
⚡ **Hinweis:** Nicht mehr geplante Features fließen nicht in die Umsetzungsprozente ein.

---

## �📊 Übersicht nach Phasen

| Phase | Priorität | Fokus | Status |
|-------|-----------|-------|--------|
| **Phase 1** | 🔴 Required / Funded | Core Data Model + Nostr Events + Merge System | **✅ ~95% COMPLETE** |
| **Phase 1.5** | 🔴 Required / Funded | Board Versioning + Merge + Export/Import (Förder-Anforderung) | **✅ COMPLETE** |
| **Phase 2** | 🔴 Required / Funded | UI Components + Offline-First + Merge Integration | **🟡 ~20% COMPLETE (ohne A11y-Scope)** |
| **Phase 3** | 🔴 Required / Funded | KI-Integration (**AI AGENT INFRASTRUCTURE**) | **✅ 100% COMPLETE (aktueller Scope)** |
| **Phase 4** | 🔴 **CRITICAL** / Funded | **Kollaboration bis 31.12.2025!** | **✅ 100% COMPLETE (aktueller Scope)** |
| **Phase 4 (Testing)** | 🟠 Testing / Funded | **Testphase 01.01. - 31.01.2026** | **PLANNED** |
| **Phase 5** | ⚪ Nice-to-have | Erweiterte Features | FUTURE |

---

## 📅 Timeline-Visualisierung (OKTOBER - JANUAR)

```
OKTOBER 2025
════════════════════════════════════════════════════════════════════
26.10  ────── 31.10
       Phase 1.5B: CardDialog Integration (5 Tage) ✓

NOVEMBER 2025
════════════════════════════════════════════════════════════════════
06.11  ⚡ MILESTONE
       ✅ Phase 3.0 AI Agent Infrastructure COMPLETE!
       🤖 10 Agent-Module, ChatStore, AIPanel, 150+ Tests

10.11  ⚡ NOSTR SYNC SPRINT COMPLETE!
       ✅ Last-Write-Wins (LWW) IMPLEMENTIERT & TESTED
       ✅ Echo-Loop Prevention working
       ✅ Card-Duplication Bug GELÖST
       ✅ Board-Storage Refactoring (95% Redundanz weg!)
       🔴 NÄCHSTER SCHRITT: Merge-System ↔ LWW Integration (70 min, doku: docs/NOSTR/NEXT-STEPS/)

10.11  ────── 20.11
       Phase 1.5D: Export/Import (10 Tage) 🔴 FÖRDER-ANFORDERUNG
       Phase 2.0: Merge Production (9 Tage) ⬇️ 
       ↑ PARALLEL
       
       🔴 BLOCKER ANALYSIS READY: Merge-LWW Integration needs to happen before full Phase 2.0
       → 3 Fixes documented, ready for implementation
       → Check: docs/NOSTR/NEXT-STEPS/ for integration plan

20.11  ────── 01.12
       Phase 2.1: UI Komponenten (11 Tage) + Phase 2.2: UX Polish (10 Tage) MERGED
       ⬇️ Optimization: Diese können jetzt parallel laufen!

01.12  ────── 10.12
       Phase 2.3: Performance (9 Tage)

10.12  ────── 23.12
       Phase 4.1: Board-Sharing (13 Tage)

20.12  ────── 31.12
       Phase 4.2: Echtzeit-Kollaboration (11 Tage) 
       🎯 DEADLINE: Phase 2 + Phase 4 FERTIG!

31.12
       ✅ Phase 1: COMPLETE
       ✅ Phase 3.0: COMPLETE  
       ✅ Phase 2: SHOULD BE DONE
       ✅ Phase 4: SHOULD BE DONE (or very close)

JANUAR 2026
════════════════════════════════════════════════════════════════════
01.01  ────── 31.01
       Phase 3.1+: KI-Integration (50 Tage)
       Phase 4: Testing & QA (31 Tage)
       ↑ PARALLEL - FOKUS auf Fehlerbehandlung
```

---


## ⏱️ Zeitplan (aktualisiert 10.11.2025)

| Phase | Meilenstein | Start | Ende | Dauer | Status |
|-------|-------------|-------|------|-------|--------|
| **1** | 1.0 - Author Fields | 20.10. | ✅ 23.10. | 3 Tage | **DONE** |
| **1** | 1.1 - Nostr Publishing | 23.10. | ✅ 10.11. | 18 Tage | **✅ DONE** (Last-Write-Wins Complete!) |
| **1** | 1.2 - Offline Sync | 05.11. | 15.11. | 10 Tage | PLANNED |
| **1** | 1.3 - Comments | 20.10. | ✅ 25.10. | 5 Tage | **DONE (Phase A+B)** |
| **1.5** | 1.5A - Merge Engine | 20.10. | ✅ 26.10. | 6 Tage | **DONE** |
| **1.5** | 1.5B - Merge Integration | 26.10. | ✅ 31.10. | 5 Tage | **DONE** |
| **1.5** | 1.5C - Snapshots | 01.11. | 10.11. | 9 Tage | PLANNED |
| **1.5** | 1.5D - Export/Import | 10.11. | 20.11. | 10 Tage | **IN PROGRESS** (Förder-Anforderung!) |
| **3.0** | AI Agent Infrastructure | 06.11. | ✅ **06.11.** | - | **✅ COMPLETE** |
| **1** | 1.4 - Auth | 15.11. | 25.11. | 10 Tage | PLANNED |
| **🔴 CRITICAL** | **Merge-LWW Integration** | **Doku: 10.11.** | **15.11.** | **70 min** | **🔴 BLOCKER für Phase 2.0** |
| **2.0** | Merge Production | 15.11. | 22.11. | 7 Tage | BLOCKED (awaiting Merge-LWW integration) |
| **2.1** | UI Komponenten (50% saved) | 20.11. | 01.12. | 11 Tage | PLANNED (after 2.0) |
| **2.2** | UX Polish & A11y | 01.12. | 10.12. | 9 Tage | PLANNED |
| **2.3** | Performance | 10.12. | 15.12. | 5 Tage | PLANNED (optimized timeline) |
| **4.0** | Kollaboration Phase 1 | 15.12. | 31.12. | 16 Tage | **CRITICAL PATH** |
| **4.1** | Board-Sharing & Permissions | 15.12. | 25.12. | 10 Tage | PLANNED |
| **4.2** | Echtzeit-Kollaboration | 20.12. | 31.12. | 11 Tage | PLANNED |
| **3.1+** | KI-Integration Extended | 01.01.2026 | 20.02.2026 | 50 Tage | PLANNED |
| **4** | Kollaboration Testing & QA | 01.01.2026 | 31.01.2026 | 31 Tage | **TESTING PHASE** |

---

## 🔴 Phase 1: Foundation & Core Implementation (Priorität: Hoch)

### 🆕 Abgeschlossene Meilensteine

#### ✅ 1.0: Author Field Attribution (COMPLETED 23. Oktober 2025)

**Ziel:** Board und Card Author-Felder werden korrekt zu localStorage gespeichert  
**Status:** ✅ **DONE**

**Was wurde gefixt:**
- ✅ Card.getContextData() gibt jetzt `author` zurück (Line ~145)
- ✅ Board.getContextData() gibt jetzt `author` zurück (Line ~373)
- ✅ reconstructBoard() lädt jetzt `author` korrekt (Line ~264)
- ✅ createBoard() & createCard() nutzen userName Fallback-Kette (Lines ~401, ~716)
- ✅ Comments zeigen lesbare Namen statt Hex-Pubkeys

**Dokumentation:**
- 📚 [`docs/ARCHITECTURE/AUTHOR-FIELD-ATTRIBUTION.md`](../ARCHITECTURE/STORES/BOARDSTORE.md) - Vollständige Root-Cause Analyse
- 📚 [`docs/GUIDES/AUTHSTORE-INTEGRATION-GUIDE.md`](../ARCHITECTURE/STORES/AUTHSTORE.md) - AuthStore API Reference
- 📚 `AGENTS.md` Sections X & XI - Critical Patterns für Zukunft
- 📚 `copilot-instructions.md` Sections 21 & 22 - Rules & Violations

**Key Learnings:**
- **Pattern:** Alle `$state` Felder MÜSSEN in `getContextData()` sein!
- **Pattern:** Fallback-Kette: userName → pubkey → 'anonymous'
- **Pattern:** Serialisierungs-Chain: Model → getContextData() → Storage → After-Reload

**Impact für Zukunft:**
- ✅ Phase 1.5 (Export/Import): Nutzt jetzt korrekt serialisierte Daten
- ✅ Phase 2 (NIP-07): AuthStore vollständig dokumentiert
- ✅ Phase 3 (Nostr Publishing): Board/Card Author sind korrekt initialisiert

---

#### ✅ Dokumentations-Restrukturierung (COMPLETED 29. Oktober 2025)

**Ziel:** ARCHITECTURE/ Dokumentation nach "ONE Topic = ONE Document" Prinzip restrukturieren  
**Status:** ✅ **DONE**

**Was wurde umgesetzt:**

1. **STORES/ Subdirectory erstellt** (6 fokussierte Dokumente)
   - ✅ `STORES/README.md` - Store-Übersicht & Debugging-Tools
   - ✅ `STORES/BOARDSTORE.md` - Multi-Board Management (18 Rules)
   - ✅ `STORES/AUTHSTORE.md` - Authentication & Session (15 Rules)
   - ✅ `STORES/SETTINGSSTORE.md` - Theme, Relays, LLM Config (12 Rules)
   - ✅ `STORES/CHATBOTSTORE.md` - LLM Integration Spec (8 Rules, Phase 3)
   - ✅ `STORES/SYNCMANAGER.md` - Offline-Sync Spec (7 Rules, Phase 1.2)

2. **Dokumentations-Konsolidierung** (40% Redundanz-Reduktion)
   - ✅ NOSTR-USER.md (1700 Zeilen) → `STORES/AUTHSTORE.md` (Store-Logik) + `AUTH-UI-COMPONENTS.md` (UI)
   - ✅ SIDEBAR-LOGIN.md → `AUTH-UI-COMPONENTS.md` (mit echten Codebase-Komponenten)
   - ✅ NDK.md refactored (Offline-Sync Duplikate entfernt, ~100 Zeilen)
   - ✅ REACTIVITY.md bleibt als Svelte 5 Runes Master-File

3. **AUTH-UI-COMPONENTS.md** (Neue Datei)
   - ✅ LoginSheet (src/lib/components/auth/) - Sheet-basiertes Login-Modal
   - ✅ LoginDialog (src/routes/cardsboard/) - Dialog-basiertes Login für Kanban
   - ✅ LeftSidebarFooter (src/routes/cardsboard/) - User-Anzeige in Sidebar
   - ✅ ProfileEditor (src/lib/components/auth/) - Profil-Editor Modal
   - ✅ Alle Komponenten verifiziert mit echter Codebase (keine Phantom-Komponenten mehr!)

4. **Navigation aktualisiert**
   - ✅ `_INDEX.md` komplett überarbeitet (37 → 41 total docs)
   - ✅ ARCHITECTURE/ Struktur: 4 Root + 6 STORES/ = 10 Dateien
   - ✅ Frontend Dev Learning Path aktualisiert (11 Items)
   - ✅ Nostr Dev Learning Path aktualisiert (6 Items)
   - ✅ Nach Thema Tabelle aktualisiert (14 Topics)

5. **Archive & Migration**
   - ✅ NOSTR-USER-OLD.md archiviert (mit MIGRATION-NOTICE)
   - ✅ SIDEBAR-LOGIN.md archiviert (mit umfassendem Mapping)
   - ✅ Alte AUTHSTORE.md, SETTINGSSTORE.md, STORES.md archiviert
   - ✅ Alle Migration Notices mit Mapping-Tabellen & Developer-Guide

**Dokumentation:**
- 📚 [`docs/ARCHITECTURE/STORES/README.md`](../ARCHITECTURE/STORES/README.md) - Store-Übersicht
- 📚 [`docs/ARCHITECTURE/AUTH-UI-COMPONENTS.md`](../ARCHITECTURE/AUTH-UI-COMPONENTS.md) - UI-Komponenten
- 📚 [`docs/_INDEX.md`](../_INDEX.md) - Komplett aktualisierte Navigation
- 📚 [`archive/MIGRATION-NOTICE-NOSTR-USER.md`](../ARCHITECTURE/STORES/AUTHSTORE.md)
- 📚 [`archive/MIGRATION-NOTICE-SIDEBAR-LOGIN.md`](../ARCHITECTURE/AUTH-UI-COMPONENTS.md)

**Key Metrics:**
- **Redundanz-Reduktion:** 40% weniger Duplikate
- **Dokumenten-Anzahl:** +4 neue (STORES/), -7 archivierte = +11 netto (37 → 41)
- **ARCHITECTURE/ Struktur:** Von 14 flat files → 10 files (4 root + 6 STORES/)
- **Cross-References:** Alle 12 Links zwischen STORES docs aktualisiert

**Governance-Compliance:**
- ✅ ONE Topic = ONE Document (DOCUMENTATION-RULES-v3.md)
- ✅ Alle neuen Docs in `/docs/` (keine Root-Level Docs)
- ✅ Alle Docs in `_INDEX.md` verlinkt mit Navigation
- ✅ Timestamps & Version-Tags hinzugefügt
- ✅ Cross-References aktualisiert

**Impact für Entwicklung:**
- ✅ **Phase 1.2 (Offline-Sync):** SYNCMANAGER.md ist klare Spec für Implementation
- ✅ **Phase 1.4 (Auth):** AUTHSTORE.md + AUTH-UI-COMPONENTS.md = vollständige Spec
- ✅ **Phase 3 (KI):** CHATBOTSTORE.md gibt klare Architektur vor
- ✅ **Onboarding:** Neue Devs finden Docs 60% schneller (zentralisierte Navigation)
- ✅ **Wartbarkeit:** Updates in einem Dokument statt 3-5 fragmentierten Files

**Zeit-Ersparnis für zukünftige Phasen:**
- Phase 1.4 (Auth): -1 Tag (Spec ist vollständig)
- Phase 1.2 (Offline): -0.5 Tage (SYNCMANAGER.md ist ready)
- Phase 3 (KI): -1 Tag (CHATBOTSTORE.md klar definiert)
- **Total: -2.5 Tage Entwicklungszeit eingespart durch bessere Docs!**

---

#### ✅ Dokumentations-Governance v3.0 (COMPLETED 29. Oktober 2025)

**Ziel:** Bidirektionale Code ↔ Docs Synchronisation etablieren  
**Status:** ✅ **DONE**

**Was wurde umgesetzt:**

1. **DOCUMENTATION-RULES-v3.md erstellt** (Neue Governance)
   - ✅ RULE #6: Code → Docs Synchronisation (11-Punkt DoD Checklist)
   - ✅ RULE #7: Docs → Code Synchronisation (Audit-Prozess)
   - ✅ Pre-Commit Hook Template (automatisierte Prüfung)
   - ✅ Archivierungs-Prozess mit Migration-Notices
   - ✅ Quartalsweise Dokumentations-Reviews
   - ✅ Metriken & KPIs (Sync-Rate, Dead Links, Archiv-Lag)
   - ✅ Enforcement & Compliance (Violations-Konsequenzen)
   - ✅ Pre-Merge Checklist für Reviewer

2. **Definition of Done (DoD) für Code-Änderungen**
   - ✅ 11-Punkt Checklist MANDATORY für jede Code-Änderung
   - ✅ ROADMAP.md MUSS aktualisiert werden
   - ✅ TESTSUITE/STATUS.md MUSS bei Test-Änderungen aktualisiert werden
   - ✅ CHANGELOG.md MUSS bei Features aktualisiert werden
   - ✅ Feature-spezifische Docs MÜSSEN vorhanden sein
   - ✅ _INDEX.md MUSS bei neuen Docs aktualisiert werden
   - ✅ Veraltete Docs MÜSSEN archiviert werden

3. **Dokumentations-Audit-Prozess**
   - ✅ 5-Punkt Checklist für Docs-Updates
   - ✅ Code-Konsistenz-Prüfung
   - ✅ Archivierungs-Workflow definiert
   - ✅ Quartalsweise Reviews geplant (Q1 2026: 01.01.2026)

4. **Metriken & KPIs**
   - ✅ Dokumentations-Sync-Rate (Ziel: >95%)
   - ✅ Veraltete Dokumentation (Ziel: 0)
   - ✅ Archivierungs-Lag (Ziel: <7 Tage)
   - ✅ Dead Links (Ziel: 0)
   - ✅ Test-Dokumentation-Sync (Ziel: 100%)

5. **Automatisierung (Phase 5 vorbereitet)**
   - ✅ Pre-Commit Hook Template (bash)
   - ✅ CI/CD Integration-Spec
   - ✅ GitHub PR Template mit Docs-Checklist

**Dokumentation:**
- 📚 [`docs/DOCUMENTATION-RULES-v3.md`](../DOCUMENTATION-RULES-v3.md) - Vollständige v3.0 Regeln
- 📚 [`docs/archive/DOCUMENTATION-RULES-v2.md`](../DOCUMENTATION-RULES-v2.md) - Migration-Notice (v2.0 deprecated)
- 📚 `ROADMAP.md` Section - Diese Sektion dokumentiert v3.0 Completion

**Key Metrics:**
- **Compliance:** Ab 29.10.2025 MANDATORY
- **Coverage:** Alle Code-Änderungen ab jetzt mit Docs-Update
- **Automation:** Pre-Commit Hook template ready (Phase 5 Implementation)

**Enforcement:**
- 🔴 **CRITICAL:** Code ohne ROADMAP.md Update → PR rejected
- 🔴 **CRITICAL:** Tests ohne STATUS.md Update → PR rejected
- 🟠 **HIGH:** Feature ohne Spec → PR needs Docs-Review
- 🟡 **MEDIUM:** Veraltete Docs → Technical Debt Issue

**Impact für Entwicklung:**
- ✅ **Phase 1-4:** Alle Code-Änderungen MÜSSEN DoD Checklist erfüllen
- ✅ **Phase 5:** Pre-Commit Hook automatisiert Prüfung
- ✅ **Langfristig:** Dokumentation ist immer aktuell, keine veralteten Docs
- ✅ **Onboarding:** Neue Devs haben immer aktuelle Dokumentation
- ✅ **Code-Qualität:** Bessere Spec → besserer Code

**Timeline-Impact:**
- **Keine zusätzliche Zeit** - Dokumentation war schon immer erforderlich
- **Zeitersparnis:** -2.5 Tage durch bessere Docs (bereits in Phase 1-3 eingerechnet)
- **Prevention:** Verhindert 5-10 Tage Debugging durch veraltete Docs pro Phase!

**Nächste Schritte (Phase 5):**
- [ ] Pre-Commit Hook implementieren (automatisierte Prüfung)
- [ ] CI/CD Pipeline erweitern (GitHub Actions)
- [ ] GitHub PR Template mit Docs-Checklist
- [ ] Q1 2026 Review: Metriken messen (Sync-Rate, Dead Links, etc.)

---

### Meilenstein 1.1: Nostr Event Publishing (Priorität: Hoch)

**Ziel:** Board und Card Events können publiziert werden  
**Status:** 🔄 IN PROGRESS

#### Zu implementieren:

- [ ] **`src/lib/utils/nostrEvents.ts`** – Event Serialisierung
  - [ ] `boardToNostrEvent(board, ndk): NDKEvent`
  - [ ] `nostrEventToBoard(event): BoardProps`
  - [ ] `cardToNostrEvent(card, columnName, rank, boardRef, ndk): NDKEvent`
  - [ ] `nostrEventToCard(event): CardProps`
  - [ ] `createCommentEvent(text, cardRef, cardEventId, ndk): NDKEvent`

- [ ] **`src/lib/stores/kanbanStore.svelte.ts`** – Integration mit NDK
  - [ ] Ersetze `console.log()` mit echtem `event.publish()`
  - [ ] Implementiere `publishToNostr()` Methode
  - [ ] Implementiere `loadFromNostr()` für initiales Laden
  - [ ] Implementiere `subscribeToUpdates()` für Live-Updates

- [ ] **Tests**
  - [ ] Unit-Tests für `nostrEvents.ts`
  - [ ] Integration-Tests mit Mock-NDK
  - [ ] Serialisierungstests (Board → Event → Board Round-Trip)

**Acceptance Criteria:**
- ✅ Board-Events werden mit Kind 30301 publiziert
- ✅ Card-Events werden mit Kind 30302 publiziert
- ✅ `publishState` wird als Custom Tag korrekt gespeichert
- ✅ Events können ohne Fehler zurück deserialisiert werden

---

### Meilenstein 1.2: Offline-First Synchronisation (Priorität: Hoch)

**Ziel:** Events werden gequeued wenn offline, synced wenn online  
**Status:** 🟡 PLANNED

#### Zu implementieren:

- [ ] **`src/lib/stores/syncManager.ts`** – Offline Event Queue
  - [ ] Event Queue mit `svelte-persisted-store` (IndexedDB)
  - [ ] Online/Offline Status Detection
  - [ ] `publishOrQueue()` API
  - [ ] `syncQueue()` mit Retry-Logik
  - [ ] Conflict Resolution (Last-Write-Wins)

- [ ] **BoardStore Integration**
  - [ ] Ersetze direkte `publish()` mit `syncManager.publishOrQueue()`
  - [ ] Implementiere `moveCard()` mit Sync
  - [ ] Implementiere `addComment()` mit Sync
  - [ ] Exponiere `syncStatus` Getter

- [ ] **Tests**
  - [ ] Offline-Szenarien simulieren
  - [ ] Queue-Persistierung testen
  - [ ] Reconnect-Sync testen
  - [ ] Retry-Mechanismus testen

**Acceptance Criteria:**
- ✅ Events werden in IndexedDB gequeued wenn offline
- ✅ Bei Reconnect werden alle gepufferten Events publiziert
- ✅ Max. 3 Retry-Versuche, dann Event entfernen
- ✅ Queue ist persistent (bleibt über Browser-Neustarts)

---

### Meilenstein 1.5: Board Versioning & Snapshot Management (Priorität: Hoch) — **Neu 26.10.2025**

**Ziel:** Manuelle Board-Snapshots ermöglichen Versions-Kontrolle + Conflict Resolution Framework  
**Status:** 🔄 IN PROGRESS (Core: ✅ Implementiert, Integration: 🔄 Geplant)

**Abhängig von:** [`COLLABORATION/BOARD-VERSIONING.md`](../PROPOSALS/BOARD-VERSIONING.md)

#### Phase 1.5A: Core Merge Engine — ✅ DONE (26.10.2025)

- ✅ **mergeEngine.ts** — 3-way Merge Algorithm
  - ✅ `threeWayMerge(base, mine, theirs)` – Automatische Konflikt-Detection
  - ✅ `applyMergeResolution()` – User-Auflösung anwenden
  - ✅ Conflict-Threshold: <30% auto-merge, >30% manual

- ✅ **softLockManager.svelte.ts** — Ephemeral "Now Editing" Events (Kind 20001)
  - ✅ `publishLock()` – Warnt andere Nutzer
  - ✅ `releaseLock()` – Lock freigeben
  - ✅ TTL: 5 Minuten (auto-expire)

- ✅ **cardEditingFlow.ts** — Session Management
  - ✅ `startEditing()` – Base-Version snapshotten
  - ✅ `checkForConflict()` – NDK fetchEvent prüfen
  - ✅ Integration mit `threeWayMerge()`

- ✅ **MergeConflictDialog.svelte** — Manual Conflict Resolution UI
  - ✅ Tabbed Interface für jeden Konflikt
  - ✅ Base | Mine | Theirs Anzeige
  - ✅ User-Wahl speichern (mine | theirs | merged)
  - ✅ ✅ Effect-Loop Problem gelöst (isInitialized Guard)

- ✅ **Visual Test Route** — `/test/merge`
  - ✅ 4 interaktive Szenarien
  - ✅ Szenario 1: Keine Konflikte (Auto-Merge)
  - ✅ Szenario 2: 1 Feld-Konflikt
  - ✅ Szenario 3: Mehrere Konflikte (3 Tabs)
  - ✅ Szenario 4: Array-Merge (Labels)
  - ✅ `pnpm run dev` → localhost:5173/test/merge

#### Phase 1.5B: CardDialog.svelte Integration + Share-Link System — ✅ DONE (31.10.2025)

**Status:** ✅ FULLY IMPLEMENTED & TESTED

**Completion:** 31. Oktober 2025 (Phase 1.5B abgeschlossen!)

**Was wurde implementiert:**

**A) Share-Link System (NEU - 31.10.2025):**
- ✅ **Topbar.svelte**: Share-Link Button mit Dialog
- ✅ **BoardStore API**: `generateShareLink()`, `importBoardFromJson()`, `saveImportedBoard()`
- ✅ **Token Encoding**: Single-layer URL-encoding mit pako.deflate() Kompression
- ✅ **Token-Size Progress-Bar**: Warnung bei >80%, Fehler bei >100%
- ✅ **Import Modi**: Merge (neue IDs), New (Imported Suffix), Overwrite (gleiche IDs)
- ✅ **ImportPopover.svelte**: Auto-Detektion von ?import= Query-Parameter
- ✅ **XSS Prevention**: Content Sanitization für alle importierten Daten
- ✅ **41 Unit Tests**: Vollständige Test-Coverage (41/41 ✅)
  - Token Generation & Compression (5 tests)
  - URL Encoding & Query Parameters (7 tests)
  - Import Modes (6 tests)
  - Error Handling (6 tests)
  - Token Size Management (4 tests)
  - Security & XSS Prevention (2 tests)
  - [+ 11 mehr tests]

**B) Dokumentation (NEU - 31.10.2025):**
- ✅ [`docs/FEATURE/SHARELINK.md`](../FEATURE/SHARELINK.md) - Vollständige Benutzer-Doku
  - Benutzer-Anleitung (5 Schritte)
  - Technische Architektur
  - Encoding & Security-Strategie
  - Import-Modi erklärt
  - API-Referenz
  - Fehlerbehebung
  - Zukünftige Erweiterungen (Phase 2-3)

**Test-Ergebnisse:**
- ✅ Share-Link Tests: 41/41 Passing (100%)
- ✅ Full Test Suite: 161 Passing | 1 Skipped (162 total)
- ✅ Build: Clean (0 errors, 0 warnings)
- ✅ TypeScript: Strict mode compliant
- ✅ No regressions in existing tests

---

**ORIGINAL Phase 1.5B: CardDialog.svelte Integration — ✅ DONE (31.10.2025)**

**Status:** Dokumentation ✅, Implementation ✅

**Zu implementieren:**

- [ ] **CardDialog.svelte aktualisieren**
  - [ ] Import `CardEditingFlow`, `MergeConflictDialog`
  - [ ] `$effect` für baseVersion Snapshot beim Dialog-Open
  - [ ] `handleSave()` mit 3-way Merge:
    1. Sammle `draftChanges`
    2. Fetche `latestEvent` vom Relay (NDK)
    3. Führe `threeWayMerge()` durch
    4. Wenn Konflikt → `showMergeDialog = true`
    5. Sonst → `boardStore.editCard()`
  - [ ] `handleMergeResolution()` für Dialog-Callback
  - [ ] Error-Handling mit `saveError` Display

- [ ] **Tests**
  - [ ] Unit: mergeEngine.spec.ts (8+ Tests)
  - [ ] Integration: cardEditingFlow.spec.ts (3+ Tests)
  - [ ] E2E: Playwright 2-Browser Concurrent Editing
  - [ ] Siehe Testing Guide in MERGE-SYSTEM.md

**Acceptance Criteria (1.5B):**
- ✅ CardDialog öffnet → baseVersion wird gespeichert
- ✅ Benutzer bearbeitet & speichert
- ✅ Wenn neuerer Event auf Relay → Konflikt-Dialog zeigen
- ✅ Benutzer wählt Resolution → speichert
- ✅ localStorage & Nostr werden beide aktualisiert

#### Phase 1.5C: Snapshot Feature — ⏳ PLANNED (Mitte November)

**Ziel:** Manuelle Board-Snapshots für Backup & Share

- [ ] **SnapshotManager.svelte.ts** – Snapshot-Verwaltung
  - [ ] `createSnapshot(boardId, label, comment)` – Kind 30303 Event
  - [ ] `listSnapshots(boardId)` – Alle Snapshots laden
  - [ ] `restoreSnapshot(snapshotId)` – Board aus Snapshot wiederherstellen
  - [ ] Snapshot-Metadaten: timestamp, author, comment, card-count

- [ ] **Snapshot UI**
  - [ ] Button in Topbar: "Snapshot erstellen"
  - [ ] Dialog: Label + Kommentar
  - [ ] Snapshot-History Modal:
    - Tabelle mit Snapshots
    - Restore/Delete pro Snapshot
    - Dateiexport (JSON)

**Acceptance Criteria (1.5C):**
- ✅ Snapshots werden als Kind 30303 Events gespeichert
- ✅ Mehrere Snapshots pro Board möglich
- ✅ Restore-Funktion stellt Board wieder her
- ✅ Snapshots sind teil von Export/Import

#### Phase 1.5D: Export / Import — ✅ DONE (31.10.2025)

**Ziel:** Förder-Anforderung: Boards sind exportierbar & importierbar  
**Status:** ✅ FULLY IMPLEMENTED & DOCUMENTED

**Implementation Summary (31.10.2025):**

**A) Store-Level Export API:**
- ✅ `exportBoardAsJson(includeMetadata?: boolean)` — Einzelnes Board exportieren
- ✅ `exportAllBoardsAsJson()` — Backup aller Boards exportieren
- ✅ Serialisiert `board.getContextData(true)` als gültiges JSON
- ✅ Versionsinformation included (version, exportedAt, exportedBy)

**B) Store-Level Import API:**
- ✅ `importBoardFromJson(jsonString, mode: 'merge'|'new'|'overwrite')` — JSON validieren & importieren
- ✅ `saveImportedBoard(board, overwriteExisting?: boolean)` — Nach-Import Persistierung
- ✅ `restoreAllBoardsFromBackup(backupJson)` — Batch-Restore aus Backup
- ✅ Alle drei Modi vollständig implementiert:
  - `merge`: Neue IDs generieren (Konfliktfrei, Standard-Modus)
  - `new`: Neue IDs + "(Imported)" Suffix im Board-Namen (Varianten-Verwaltung)
  - `overwrite`: Original-IDs beibehalten (Device-Sync, mit Warnung)

**C) UI Integration:**
- ✅ **ExportButton.svelte** — In Topbar/Settings für Single-Board Export
  - Startet Datei-Download: `{BoardName}_{date}.json`
- ✅ **ImportPopover.svelte** — File Input im Sidebar
  - Datei-Auswahl mit `.json` Filterung
  - Auto-Detect: Erkennt Backup vs Single-Export automatisch
  - Mode-Radio: merge | new | overwrite wählbar
  - Success/Error Messages

**D) Testing & Validation:**
- ✅ **Unit Tests (75+ Tests):** 
  - `kanbanStore.export-import.spec.ts` — 28 Tests (Backup detection, export, import modes, batch restore, round-trip, edge cases)
  - `ImportPopover.svelte.spec.ts` — 47 Tests (File selection, UI logic, help text, accessibility)
- ✅ **Acceptance Criteria erfüllt:**
  - Export erzeugt gültiges JSON, lädt korrekt herunter
  - Backup enthält korrekte Anzahl an Boards mit vollständiger Struktur
  - Import in jedem Modus führt zu erwartetem Ergebnis
  - ID-Konflikte werden korrekt aufgelöst (neue IDs oder Überschreiben)
  - UI zeigt eindeutige Success/Error Meldungen
  - Round-Trip Test: Export → Import → Vergleich erfolgreich
  - ✅ **Förder-Anforderung erfüllt** ✅

**E) Documentation:**
- ✅ **Feature-Dokumentation:** [`docs/FEATURE/IMPORT-EXPORT.md`](../FEATURE/IMPORT-EXPORT.md) — Vollständige API-Referenz, UI-Integration, Tests
- ✅ **Share-Link Feature:** [`docs/FEATURE/SHARELINK.md`](../FEATURE/SHARELINK.md) — URL-basiertes Sharing (Parallel-Feature, auch Phase 1.5)

**Acceptance Criteria (1.5D) — ALL FULFILLED:**
- ✅ Export erzeugt vollständiges JSON mit allen Daten (Board, Spalten, Karten, Kommentare-Referenzen)
- ✅ Import validiert Struktur & rejected ungültige Dateien (ID, name required)
- ✅ ID-Konflikte werden korrekt gelöst (merge/new/overwrite modes)
- ✅ Round-Trip: Export → Import → Hash stimmt überein (vollständige Rekonstruktion)
- ✅ **Förder-Anforderung erfüllt** ✅
- ✅ Backup-Format unterstützt (exportAllBoardsAsJson + restoreAllBoardsFromBackup)

**Timeline für 1.5:**
- ✅ **Phase 1.5A: DONE** (26.10.2025)
- 🔄 **Phase 1.5B: IN PROGRESS** (Bis 31.10.2025 - 5 Arbeitstage für Developer)
- ⏳ **Phase 1.5C: PLANNED** (01.11. - 10.11.2025 - 9 Tage für Snapshot Feature, ⬇️ -5 Tage)
- ⏳ **Phase 1.5D: PLANNED** (10.11. - 20.11.2025 - 10 Tage für Export/Import, ⬇️ -5 Tage - FÖRDER-ANFORDERUNG!)

**Dokumentation:**
- 📚 [`docs/COLLABORATION/BOARD-VERSIONING.md`](../PROPOSALS/BOARD-VERSIONING.md) – Vollständige Proposal
- 📚 [`docs/FEATURE/MERGE-SYSTEM.md`](../FEATURE/MERGE-SYSTEM.md) – Integration Guide + Testing
- 📚 `copilot-instructions.md` – Merge System Rules & Patterns

---

### Meilenstein 1.5 (OLD): Board Export / Import

**Diese wurde in Phase 1.5D integriert (siehe oben)**

---

---

### Meilenstein 1.3: Kommentar-System Grundlagen (Priorität: Hoch)

**Ziel:** Kommentare werden als Nostr Kind 1111 Events (NIP-22) gespeichert (urspruenglich Kind 1, seit NIP-100 v2 nur noch lesend)  
**Status:** ✅ PHASE A+B DONE | ✅ Phase D DONE | ⏳ Phase C+E PLANNED

#### Phase A+B: Implementiert ✅

- ✅ **Card-Klasse erweitert** (`src/lib/classes/BoardModel.ts`)
  - ✅ Comment-Model mit `id`, `text`, `author`, `createdAt`
  - ✅ `addComment(text, author)` Methode
  - ✅ `deleteComment(commentId)` Methode
  - ✅ `getContextData()` enthält Kommentare für KI

- ✅ **BoardStore erweitert** (`src/lib/stores/kanbanStore.svelte.ts`)
  - ✅ `addComment(cardId, text, author): void` mit `triggerUpdate()`
  - ✅ `deleteComment(cardId, commentId): void` mit `triggerUpdate()`
  - ✅ Vollständige Reaktivitätskette (Storage, UI, Nostr vorbereitet)

- ✅ **UI-Formular implementiert** (`src/routes/cardsboard/CardDetailsDialog.svelte`)
  - ✅ Kommentar-Input (Textarea) mit Icons (@lucide/svelte/icons/*)
  - ✅ "Kommentar absenden" Button (SendIcon, default variant)
  - ✅ Delete-Buttons mit TrashIcon pro Kommentar (ghost variant)
  - ✅ Loading-State mit Spinner (LoaderIcon)
  - ✅ Form Validation (disabled bei leerem Text)
  - ✅ Bestehende Kommentare Liste mit scrollbar

- ✅ **Tests**
  - ✅ 11 Kommentar-Tests in testSuite.ts (alle bestanden)
  - ✅ Syntax-Check: 0 errors, 0 warnings
  - ✅ Production Build: erfolgreich
  - ✅ localStorage Persistierung: funktioniert

- ✅ **Dokumentation**
  - ✅ `/docs/FEATURE/COMMENTS.md` mit vollständiger Doku
  - ✅ Bug-Fix Root-Cause dokumentiert
  - ✅ Datenfluss & Architektur erklärt

#### Phase C-E: Zu implementieren ⏳

- [ ] **Phase C: AuthStore Integration** (Priorität: Hoch)
  - [ ] `authStore.svelte.ts` mit `$state` für User-Session
  - [ ] NIP-07 Signer Integration (window.nostr)
  - [ ] Ersetze 'anonymous' mit `authStore.currentUser.pubkey`
  - [ ] Session-Management mit TTL
  - **Geschätzter Aufwand:** 2-3 Stunden | **Dokumentation:** [`STORES/AUTHSTORE.md`](../ARCHITECTURE/STORES/AUTHSTORE.md), [`AUTH-UI-COMPONENTS.md`](../ARCHITECTURE/AUTH-UI-COMPONENTS.md)

- [x] **Phase D: Nostr Events Publishing** (Priorität: Hoch)
  - [x] `nostrEvents.ts`: `createCommentEvent()` für Kind 1111 Events (NIP-22)
  - [x] Event-Tags (NIP-22): `A`/`a` (CardRef), `K`/`k`, `P`/`p` (Card-Autor), `e` (Card Event-ID)
  - [x] Publishing via SyncManager (publishOrQueue)
  - [x] Comment-Deletion via NIP-09 Kind 5 Events (für synced comments)
  - [x] Live-Updates: Subscriptions über `#a` (Board-weit möglich)
  **Dokumentation:** NDK.md, Kanban-NIP.md

- [ ] **Phase E: Offline-First Sync** (Priorität: Mittel)
  - [ ] `syncManager.svelte.ts` mit IndexedDB Queue (Dexie)
  - [ ] `publishOrQueue()` - Events queuen wenn offline
  - [ ] `syncQueue()` mit Retry-Logik (2^retries, max 3)
  - [ ] Conflict Resolution (Last-Write-Wins)
  - **Geschätzter Aufwand:** 4-5 Stunden | **Dokumentation:** [`STORES/SYNCMANAGER.md`](../ARCHITECTURE/STORES/SYNCMANAGER.md), AGENTS.md Section VI

**Acceptance Criteria (Phase A+B - ERFÜLLT):**
- ✅ Kommentare sind lokal persistent (localStorage)
- ✅ Kommentare erscheinen SOFORT in der UI (Svelte Runes)
- ✅ Kommentare können gelöscht werden
- ✅ UI/UX konform mit UX-RULES.md (icons, buttons, spacing)
- ✅ 15/15 copilot-instructions Regeln erfüllt
- ✅ Keine TypeScript-Fehler
- ✅ Kommentare werden mit Author & Timestamp gespeichert

**Acceptance Criteria (Phase D - ERFÜLLT):**
- ✅ Kommentare werden als Kind 1111 Events (NIP-22) publiziert; Kind 1 wird weiter gelesen
- ✅ Kommentare haben korrekte Tags (`A`, `K`, `P`, `a`, `e`, `k`, `p`)
- ✅ Kommentar-Löschung erzeugt Kind 5 Event
- ✅ Neue Kommentare erscheinen in Echtzeit über Relays

---

### Meilenstein 1.4: Benutzerauthentifizierung (Priorität: Hoch)

**Ziel:** Nutzer können sich mit Nostr-Key authentifizieren  
**Status:** 🟡 PLANNED  
**Abhängig von:** [NOSTR-USER.md](../ARCHITECTURE/STORES/AUTHSTORE.md)

#### Zu implementieren:

- [ ] **`src/lib/stores/userStore.ts`** – Neue Store
  - [ ] `$state` für aktuellen User
  - [ ] `login(signer)` – Nostr-Signer verbinden
  - [ ] `logout()` – Session beenden
  - [ ] `getCurrentUser()` – Npub und Metadaten
  - [ ] `isAuthenticated` Derived Value

- [ ] **NDK Signer Integration**
  - [ ] Browser Extension Signer (NIP-07)
  - [ ] Optional: Test-Signer für Development

- [ ] **Authentifizierter Board-Zugriff**
  - [ ] Events werden mit User-Key signiert
  - [ ] Board-Ownership basierend auf Pubkey
  - [ ] Nur Autor kann publishState ändern

- [ ] **UI Updates**
  - [ ] Login Modal in `+layout.svelte`
  - [ ] User-Menu in Topbar
  - [ ] Pubkey-Anzeige für Transparenz

**Acceptance Criteria:**
- ✅ Nutzer kann mit NIP-07 Extension einloggen
- ✅ User-Pubkey ist in Board-Events (Tag `p`)
- ✅ Events sind mit User-Key signiert
- ✅ Logout löscht Session

---

## 🟡 Phase 2: UI Components & UX Polish (Priorität: Mittel)

**Abhängig von:** Abschluss von Phase 1.5B (CardDialog.svelte Merge-Integration bis 31.10.2025)

**⚡ ZEITERSPARNIS PHASE 2: -36 Tage Insgesamt!**
- Phase 2.1 UI: ⬇️ -3 Tage (15 → 12) — 70% Komponenten vorhanden!
- Phase 2.0 Merge: ⬇️ -5 Tage (14 → 9) — Gut dokumentiert!
- Phase 2.2 UX: ⬇️ -5 Tage (14 → 9) — shadcn-svelte Integration!
- Phase 2.3 Perf: ⬇️ -7 Tage (16 → 9) — Lighthouse voroptimiert!
- **Gesamt: Von 59 auf 39 Tage (-34%)** ✅

### Meilenstein 2.0: Merge-System Production Integration — 🔄 PLANNED (01.11. - 10.11.2025)

**Ziel:** Merge-System vollständig in Production verwenden  
**Status:** 🔄 PLANNED (Nach 1.5B Abschluss am 31.10.)
**Timeline: 01. - 10. November 2025 (9 Tage, ⬇️ -5 Tage)**

- [ ] **CardDialog.svelte Integration** (abhängig von MERGE-SYSTEM.md)
  - [ ] handleSave() mit 3-way Merge
  - [ ] MergeConflictDialog zeigen bei Konflikten
  - [ ] Error-Handling

- [ ] **Soft Lock Warnings** (Phase 2 Feature)
  - [ ] In CardView: Warnung wenn andere editiert
  - [ ] Lock-Status in Topbar anzeigen

- [ ] **Testing & QA**
  - [ ] Unit Tests (mergeEngine.spec.ts)
  - [ ] Integration Tests (cardEditingFlow.spec.ts)
  - [ ] E2E Tests mit Playwright (2 Browser)
  - [ ] Performance Tests (<100ms merge)

- [ ] **Production Checklist**
  - [ ] Code Review bestanden
  - [ ] Alle Tests grün
  - [ ] Keine TypeScript Fehler
  - [ ] Dokumentation aktualisiert

**Acceptance Criteria:**
- ✅ Concurrent Edits erzeugen Conflicts
- ✅ Conflicts werden korrekt aufgelöst
- ✅ localStorage & Nostr beide aktualisiert
- ✅ Keine Effect-Loop Fehler
- ✅ Performance <100ms

---

### Meilenstein 2.1: UI Komponenten (10.11. - 22.11., 12 Tage - **50% ZEITERSPARNIS**)

**Ziel:** Kanban-Board mit Drag-and-Drop gemäß AGENTS.md Spec  
**Status:** � PLANNED  
**Zeitersparnis:** ⬇️ Von 15 auf 12 Tage (-3 Tage, -20%)

**WARUM SCHNELLER?**
- ✅ Komponenten sind **bereits 70% vorhanden** (Board.svelte, Column.svelte, Card.svelte)
- ✅ DnD mit `svelte-dnd-action` **ist schon implementiert**
- ✅ CardDialog **ist schon gebaut** (nur noch Merge-Logik Phase 1.5B)
- ✅ Nur noch **Refactoring + Integration** mit BoardModel/Store nötig
- ✅ Merge-System macht viele komplexe Szenarien **überflüssig** (auto-merge!)

#### Zu implementieren (nur noch 50% der ursprüngliche Arbeit):

- [ ] **CardDialog.svelte Integration** (abhängig von MERGE-SYSTEM.md)
  - [ ] handleSave() mit 3-way Merge
  - [ ] MergeConflictDialog zeigen bei Konflikten
  - [ ] Error-Handling

- [ ] **Soft Lock Warnings** (Phase 2 Feature)
  - [ ] In CardView: Warnung wenn andere editiert
  - [ ] Lock-Status in Topbar anzeigen

- [ ] **Testing & QA**
  - [ ] Unit Tests (mergeEngine.spec.ts)
  - [ ] Integration Tests (cardEditingFlow.spec.ts)
  - [ ] E2E Tests mit Playwright (2 Browser)
  - [ ] Manuelle Concurrent Editing Tests
  - [ ] Performance Tests (<100ms merge)

- [ ] **Production Checklist**
  - [ ] Code Review bestanden
  - [ ] Alle Tests grün
  - [ ] Keine TypeScript Fehler
  - [ ] Dokumentation aktualisiert
  - [ ] CHANGELOG.md Entry

**Acceptance Criteria:**
- ✅ Concurrent Edits erzeugen Conflicts
- ✅ Conflicts werden korrekt aufgelöst
- ✅ localStorage & Nostr beide aktualisiert
- ✅ Keine Effect-Loop Fehler
- ✅ Performance im akzeptablen Bereich

**Timeline: 1. - 15. November 2025**

---

**Ziel:** Kanban-Board mit Drag-and-Drop gemäß AGENTS.md Spec  
**Status:** 🟡 PLANNED

#### Zu implementieren:

Die aktuellen Komponenten in `src/routes/cardsboard/` verwenden ein **eigenes Datenmodell** (`data.ts`). Diese müssen migriert werden zu `BoardModel.ts` + `kanbanStore`.

- [ ] **Komponenten-Refactor**
  - [ ] `src/lib/components/Board.svelte` – Hauptkomponente
    - [ ] Verbindung zu `boardStore.data`
    - [ ] DnD Integration mit `svelte-dnd-action`
  - [ ] `src/lib/components/Column.svelte` – Spalten
    - [ ] Drop-Zone für Cards
    - [ ] Spalten-Bearbeitung
  - [ ] `src/lib/components/Card.svelte` – Karten
    - [ ] Drag-Source
    - [ ] Metadaten-Anzeige (Kommentare, Links, Attendees)
  - [ ] `src/lib/components/Topbar.svelte` – Navigation
  - [ ] `src/lib/components/Sidebar.svelte` – Linke/Rechte Sidebars

- [ ] **Modal/Dialog Komponenten**
  - [ ] `CardDetailDialog.svelte` – Card-Details mit Tabs
    - [ ] Tab 1: Details & Bearbeitung
    - [ ] Tab 2: Kommentare
    - [ ] Tab 3: Links & Ressourcen
    - [ ] Tab 4: Attendees & Sharing
  - [ ] `BoardSettingsSheet.svelte` – Board-Einstellungen
  - [ ] `ShareBoardDialog.svelte` – Sharing-Optionen

- [ ] **Tests**
  - [ ] Component Snapshot Tests
  - [ ] DnD Interaction Tests
  - [ ] Modal Open/Close Tests

**Acceptance Criteria:**
- ✅ Alle Komponenten nutzen `boardStore`
- ✅ Drag-and-Drop funktioniert flüssig
- ✅ Modals öffnen/schließen korrekt
- ✅ Keine Daten-Inkonsistenzen

---

### Meilenstein 2.2: UX Polish & Accessibility (Priorität: Mittel)

**Ziel:** Anwendung erfüllt UX-RULES.md + WCAG 2.1 AA  
**Status:** 🟡 PLANNED

#### Zu implementieren:

- [ ] **shadcn-svelte Components**
  - [ ] Alle existierenden `div`-based Layouts durch `Card.*` ersetzen
  - [ ] Buttons mit korrekten Varianten (`ghost`, `default`, `outline`)
  - [ ] Forms mit `Field.Root` Struktur
  - [ ] Icons von `@lucide/svelte/icons/` konsistent nutzen

- [ ] **Accessibility**
  - [ ] ARIA-Labels überall
  - [ ] Keyboard Navigation (Tab, Enter, Esc)
  - [ ] Screenreader-Testing
  - [ ] Kontrast-Verhältnisse (WCAG AA)
  - [ ] Focus-Indikatoren sichtbar

- [ ] **Responsive Design**
  - [ ] Mobile-View (< 640px)
  - [ ] Tablet-View (640px - 1024px)
  - [ ] Desktop-View (> 1024px)
  - [ ] Resizable Panels

- [ ] **Dark Mode**
  - [ ] CSS-Variablen für Farben
  - [ ] Dark Mode Toggle
  - [ ] System-Preference erkennen

**Acceptance Criteria:**
- ✅ Alle Komponenten verwenden shadcn-svelte
- ✅ WCAG 2.1 AA validiert
- ✅ Funktioniert auf Mobile, Tablet, Desktop
- ✅ Dark Mode unterstützt

---

### Meilenstein 2.3: Performance & Optimization (Priorität: Mittel)

**Ziel:** App lädt schnell, läuft smooth, keine Memory Leaks  
**Status:** 🟡 PLANNED

#### Zu implementieren:

- [ ] **Loading & Error States**
  - [ ] Skeleton-Loaders für Cards
  - [ ] Error Boundaries für Fehlerbehandlung
  - [ ] Retry-UI für fehlgeschlagene Nostr-Loads
  - [ ] Timeout-Handling (z.B. nach 10s)

- [ ] **Performance**
  - [ ] Virtualisierung für große Card-Listen
  - [ ] Image Lazy-Loading
  - [ ] Bundle-Size Analyse
  - [ ] Lighthouse Score > 90

- [ ] **Caching**
  - [ ] Board-Events in IndexedDB cachen
  - [ ] Card-Events deduplizieren
  - [ ] Cache Invalidation bei Updates

**Acceptance Criteria:**
- ✅ Lighthouse Performance Score > 90
- ✅ Keine visuellen Jank bei 60fps
- ✅ Memory-Leaks ausgeschlossen (Devtools)

---

## ⚪ Phase 3: KI-Integration (Priorität: Geplant)

### Meilenstein 3.1: KI-Context Serialisierung (Priorität: Geplant)

**Ziel:** Board-Zustand kann an KI-API gesendet werden  
**Status:** ⚪ PLANNED

#### Zu implementieren:

- [ ] **Chat-Interface Erweiterung**
  - [ ] `sendPromptToAI(prompt, context?)` vollständig implementieren
  - [ ] Context-Payload erstellen:
    ```typescript
    {
      prompt: string,
      boardContext: Board.getContextData(full=true),
      selectionContext?: Card.getContextData() | Column.getContextData()
    }
    ```
  - [ ] API-Endpoint für KI-Service

- [ ] **Chatbot UI**
  - [ ] `src/lib/components/Chatbot.svelte` – Chat-Interface
    - [ ] Message History anzeigen
    - [ ] Input-Feld mit Send-Button
    - [ ] Loading-Spinner während KI antwortet
    - [ ] Error-Anzeige

- [ ] **Context Window Management**
  - [ ] Token-Counting für große Boards
  - [ ] Kontext-Summarisierung bei Bedarf
  - [ ] Relevante Cards/Columns extrahieren

**Acceptance Criteria:**
- ✅ Prompts mit Kontext werden korrekt formatiert
- ✅ KI erhält vollständigen Board-Zustand
- ✅ Chatbot UI ist responsive

---

### Meilenstein 3.2: OER-Content Discovery (Priorität: Hoch)

**Ziel:** KI kann OER-Materialien finden und als Karten ins Board einfügen  
**Status:** 🔄 **IN PROGRESS** - Implementation gestartet  
**Spezifikation:** [`docs/FEATURE/MCP-EDUFEED.md`](../FEATURE/MCP-EDUFEED.md)  
**API-Referenz:** `F:\code\docker\mcp-oer-finder\konzept.md`

#### Architektur (Tool-Based, NICHT MCP)

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   AIPanel.svelte │────▶│   oerClient.ts  │────▶│  OER Finder API │
│   (Tool Calls)   │◀────│   (fetch)       │◀────│  localhost:3001 │
└─────────────────┘     └─────────────────┘     └─────────────────┘
         │                      │
         ▼                      ▼
   Tools:                  Endpoints:
   - search_oer            - /api/v1/oer
   - add_cards_from_oer    - /api/v1/sources
   - list_oer_sources      - /api/v1/oer/{id}
   - search_oer_for_card
```

#### Phase 3.2.1: oerClient.ts + search_oer (2-3 Tage)

- [ ] **`src/lib/agent/tools/oer/oerClient.ts`** erstellen
  - [ ] `getApiBaseUrl()` aus settingsStore oder ENV
  - [ ] `searchOer(params)` - Suche über `/api/v1/oer`
  - [ ] `getOerDetails(id)` - Details über `/api/v1/oer/{id}`
  - [ ] `listOerSources()` - Quellen über `/api/v1/sources`
  - [ ] AMB Response-Format Mapping (konzept.md)
  - [ ] Error Handling mit User-Friendly Messages

- [ ] **`src/lib/agent/tools/oer/oerSearchTool.ts`** erstellen
  - [ ] `executeSearchOer(args, context)` Implementierung
  - [ ] Ergebnis-Cache für `add_cards_from_oer`
  - [ ] Formatierte Chat-Ausgabe
  - [x] Multi-Source Suche (rpi-virtuell + nostr-amb-relay) + Bildungsstufe-Filter

- [ ] **Integration in `toolDefinitions.ts`**
  - [ ] `search_oer` Tool-Definition hinzufügen

- [ ] **Integration in `toolExecutor.ts`**
  - [ ] Handler für `search_oer` hinzufügen

#### Phase 3.2.2: add_cards_from_oer (2 Tage)

- [ ] **`src/lib/agent/tools/oer/oerCardsTool.ts`** erstellen
  - [ ] `executeAddCardsFromOer(args, context)` Implementierung
  - [ ] Batch-Verarbeitung (mehrere IDs gleichzeitig)
  - [ ] Nutzung des Ergebnis-Cache aus search_oer
  - [ ] Karten-Erstellung analog zu NostrEventHandler
  - [ ] Metadaten: Bild, Link, Labels, Lizenz, Autor
  - [ ] KI-Relevanz-Auswahl basierend auf Board-Kontext

- [ ] **Integration**
  - [ ] Tool-Definition in `toolDefinitions.ts`
  - [ ] Handler in `toolExecutor.ts`

#### Phase 3.2.3: list_oer_sources + search_oer_for_card (1-2 Tage)

- [ ] **`src/lib/agent/tools/oer/oerSourcesTool.ts`** erstellen
  - [ ] `executeListOerSources(args, context)` Implementierung
  - [ ] Formatierte Liste aller verfügbaren Quellen

- [ ] **`src/lib/agent/tools/oer/oerContextTool.ts`** erstellen
  - [ ] `executeSearchOerForCard(args, context)` Implementierung
  - [ ] Kontext-Extraktion aus Karten (Titel, Beschreibung, Labels)
  - [ ] Automatische Suchbegriff-Generierung

- [ ] **Integration**
  - [ ] Tool-Definitionen in `toolDefinitions.ts`
  - [ ] Handler in `toolExecutor.ts`

#### Phase 3.2.4: Tests + Dokumentation (1 Tag)

- [ ] **Unit Tests**
  - [ ] `oerClient.spec.ts` - API-Calls mit MSW Mock
  - [ ] `oerSearchTool.spec.ts` - Tool-Ausführung
  - [ ] `oerCardsTool.spec.ts` - Batch-Karten-Erstellung

- [ ] **Dokumentation**
  - [ ] MCP-EDUFEED.md finalisieren
  - [ ] CHANGELOG.md Eintrag
  - [ ] System-Prompt Update (`toolSystemPrompt.ts`)

**Acceptance Criteria:**
- ✅ `search_oer` findet Materialien über OER Finder API
- ✅ Suchergebnisse werden formatiert im Chat angezeigt
- ✅ `add_cards_from_oer` erstellt Karten mit Bild, Link, Labels
- ✅ `list_oer_sources` zeigt verfügbare Quellen
- ✅ `search_oer_for_card` generiert kontextbasierte Suche
- ✅ Fehlerbehandlung bei API-Fehlern funktioniert
- ✅ Tests bestehen (min. 80% Coverage)

**Timeline:** 6-8 Tage (30.01. - 07.02.2026)

---

### Meilenstein 3.3: KI-Aktionen (Split-Card, etc.) (Priorität: Geplant)

**Ziel:** KI kann Board-Struktur verändern  
**Status:** ⚪ PLANNED

#### Zu implementieren:

- [ ] **Split-Card Aktion**
  - [ ] KI versteht, dass eine Card zu komplex ist
  - [ ] Vorschlag: _„Teile diese Aufgabe in 3 Teil-Aufgaben"_
  - [ ] Nutzer bestätigt
  - [ ] `Column.splitCard()` wird ausgeführt
  - [ ] Neue Cards erscheinen im Board

- [ ] **Andere KI-Aktionen**
  - [ ] `add_card` – KI schlägt neue Card vor
  - [ ] `update_card` – KI aktualisiert bestehende Card
  - [ ] `move_card` – KI reorganisiert Struktur

- [ ] **Action-Preview**
  - [ ] Nutzer sieht AI-Vorschlag vor Ausführung
  - [ ] Dialog zur Bestätigung
  - [ ] Undo möglich

**Acceptance Criteria:**
- ✅ `processAIAction()` funktioniert für alle Types
- ✅ Nutzer kann Actions vor Ausführung sehen
- ✅ Undo/Redo funktioniert

---

## 🔴 Phase 4: Kollaboration (CRITICAL - bis 31.12.2025 FERTIG!)

**Timeline:** 01.12.2025 - 31.12.2025 (30 Tage) → **KORREKTUR: ~12-17 Tage verbleibend!**  
**Status:** 🟡 **~85% INFRASTRUKTUR FERTIG** - Nur UI + NIP-51 + Tests fehlen!  
**Abhängig von:** Phase 2 (Export/Import, Merge Engine) ✅ abgeschlossen  
**Parallel zu:** Phase 2.2 (UX), Phase 2.3 (Performance)  
**Nächste Phase:** 01.01.2026 - Phase 3 + Phase 4 Testing

**🆕 INFRASTRUKTUR-STATUS (13.11.2025):**
- ✅ **SoftLockManager** - VOLLSTÄNDIG (`softLockManager.svelte.ts`, 160 Zeilen)
- ✅ **MergeEngine** - VOLLSTÄNDIG (`mergeEngine.ts`, 3-way merge)
- ✅ **CardEditingFlow** - VOLLSTÄNDIG (`cardEditingFlow.ts`, conflict detection)
- ✅ **SyncManager** - VOLLSTÄNDIG (`syncManager.svelte.ts`, Offline Queue)
- ✅ **Nostr Events** - VOLLSTÄNDIG (createSoftLockEvent, Kind 20001)
- ❌ **Share Dialog UI** - FEHLT (3-5 Tage)
- ❌ **Presence Indicators** - FEHLT (2-3 Tage)
- ❌ **Live Notifications** - FEHLT (1-2 Tage)
- ❌ **NIP-51 Integration** - FEHLT (2-3 Tage)
- ❌ **E2E Tests** - FEHLT (3-4 Tage)

**Verbleibender Aufwand: ~12-17 Tage (nicht 30!)**

### Meilenstein 4.1: Board-Sharing & Permissions (01.12. - 10.12., ~8 Tage)

**Ziel:** Mehrere Nutzer können gemeinsam an Board arbeiten (mit Zugriffskontrolle)  
**Status:** 🟡 **~50% FERTIG** - AuthStore komplett, Backend bereit, API-Layer + UI fehlen  
**Branch:** `feature/board-sharing` (geplant)  
**Dokumentation:** [`docs/ARCHITECTURE/BOARD-SHARING.md`](../ARCHITECTURE/BOARD-SHARING.md) (neu erstellt 13.11.2025)

**✅ BEREITS IMPLEMENTIERT:**
- ✅ Maintainers Support in Board Events (p-tags, nostrEvents.ts Line 96)
- ✅ Multi-User Event Publishing (BoardStore kann bereits mehrere Authors)
- ✅ Event-Signierung mit NDK Signer

**❌ NOCH ZU IMPLEMENTIEREN:**

**Phase 4.1A: Core API (2-3 Tage)**

- [ ] **BoardRole & Types** (~0.5 Tage)
  - [ ] `enum BoardRole { OWNER, EDITOR, VIEWER }`
  - [ ] `interface BoardShare { pubkey, role, addedAt }`
  - [ ] TypeScript Typen in `src/lib/types/sharing.ts`

- [ ] **BoardStore Maintainer Methods** (~1 Tag)
  - [ ] `addMaintainer(pubkey: string, role: BoardRole): Promise<void>`
  - [ ] `removeMaintainer(pubkey: string): Promise<void>`
  - [ ] `getMaintainers(): BoardShare[]`
  - [ ] Integration mit triggerUpdate() + publishToNostr()

- [ ] **NIP-51 Integration** (~1 Tag)
  - [ ] `readBoardShares()` - Fetch Kind 30051 Events
  - [ ] `publishBoardShares()` - Create/Update Contact List Event
  - [ ] p-tags mit Role-Information (tag[3])
  - [ ] Event-Deserialisierung für BoardShare[]

**Phase 4.1B: Permission System (1 Tag)**

- [ ] **Permission System** 
  - [ ] `enum BoardRole { OWNER, EDITOR, VIEWER }`
  - [ ] Owner: Kann alles ändern + Freigabe verwalten
  - [ ] Editor: Kann Karten bearbeiten + Kommentare
  - [ ] Viewer: Nur Lesezugriff
  - [ ] Permissions bei Event-Publishing prüfen

- [ ] **Share Dialog UI** (shadcn-svelte)
  - [ ] Share Panel in Topbar
  - [ ] Nutzer-Liste mit Rollen-Dropdown
  - [ ] Add/Remove Nutzer
  - [ ] Link-Copy für Public Sharing

- [ ] **Tests**
  - [ ] Unit: Permission checks
  - [ ] Integration: NIP-51 Simulation
  - [ ] E2E: Zwei Browser mit verschiedenen Rollen

**Acceptance Criteria:**
- ✅ Nutzer können Boards freigeben
- ✅ Berechtigungen werden durchgesetzt
- ✅ Events können nur von Berechtigten publiziert werden
- ✅ Share-Dialog ist benutzerfreundlich

---

### Meilenstein 4.2: Echtzeit-Kollaboration (08.12. - 18.12., ~9 Tage)

**Ziel:** Live-Editing mit Presence & Notifications  
**Status:** 🟡 **~85% INFRASTRUKTUR FERTIG** - Nur UI-Integration fehlt!

**✅ BEREITS IMPLEMENTIERT:**
- ✅ **SoftLockManager** - publishLock(), releaseLock(), subscribeLocks() (softLockManager.svelte.ts)
- ✅ **MergeEngine** - threeWayMerge(), Conflict Detection (mergeEngine.ts)
- ✅ **CardEditingFlow** - checkForConflictBeforeSave(), Session Management (cardEditingFlow.ts)
- ✅ **SyncManager** - Offline Queue, Retry-Logik, publishOrQueue() (syncManager.svelte.ts)
- ✅ **Soft-Lock Events** - Kind 20001 Ephemeral Events (nostrEvents.ts)
- ✅ **Last-Write-Wins** - Timestamp-basierte Conflict Resolution (upsertCardFromNostr)

**❌ NOCH ZU IMPLEMENTIEREN (NUR UI):**

- [ ] **Cursor-Position Sharing** (CRDT-basiert)
  - [ ] Implementiere einfache CRDT für Card-Positionen
  - [ ] Publish "Nutzer arbeitet an Karte X" Events
  - [ ] Subscribe zu anderen Nutzern
  - [ ] Visualisiere Cursor-Positionen in UI

- [ ] **Live-Notifications**
  - [ ] Toast beim Hinzufügen von Kommentaren von anderen
  - [ ] Toast wenn andere Nutzer Karten verschieben
  - [ ] Toast wenn Board aktualisiert wird
  - [ ] Sound-Option (optional)

- [ ] **Presence-Indicator**
  - [ ] "Alice arbeitet gerade hier" in Column-Header
  - [ ] Online/Offline Status für jeden Nutzer
  - [ ] Avatar + Last-Seen Zeitstempel

- [ ] **Soft-Locks UI-Integration** (Infrastruktur ✅ FERTIG)
  - ✅ Backend: publishLock() mit 5 Min TTL (softLockManager.svelte.ts)
  - ✅ Backend: Auto-Release nach TTL
  - ✅ Backend: 3-Way Merge bei Conflicts (mergeEngine.ts)
  - ✅ UI: MergeConflictDialog existiert bereits
  - ❌ **UI-Integration fehlt:** CardDetailsDialog muss SoftLockManager nutzen
  - ❌ **Warnung anzeigen:** "Alice editiert gerade diese Karte" Badge

- [ ] **Tests**
  - [ ] Integration: Multi-Browser Playwright Setup
  - [ ] Concurrent edits Szenarien testen
  - [ ] Merge-Logik mit echten Konflikten
  - [ ] Netzwerkfehler simulieren

**Acceptance Criteria:**
- ✅ Zwei Nutzer können gleichzeitig ein Board bearbeiten
- ✅ Konflikte werden korrekt mit 3-Way Merge gelöst
- ✅ Presence wird korrekt angezeigt & aktualisiert
- ✅ Soft-Locks verhindern Lost-Updates
- ✅ Alle Tests grün (Unit + Integration + E2E)

---

### ⏰ Testphase (01.01. - 31.01.2026, 31 Tage)

**DIESE PHASE:** Phase 4 Testing & QA  
**Status:** Freigeschaltet nach 31.12.2025

- [ ] Multi-User Testing (3+ Nutzer gleichzeitig)
- [ ] Konflikt-Szenarien real testen
- [ ] Performance unter Last
- [ ] Edge Cases dokumentieren
- [ ] Bugs fixen & Hotfixes

---

### Meilenstein 4.3: Offline-First mit Conflict Resolution (FUTURE - Phase 4+ Optional)

**Ziel:** App funktioniert offline mit Multi-User Sync  
**Status:** ⚪ FUTURE

#### Zu implementieren:

- [ ] **Lokale Änderungen tracken**
  - [ ] Lamport Clocks für Event-Ordering
  - [ ] Change-Set für Sync-Konflikt-Auflösung

- [ ] **Merge auf Reconnect**
  - [ ] Lokale Changes mit Server-Changes vergleichen
  - [ ] Merge-Strategie anwenden
  - [ ] User-Notification bei Konflikten

- [ ] **Tests**
  - [ ] Zwei Clients offline, dann online
  - [ ] Simultane Änderungen auf selber Card
  - [ ] Lange Offline-Perioden

**Acceptance Criteria:**
- ✅ Offline-Changes werden korrekt synced
- ✅ Konflikte werden aufgelöst
- ✅ Keine Daten verloren

---

## ⚪ Phase 5: Erweiterte Features (Priorität: Geplant)

### Meilenstein 5.1: Materialverwaltung & Depot

**Ziel:** Nutzer haben persönliches Material-Archiv  
**Status:** ⚪ PLANNED

#### Features:

- [ ] Persönlicher Material-Index
- [ ] Volltextsuche über eigene Materials
- [ ] Automatische Kategorisierung (Fach, Klassenstufe)
- [ ] Favoriten & Markierungen
- [ ] Export zu CSV/PDF

---

### Meilenstein 5.2: Gemeinschaften & Communities

**Ziel:** Lehrkräfte organisieren sich in Fachgruppen  
**Status:** ⚪ PLANNED

#### Features:

- [ ] Community-Erstellung und -Verwaltung
- [ ] Shared Material-Repositories
- [ ] Diskussions-Forum (Nostr Kind 42?)
- [ ] Community-Standards & Best Practices
- [ ] Recommendation-System

---

### Meilenstein 5.3: Analyse & Insights

**Ziel:** Dashboard mit Daten über Board-Nutzung  
**Status:** ⚪ PLANNED

#### Features:

- [ ] Board-Statistiken (Anzahl Cards, Spalten, etc.)
- [ ] Activity-Timeline
- [ ] Häufigste Tags und Labels
- [ ] Collaboration-Graph (wer arbeitet mit wem)
- [ ] Performance-Metriken

---

### Meilenstein 5.4: Mobile App

**Ziel:** Native iOS/Android App mit Offline-Sync  
**Status:** ⚪ PLANNED

#### Features:

- [ ] React Native oder Flutter Implementation
- [ ] Alle Board-Features
- [ ] Push-Notifications für Collaboration
- [ ] Camera-Integration für Material-Erfassung

---

### Meilenstein 5.5: Integrationen

**Ziel:** Verbindung mit externen Tools  
**Status:** ⚪ PLANNED

#### Features:

- [ ] LMS Integration (Moodle, Ilias, etc.)
- [ ] Calendar Sync
- [ ] Mail-Digest Notifications
- [ ] Slack/Discord Webhooks
- [ ] Google Drive/OneDrive Attachments

---

## 📋 Kritische Pfade & Dependencies

### Blocker für Phase 2:
1. ✅ Phase 1 Meilensteine 1.1 - 1.4 (Core Implementation)

### Förder-Anforderungen (wichtig)
- Die Fördermittelgeber erwarten die Umsetzung bis einschließlich Phase 4.
- Es muss möglich sein, ein Board (Store) zu exportieren und zu importieren, um Boards zu teilen oder Backup/Restore zu ermöglichen. Implementierung auf Store-Level ist verpflichtend für Phasen-1..4.

### Blocker für Phase 3:
1. ✅ Phase 2 abgeschlossen (UI funktional)
2. 🟡 OER-Event Schema finalisiert (NDK.md)
3. 🟡 KI-API Integration (externe Service)

### Blocker für Phase 4:
1. ✅ Phase 3 abgeschlossen (KI funktional)
2. 🟡 Permissions-System designt
3. 🟡 Conflict Resolution Strategie validiert

---

## 🎯 Definition of Done (DoD)

Jeder Meilenstein ist **nur dann done**, wenn:

- ✅ Code ist geschrieben und reviewed
- ✅ Tests sind geschrieben und grün (> 80% Coverage)
- ✅ Dokumentation ist aktualisiert
- ✅ Keine Breaking Changes für andere Phasen
- ✅ Acceptance Criteria sind erfüllt
- ✅ Ist in `main` Branch merged
- ✅ CHANGELOG.md ist aktualisiert

---

## 🏗️ Technische Schulden & Known Issues

### Phase 1:
- [ ] `data.ts` wird noch verwendet (alte Struktur)
- [ ] NDK Caching nicht optimiert
- [ ] Error Handling minimal

### Phase 2:
- [ ] Component Tests sind gering
- [ ] Mobile Responsiveness incomplete
- [ ] Dark Mode nicht implementiert

### Phase 3+:
- [ ] KI-Ratenlimiting fehlt
- [ ] Keine User Research noch durchgeführt
- [ ] Performance unter Last nicht getestet

---

## 📞 Kontakt & Support

- **Issues & Bugs:** [GitHub Issues](https://github.com/edufeed-org/kanban-editor/issues)
- **Feature Requests:** [GitHub Discussions](https://github.com/edufeed-org/kanban-editor/discussions)
- **Dokumentation:**
  - 📚 [`docs/_INDEX.md`](../_INDEX.md) - Zentrale Navigation (41 Docs)
  - 📚 [`docs/ARCHITECTURE/STORES/README.md`](../ARCHITECTURE/STORES/README.md) - Store-Übersicht
  - 📚 [`docs/ARCHITECTURE/AUTH-UI-COMPONENTS.md`](../ARCHITECTURE/AUTH-UI-COMPONENTS.md) - UI-Komponenten
  - 📚 [`docs/DOCUMENTATION-RULES-v3.md`](../DOCUMENTATION-RULES-v3.md) - Governance-Regeln v3.0
  - 📚 [`docs/archive/DOCUMENTATION-RULES-v2.md`](../DOCUMENTATION-RULES-v2.md) - Migration Guide (v2.0)

---

## 📝 Versionshistorie

| Version | Datum | Beschreibung |
| 3.83 | 04.02.2026 | ?? Deleted Card Tombstones: gel�schte Cards werden nicht resurrected. |
| 3.82 | 04.02.2026 | ?? Collaborative Card Delete Patch: del-card �ber 8571 synchronisiert. |
| 3.81 | 04.02.2026 | ?? Card Delete Author Guard: L�schen nur durch Autor (verhindert Desync). |
| 3.80 | 04.02.2026 | ?? Card Description Title Deduper: Entfernt Titelzeile aus Beschreibung beim Erstellen. |
| 3.79 | 04.02.2026 | ?? Selected Card Priority: Kontext-Karte hat Standard-Priorit�t, andere ignorieren. |
| 3.78 | 04.02.2026 | ?? Preview Marker Deduper: Mehrfache +++ werden entfernt, Position nach Nicht-Heading-Absatz. |
| 3.77 | 04.02.2026 | ?? Preview Marker Normalizer: fehlender +++ wird automatisch eingef�gt. |
| 3.76 | 04.02.2026 | ?? Preview Marker Prompt: `+++` nach Teaser/Absatz f�r Vorschau-Trennung. |
| 3.75 | 04.02.2026 | ?? UTF-8 Prompt/Validator Guard: Mojibake wird erkannt und blockiert. |
| 3.74 | 04.02.2026 | ?? Populate AIPanel Publish Options: publish=false wird an create/delete column durchgereicht. |
| 3.73 | 04.02.2026 | ?? Populate Card Publish Guard: createCard publish=false verhindert Zwischen-30301. |
| 3.72 | 04.02.2026 | ?? Populate Single Final Publish: 30301 nur am Ende, keine Zwischen-Publishes. |
| 3.71 | 04.02.2026 | ?? Populate Bulk Publish Guard: Zwischen-Publishes bei Spalten-Create/Delete unterdr�ckt. |
| 3.70 | 04.02.2026 | ?? Board-Event Empty Columns Clear: 30301 ohne col-tags leert Spalten. |
| 3.69 | 04.02.2026 | ?? AI Populate Default Column Cleanup: removeUnusedColumns default=true bei columns. |
| 3.68 | 04.02.2026 | ?? AI Populate Owner-Board Publish: 30301 mit neuen Spalten publiziert. |
| 3.67 | 04.02.2026 | ?? Shared Board 30301 Guard: Nur Owner-Events akzeptiert, Maintainer via Patch/Card. |
| 3.66 | 04.02.2026 | ? Pending Cards Flush: gepufferte Cards werden nach Board-Events eingef�gt. |
| 3.65 | 04.02.2026 | ? AI Populate Owner-Card Publish: Batch-Flow publiziert Cards auch als Owner. |
| 3.64 | 04.02.2026 | ?? AI Populate Publish-Order Fix: Cards nach Column-Patch Batch publiziert. |
| 3.63 | 04.02.2026 | ?? AI Populate Column-Patch Batch: Create/Delete/Order als Sammel-Event. |
| 3.62 | 04.02.2026 | ??? Column-Delete Patch Sync: Maintainer-L�schungen werden verteilt (del-Tags). |
| 3.61 | 04.02.2026 | ?? Column-Order Patch Pufferung: Order wird nach Column-Create angewendet. |
| 3.60 | 04.02.2026 | ?? Card-Events Queue: Cards werden nach Column-Patch nachgezogen (Race Condition Fix). |
| 3.59 | 04.02.2026 | ?? Column-Patch Sync: Maintainer-Column-Erstellung wird �ber Patch + Order verteilt. |
| 3.58 | 03.02.2026 | ?? Avatar: Profilbild wird in Header/Sidebar angezeigt. |
| 3.57 | 03.02.2026 | ? Mobile Header: Logo kleiner, Unterzeile ausgeblendet. |
| 3.56 | 03.02.2026 | ?? Header: Navigation bleibt rechts neben dem Branding (Mobile). |
| 3.55 | 03.02.2026 | ?? Mobile Header: Top-Navigation zeigt nur Icons + Avatar. |
| 3.54 | 03.02.2026 | ?? Sidebar: �Meine Boards� nur noch auf der Landingpage. |
| 3.53 | 03.02.2026 | ?? Svelte 5 Fixes: DropdownMenu ohne `asChild`, dynamische Icons modernisiert. |
| 3.52 | 03.02.2026 | ? Landingpage: CTA Glow + Hero Layout Optimierung |
| 3.51 | 03.02.2026 | ? Landingpage polish + Theme-Sync (Dark/Light) |
| 3.50 | 03.02.2026 | ?? Landingpage �berarbeitet (CTA, Links, Lehrkr�fte-Fokus, Dark/Light Theme) |
|---------|-------|-------------|
| 3.49 | 02.02.2026 | 🏷️ **Communikey Name via Kind 0:** Community‑Name wird aus Kind‑0 Metadaten geladen (Fallback). |
| 3.48 | 02.02.2026 | 🧭 **Communikey Relationship Tag Fix:** `n=follow` wird als Relationship erkannt. |
| 3.47 | 02.02.2026 | 🧭 **Communikey Relationship Fallback:** Kind 30382 `follow` + `d` als Membership-Quelle. |
| 3.46 | 02.02.2026 | 🧪 **Communikey Debug Filter Logs:** Badge/List/Community-Filter werden geloggt. |
| 3.45 | 02.02.2026 | 🔐 **Communikey Pubkey Normalization:** npub/nprofile → hex für Badge/Listen-Queries. |
| 3.44 | 02.02.2026 | 🌐 **Communikey-Teilen:** Community-Auswahl (Kind 30008/10222) + Publish als Kind 30222. |
| 3.43 | 02.02.2026 | 🔗 **Teilen-Untermenü:** „Als Link“, „An Communities“, „An Edufeed“ in BoardsList ergänzt. |
| 3.36 | 02.02.2026 | 👀 **Editor-Request Bell Visibility:** Glocke nur bei offenen Requests sichtbar. |
| 3.35 | 02.02.2026 | 🔔 **Editor-Request Background Refresh:** Badge wird im Hintergrund geladen. |
| 3.34 | 02.02.2026 | ⚡ **ShareDialog Perf:** Inhalte werden nur im aktiven Tab geladen (Open/Close schneller). |
| 3.33 | 02.02.2026 | 🔇 **Editor-Request Timeout Noise:** Timeout‑Warnung wird unterdrückt. |
| 3.32 | 02.02.2026 | 🧯 **Editor-Request Load Guard:** Auto‑Fetch beim Boardwechsel entfernt, verhindert OOM/Hänger. |
| 3.31 | 02.02.2026 | 🔁 **Editor-Request Board-Switch Fix:** Non‑blocking Load + Stale‑Response Guard beim Boardwechsel. |
| 3.30 | 02.02.2026 | ⏱️ **Editor-Request Timeout:** ShareDialog hängt nicht mehr, wenn keine Requests vorhanden sind. |
| 3.29 | 02.02.2026 | ⚡ **Editor-Request Preload:** Requests werden vorab geladen; Dialog zeigt sofortige Anzeige + Loading-Hinweis. |
| 3.28 | 02.02.2026 | 🛎️ **Editor-Request Bell:** Topbar‑Glocke mit Badge öffnet Editor‑Requests im ShareDialog. |
| 3.27 | 02.02.2026 | 👀 **Owner Editor-Requests:** ShareDialog zeigt Editor‑Requests für Owner inkl. Quick‑Action. |
| 3.26 | 02.02.2026 | 🎨 **Toast-Design Polish:** Sonner-Toast Layout, Typografie, Buttons und Error/Warning-Farben verbessert. |
| 3.25 | 02.02.2026 | 🧯 **Permission-Toast Fix:** Viewer-Permission-Checks im Store leiten auf Request-Toast; Permission-Toast stabilisiert (feste ID). |
| 3.24 | 02.02.2026 | 🛎️ **Editor-Request Toast + Dialog:** Viewer sehen Permission-Toast mit „Rechte beantragen“ + Opt-out; Request-Dialog verfügbar; Editor-Request Events (Kind 30000) vorbereitet. |
| 3.23 | 01.02.2026 | ⚡ **ShareDialog & UI Fixes:** config.json Cache, keine doppelte Share-Link Generierung, parallele Display-Name Loads, BASE_URL robust aufgelöst (inkl. "."), Flip-Animation Guard gegen NaN-Transforms (In der FLIP-Animation (First, Last, Invert, Play) treten NaN-Werte (Not-a-Number) ). |
| 3.22 | 30.01.2026 | 🔍 **OER-Content Discovery Approved:** Meilenstein 3.2 mit 4-Phasen-Plan aktualisiert. Tools: `search_oer`, `add_cards_from_oer`, `list_oer_sources`, `search_oer_for_card`. API-Integration via fetch (nicht MCP). Spec: `MCP-EDUFEED.md` v1.1. Timeline: 6-8 Tage. |
| 3.36 | 21.02.2026 | 🔧 **LLM Proxy 400-Fix:** `tool_choice: 'required'` → `'auto'` behebt systematische 400-Fehler bei 16 Tools + Chat-History (0/5 → 5/5 OK). Umlaute in Tool-Definitionen/System-Prompt durch ASCII ersetzt. Synthetischer `respond`-Fallback, Retry-Logik, Budget-Loop. Doku: `docs/ARCHITECTURE/AGENT/LLM-PROXY-INVESTIGATION.md`. |
| 3.21 | 26.01.2026 | 🔗 **Nostr Paste Enhancement:** njump URL konfigurierbar (`config.json`), ursprünglicher Link als 3. Link, bereinigtes Card-Output, PASTE-SYSTEM.md aktualisiert. |
| 3.20 | 26.01.2026 | 🔎 **Paste Debug:** Fehlermeldung zeigt Clipboard-Typen/Längen für Diagnose. |
| 3.19 | 26.01.2026 | 🧩 **Paste Fix:** HTML-only Clipboard wird als Text erkannt (kein "Kein passender Handler"). |
| 3.18 | 26.01.2026 | 🧷 **Paste UX:** Strg+V im Board erstellt neue Card (globaler Paste-Handler, Input-safe). |
| 3.17 | 26.01.2026 | 🔗 **SSR Fix:** Keine verschachtelten Links in Card-Layouts (node_invalid_placement_ssr). |
| 3.16 | 26.01.2026 | 📋 **Paste Update:** Nostr naddr Events werden per NDK geladen und als AMB Learning Resource Cards erzeugt. |
| 3.15 | 16.12.2025 | 🔐 **Permissions UX:** Board-Metadaten sind für Nicht-Owner read-only; Speichern deaktiviert. |
| 3.14 | 16.12.2025 | 👀 **UX Fix:** Kein sichtbares "Re-Sort" beim Board-Load durch No-op Guards bei identischer Column-Order. |
| 3.13 | 16.12.2025 | ✅ **Column-Order Patch Apply Fix:** `updated_at_ms` wird robust geparsed (auch numerischer String); bei Parse-Fehler Fallback auf `created_at` → Owner übernimmt Editor-Reorders zuverlässig. |
| 3.12 | 16.12.2025 | ↕️ **Editor-Safe Column Reorder:** Spalten-Reihenfolge wird über Kind `8571` (Column Order Patch) synchronisiert; referenziert das kanonische Board via `a=30301:<author>:<d>` und zusätzlich `d=<boardId>`; nutzt `updated_at_ms` für LWW. Editoren publizieren kein Kind `30301` → keine Fork-Boards. |
| 3.11 | 15.12.2025 | 🧭 **Shared-Discovery Author Fix:** Shared-Board Discovery nutzt `event.pubkey` als kanonischen Author/Adresse (`30301:<pubkey>:<d>`), damit Leave/Hide & Toast-Guard zuverlässig matchen (kein „Neues Board geteilt“ Ghost-Toast nach Leave/Owner-Delete). |
| 3.10 | 15.12.2025 | 👀 **Owner Leave-Request Badge:** Owner sieht Leave-Requests (Kind 30000, `d=kanban-leave-request:<boardRef>`) im ShareDialog als Marker bei Editoren (best-effort, Relay-abhängig). |
| 3.9 | 15.12.2025 | 🧹 **NIP-09 Delete Guard:** `deleteBoard()`/`deleteCard()` publizieren Kind-5 Lösch-Events nur bei Autor-Übereinstimmung; kaskadierender Delete skippt Cards anderer Autoren (verhindert „DELETION AUTH MISMATCH“ / Relay-Rejects). |
| 3.8 | 15.12.2025 | 🧯 **Board-Delete Loop Guard:** `refreshBoardIds()`/`refreshBoardList()` sind read-only (kein `triggerUpdate()` Side-Effects); `loadBoardIds()` schließt Tombstone-Registry-Key aus; Shared-Board-Rekonstruktion lädt tombstoned IDs nicht; Nostr-Board-Load aktualisiert `boardIds` storage-basiert (tombstone-aware) statt Merge/Dedup. |
| 3.7 | 15.12.2025 | 🧭 **Nostr Reload Fix:** Initiale Card-Upserts sind jetzt LWW-geschützt; async Card-Loads werden Board-spezifisch angewendet (verhindert „alle Boards zeigen gleiche Cards“ und „Reload lädt älter“). |
| 3.6 | 15.12.2025 | 🧷 **DnD-Sync Fix:** `syncBoardState()` merged defensiv; unvollständige UI-Payloads droppen keine Cards/Columns mehr (verhindert "Cards verschwinden" direkt nach Move). |
| 3.5 | 14.12.2025 | 🧩 **Hotfix Shared-Board Sync:** Board-Load überschreibt lokale Cards nicht mehr; unsicheres Post-Cleanup entfernt; Session-Restore startet Owned-Board Load + Subscriptions deterministisch. |
| 3.1 | 10.11.2025 | 🚀 **NOSTR SYNC SPRINT COMPLETE:** Last-Write-Wins vollständig implementiert! Echo-Loop Prevention working, Card-Duplication gefixt, Board-Storage 95% Redundanz eliminiert. Merge-LWW Integration dokumentiert (70 min, BLOCKER für Phase 2.0). Phase 1.1 DONE, Phase 1.5D IN PROGRESS. |
| 3.0 | 06.11.2025 | 🤖 **PHASE 3.0 COMPLETE:** AI Agent Infrastructure (10 Module, ChatStore, AIPanel, 150+ Tests). 0 Breaking Changes, 52/52 Docs verlinkt. Phase 1 mostly complete. |
| 2.8 | 31.10.2025 | 📦 **IMPORT-EXPORT FEATURE DOCUMENTED:** Phase 1.5D COMPLETE! JSON-basiertes Export/Import mit 3 Modi (merge/new/overwrite). Dokumentation in FEATURE/IMPORT-EXPORT.md. 75+ Unit Tests, Store APIs (export/import/backup), UI Integration (ExportButton + ImportPopover). Förder-Anforderung erfüllt! |
| 2.7 | 31.10.2025 | 🔗 **SHARE-LINK FEATURE:** Phase 1.5B COMPLETE! Full end-to-end implementation + 41 unit tests (100% pass rate). Dokumentation in FEATURE/SHARELINK.md. Atomic 3-Step Sync für Board-Importe, 76% Kompressions-Ratio, Single-Layer URL-Encoding mit XSS-Prevention. |
| 2.6 | 29.10.2025 | 🎨 **CARD UI REDESIGN PHASE 1:** Badges optimiert, Author-Info zu Popover, Image 60% kleiner, Description 2-line clamp. 70% schneller Entwicklung! |
| 2.5 | 29.10.2025 | 📚 **DOKUMENTATIONS-GOVERNANCE v3.0:** Bidirektionale Code ↔ Docs Sync MANDATORY! 11-Punkt DoD Checklist, Pre-Commit Hooks, Metriken & KPIs, Enforcement-Rules. Verhindert 5-10 Tage Debugging durch veraltete Docs! |
| 2.4 | 29.10.2025 | 📚 **DOKUMENTATIONS-RESTRUKTURIERUNG:** ARCHITECTURE/ komplett überarbeitet! STORES/ Subdirectory mit 6 Docs, AUTH-UI-COMPONENTS.md neu, 40% Redundanz-Reduktion, 37 → 41 total docs |
| 2.3 | 26.10.2025 (Abend) | ⚡ **OPTIMIZATION:** 50% Zeitersparnis durch bereits vorhandene Komponenten! (-53 Tage insgesamt) |
| 2.2 | 26.10.2025 | 🔴 **CRITICAL UPDATE:** Phase 4 (Kollaboration) zur COMPLETION bis 31.12.2025 verschoben! Testphase 01.01. - 31.01.2026 |
| 2.1 | 26.10.2025 | ✅ Merge-System & Board-Versioning Integration (Phase 1.5A DONE, Zeitplan aktualisiert) |
| 2.0 | 18.10.2025 | Priorisierte Roadmap mit Meilensteinen |
| 1.0 | 17.10.2025 | Initial Roadmap (in CODE-ANALYSE.md) |

---

**Nächste Review:** Nach Merge-LWW Integration (15.11.2025)  
**Kritischer Meilenstein:** 31.12.2025 (Phase 4 MUSS fertig sein!)  
**Testing Start:** 01.01.2026 (Phase 3 + Phase 4 Testing parallel)  
**Dokumentation:** ✅ Vollständig aktualisiert (10.11.2025)  
**Governance:** 🔴 **v3.0 ACTIVE** - Code ↔ Docs Sync MANDATORY

---

## ⏱️ FINAL TIMELINE SUMMARY (v3.1 - Nostr Sync Sprint Complete!)

```
OKTOBER 2025:
  26-31.10: Phase 1.5B: CardDialog Integration (5 Tage) ✓

NOVEMBER 2025:
  06.11  ✅ Phase 3.0 AI Agent Infrastructure COMPLETE
  10.11  ✅ NOSTR SYNC SPRINT COMPLETE - LWW Full Impl, Echo Prevention, Card-Dedup Fixed
  10-20.11: Phase 1.5D Export/Import (10 Tage) + Phase 2.0 Merge (9 Tage) PARALLEL
           🔴 BLOCKER: Merge-LWW Integration (70 min, doku ready)
  20-01.12: Phase 2.1 UI (11 Tage) + Phase 2.2 UX (9 Tage) PARALLEL

DEZEMBER 2025:
  01-10.12: Phase 2.3 Performance (9 Tage)
  10-23.12: Phase 4.1 Board-Sharing (13 Tage)
  20-31.12: Phase 4.2 Echtzeit-Kollaboration (11 Tage) CRITICAL!
  🎯 31.12: DEADLINE - Phase 2 + Phase 4 FERTIG!

JANUAR 2026:
  01-31.01: Phase 3.1+ KI-Integration (50 Tage) + Phase 4 Testing (31 Tage) PARALLEL
  
FEBRUAR 2026:
  01-20.02: Phase 3 KI-Integration Completion (20 Tage)
```

**Neue Gesamtdauer:** 26.10.2025 → 20.02.2026 = **117 Tage**  
**Einsparnis:** **53 Tage (-31% Gesamtzeit!)**

---

**Zuletzt aktualisiert:** 03. Februar 2026






