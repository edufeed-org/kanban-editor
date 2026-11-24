# AuthStore Dokumentation

**Datei:** `src/lib/stores/authStore.svelte.ts`  
**Technologie:** Svelte 5 Runes (Klassen-basierter Store) + applesauce-signers  
**Pattern:** Manuelles `localStorage` (siehe `STORE-PATTERNS.md`)  
**Zweck:** Benutzerauthentifizierung mit Nostr (NIP-07, nsec, NIP-46, Demo-Mode)

---

## 📋 Inhaltsverzeichnis

1. [Architektur & Pattern](#architektur--pattern)
2. [Authentifizierungs-Flows](#authentifizierungs-flows)
3. [Session-Management](#session-management)
4. [Demo-Modus](#demo-modus)
5. [User-Profile](#user-profile)
6. [Author Attribution (Dual-Field Strategy)](#author-attribution-dual-field-strategy)
7. [API-Referenz](#api-referenz)
8. [Security-Rules](#security-rules)
9. [Integration](#integration)

---

## Architektur & Pattern

Der `AuthStore` verwaltet die **Benutzerauthentifizierung** und die **Session** in einer Svelte 5 Klassen-basierten Store. Er folgt dem **manuellen `localStorage` Pattern**, da er eine asynchrone Initialisierung (Profil per `query`) und die Verwaltung einer einzelnen, aber komplexen Session-Objekts benötigt.

**Warum nicht `persisted()`?**
- **Async-Initialisierung:** Der `AuthStore` muss auf das Laden von Konfigurationen warten.
- **Komplexe Logik:** Session-Wiederherstellung, Expiration-Checks und Signer-Management erfordern manuelle Kontrolle.

```mermaid
graph TD
    subgraph AuthStore
        A[currentUser = $state(null)]
        B[isAuthenticated = $derived(...)]
        C[saveSession()]
        D[restoreSession()]
    end

    subgraph Browser
        E[localStorage]
        F[window.nostr]
    end

    subgraph Backend
        G[Nostr Relays]
    end

    UI -- ruft auf --> Login-Methoden
    Login-Methoden -- schreibt --> A
    Login-Methoden -- ruft auf --> C
    C -- schreibt --> E
    App-Start -- ruft auf --> D
    D -- liest --> E
    D -- schreibt --> A
    Login-Methoden -- interagiert mit --> F
    Login-Methoden -- setSigner / query --> G
```

### Kern-Implementierung (`authStore.svelte.ts`)

```typescript
import { ExtensionSigner, NostrConnectSigner, PrivateKeySigner } from 'applesauce-signers';
import { currentSigner, setSigner } from '$lib/nostr/signer.svelte';
import { defaultRelays, pool, publish, query } from '$lib/nostr/pool';

/** Rueckgabe aller Login-Methoden und Typ von currentUser */
export interface SessionUser {
    pubkey: string;          // hex
    npub: string;
    profile?: NostrProfile;  // geparstes neuestes Kind 0
}

export class AuthStore {
    public currentUser = $state<SessionUser | null>(null);
    public isAuthenticated = $derived(!!this.currentUser);
    public isLoading = $state(false);
    public errorMessage = $state<string | null>(null);
    // ... Login-Methoden, etc.
}
```

**Signer:** Jeder Login setzt den applesauce-Signer direkt per `setSigner(signer)` (`src/lib/nostr/signer.svelte.ts`); `logout()` setzt `setSigner(null)`. Alles Signieren (`publish`, NIP-42 AUTH) liest `currentSigner()`. Kein NDK-Signer mehr.

**Profil:** neuestes Kind 0 per `query({ kinds: [0], authors: [pubkey] })` + `JSON.parse(content)`; kaputtes JSON ergibt kein Profil (kein Fehler).

**Offline-Queue:** Nach jedem erfolgreichen Login/Restore mit Signer ruft der AuthStore `getSyncManager().syncQueue()` auf (Fehler werden nur geloggt), statt auf den periodischen Sync zu warten.

---

## Authentifizierungs-Flows

### Flow 1: NIP-07 Browser Extension Login (Production)

```typescript
public async loginWithNip07(): Promise<SessionUser> {
    if (!window.nostr) { toast.error('Nostr-Browser-Extension nicht gefunden.'); return Promise.reject(...); }
    const signer = new ExtensionSigner();
    const user = await toSessionUser(await signer.getPublicKey()); // pubkey + npub + Kind 0
    setSigner(signer);
    this.currentUser = user;
    await this.saveSession(user, 'nip07');
    void syncQueuedEvents();
    // danach: boardStore.onAuthChanged / loadBoardsFromNostrForCurrentUser / subscribe...
    return user;
}
```

**Sequenzdiagramm:**

```
User → Browser Extension (Alby) → AuthStore → query() → Nostr Relays
  1. Klick "Login"
  2. Extension popup: Pubkey freigeben?
  3. Extension gibt Pubkey zurück
  4. Profil (Kind 0) wird von den Default-Relays geladen
  5. Session wird gespeichert (nur pubkey!)
```

**REGEL 1:** NIP-07 ist die **einzige** Production-Login-Methode!

### Flow 2: nsec Private Key Login (Development ONLY!)

```typescript
public async loginWithNsec(nsec: string): Promise<SessionUser> {
    if (!nsec.startsWith('nsec1') || nsec.length !== 63) { /* toast + reject */ }
    const signer = PrivateKeySigner.fromKey(nsec);
    const user = await toSessionUser(await signer.getPublicKey());
    setSigner(signer);
    this.currentUser = user;
    await this.saveSession(user, 'nsec');               // ohne nsec!
    sessionStorage.setItem('nostr-nsec-temp', nsec);    // nur sessionStorage, fuer Reload
    void syncQueuedEvents();
    return user;
}
```

**⚠️ SECURITY WARNING:**
- ❌ **NIEMALS** in Production verwenden!
- ❌ **NIEMALS** nsec in localStorage speichern!
- ✅ Nur für lokale Development/Testing

**REGEL 2:** nsec-Login MUSS deaktiviert werden in Production-Build!

### Flow 2b: NIP-46 Remote Signer (Bunker / QR)

```typescript
// bunker://-URI (Eingabe)
const signer = await NostrConnectSigner.fromBunkerURI(uri, {
    pool, permissions: NIP46_PERMISSIONS, onAuth: async (url) => { window.open(url, 'auth', ...) }
});
setSigner(signer);

// QR / nostrconnect:// (Amber etc.)
const signer = new NostrConnectSigner({ relays: defaultRelays().filter(wss), pool });
const url = signer.getNostrConnectURI({ name: 'Kanban Board', url: location.origin, permissions: NIP46_PERMISSIONS });
const connected = signer.waitForSigner(abort.signal); // lauscht sofort
// waitForApproval(): await connected → setSigner(signer) → Session 'nip46'
```

- `NIP46_PERMISSIONS` = `sign_event:<kind>` fuer alle Kinds, die die App signiert (0, 1, 5, 20000, 20001, 22242, 30023, 30142, 30222, 30301, 30302, 30303).
- NIP-46-Relays (aus der Bunker-URI bzw. die `wss://`-Default-Relays beim QR) laufen ueber den gemeinsamen `pool`; Relays aus der Bunker-URI sind keine Default-Relays und bekommen daher kein NIP-42 AUTH.
- Ein neuer QR-Code bricht das Warten auf den vorherigen ab; `logout()` bricht ebenfalls ab und schliesst einen aktiven `NostrConnectSigner`.
- NIP-46-Sessions werden beim Reload **nicht** wiederhergestellt (kein Signer nach Reload, wie bisher).

### Flow 3: Demo-Modus (Offline Identity)

```typescript
/**
 * Demo-Session: Lokale Identity ohne Nostr-Connection
 * Ermöglicht Board-Verwaltung ohne Login
 */
public createDemoSession(): void {
    // 1. Config-Check: Ist Demo erlaubt?
    if (!this.isDemoSessionAllowed()) {
        throw new Error('Demo sessions are disabled in configuration');
    }
    
    // 2. Generiere Demo-ID
    const demoId = `demo-${Math.random().toString(36).slice(2, 10)}`;
    
    // 3. Erstelle Session
    const demoSession: UserSession = {
        pubkey: demoId,
        npub: `npub_demo_${demoId.slice(5)}`,
        profile: {
            name: 'Demo User',
            about: 'Local demo session'
        },
        signerType: 'demo',
        lastLogin: Date.now(),
        expires: Date.now() + 30 * 24 * 60 * 60 * 1000  // 30 Tage
    };
    
    // 4. Speichern & aktivieren
    this.sessionStore.set(demoSession);
    this.currentUser = { ...demoSession } as any;
    
    console.log('✅ Demo-Session erstellt:', demoId);
}
```

**Demo-Modus Features:**
- ✅ Boards lokal erstellen & bearbeiten
- ✅ Keine Nostr-Relays nötig
- ✅ Persistence in localStorage
- ❌ Keine Synchronisation mit anderen Geräten
- ❌ Keine Nostr-Event-Publishing

**REGEL 3:** Demo-Modus kann via `config.json` deaktiviert werden.

---

## Session-Management

### Session-Struktur

```typescript
export interface UserSession {
    pubkey: string;           // Hex Public Key
    npub: string;             // Bech32 Format
    profile: {
        name?: string;
        about?: string;
        picture?: string;
        nip05?: string;
        lud16?: string;       // Lightning Address
    };
    signerType: 'nip07' | 'nsec' | 'nip46' | 'demo';
    lastLogin: number;
    expires: number;          // Unix Timestamp
}
```

**REGEL 4:** Sessions enthalten **NIEMALS** Private Keys!

### Session speichern (Manuelles localStorage)

```typescript
private async saveSession(
    user: SessionUser,
    signerType: 'nip07' | 'nsec' | 'nip46'
): Promise<void> {
    const session: UserSession = {
        pubkey: user.pubkey,  // ← Nur pubkey (HEX)!
        npub: user.npub,
        profile: {
            name: user.profile?.name,
            picture: user.profile?.picture || user.profile?.image,
            // ...
        },
        signerType,
        lastLogin: Date.now(),
        expires: Date.now() + 7 * 24 * 60 * 60 * 1000  // 7 Tage
    };
    
    // Manuelles Speichern in localStorage
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
    
    console.log(`💾 Session saved for ${user.profile?.name || 'Anonymous'}`);
}
```

**REGEL 5:** Session Expiration ist **7 Tage** für echte Nostr-Sessions, **30 Tage** für Demo.

### Session wiederherstellen

`restoreSession()` (aufgerufen aus `+layout.svelte`):

1. Abgelaufen → Session loeschen, ausgeloggt.
2. `nsec`-Session ohne `nostr-nsec-temp` in sessionStorage → komplett ausloggen (auch der Konstruktor prueft das vorab).
3. `nip07`: `new ExtensionSigner()` wird sofort gesetzt (eine spaet injizierte Extension signiert spaeter trotzdem); Pubkey-Abgleich mit der Session, bei Erfolg Queue-Sync.
4. `nsec`: `PrivateKeySigner.fromKey(savedNsec)`, Pubkey-Abgleich, erst dann `setSigner`, Queue-Sync.
5. `demo` / `nip46`: kein Signer; `currentUser = { pubkey, npub, profile }` aus der gespeicherten Session (kein Netzwerk).
6. Danach Boards laden (`boardStore.onAuthChanged`, `loadBoardsFromNostrForCurrentUser`, Subscriptions).

**REGEL 6:** Beim App-Start wird **automatisch** die letzte Session wiederhergestellt.

### Logout

```typescript
public async logout(): Promise<void> {
    // 1. User löschen ($state wird reaktiv)
    this.currentUser = null;
    
    // 2. Signer entfernen (laufendes QR-Warten abbrechen, NIP-46 schliessen)
    this.qrAbort?.abort();
    setSigner(null);
    
    // 3. Session + nsec löschen
    this.sessionStore.set(null);
    sessionStorage.removeItem('nostr-nsec-temp');
    
    console.log('🚪 User logged out');
}
```

**REGEL 7:** Logout entfernt **vollständig** alle User-Daten aus Memory & localStorage.

---

## Demo-Modus

### Config-Integration

Der `AuthStore` ist vom `SettingsStore` abhängig, um zu prüfen, ob der Demo-Modus erlaubt ist. Diese Prüfung sollte idealerweise außerhalb des `AuthStore` stattfinden, bevor `createDemoSession` aufgerufen wird.

```typescript
// In einem UI-Component (z.B. LoginSheet.svelte)
import { settingsStore } from '$lib/stores/settingsStore.svelte.ts';
import { authStore } from '$lib/stores/authStore.svelte.ts';

const isDemoAllowed = $derived(settingsStore.data.allow_demo_session.enabled);

function handleDemoLogin() {
    if (isDemoAllowed) {
        authStore.createDemoSession();
    } else {
        // UI-Feedback, dass Demo-Modus deaktiviert ist
    }
}
```

**config.json Beispiel:**

```json
{
  "allow_demo_session": {
    "enabled": true,
    "max_duration_days": 30
  }
}
```

**REGEL 8:** Die UI sollte den Demo-Login-Button ausblenden, wenn er via `config.json` deaktiviert ist.

### Demo vs Nostr: Funktionsvergleich

| Feature | Demo-Modus | Nostr-Modus |
|---------|------------|-------------|
| Boards erstellen | ✅ | ✅ |
| Karten bearbeiten | ✅ | ✅ |
| localStorage Sync | ✅ | ✅ |
| Nostr Event Publishing | ❌ | ✅ |
| Multi-Device Sync | ❌ | ✅ |
| Reactions/Zaps | ❌ | ✅ |
| Expiration | 30 Tage | 7 Tage |

**REGEL 9:** Demo ist **Offline-First** — ideal für Testing ohne Relay-Zugang.

---

## User-Profile

### Profil aktualisieren

```typescript
public async updateProfile(profileData: {
    name?: string;
    about?: string;
    picture?: string;
    nip05?: string;
    lud16?: string;
}): Promise<void> {
    if (!this.currentUser) {
        throw new Error('No user session');
    }
    
    // 1. Lokales Update
    Object.assign(this.currentUser.profile, profileData);
    
    // 2. Nur für echte Nostr-User publizieren
    const session = this.getStoredSession();
    if (session?.signerType !== 'demo' && currentSigner()) {
        await publish({ kind: 0, content: JSON.stringify(this.currentUser.profile), tags: [], created_at: now }); // ← Kind 0
    }
    
    // 3. Session aktualisieren
    const storedJson = localStorage.getItem(AUTH_SESSION_KEY);
    if (storedJson) {
        const session = JSON.parse(storedJson) as UserSession;
        session.profile = { ...session.profile, ...profileData };
        localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
    }
    
    console.log('✅ Profile updated');
}
```

**REGEL 10:** Demo-User Profile werden **nur lokal** gespeichert (kein Nostr-Event).

### NIP-05 Verifikation

```typescript
public async verifyNip05(identifier: string): Promise<boolean> {
    if (!this.currentUser) return false;
    
    try {
        // 1. Parse identifier (user@domain)
        const [user, domain] = identifier.split('@');
        
        // 2. Fetch .well-known/nostr.json
        const response = await fetch(
            `https://${domain}/.well-known/nostr.json?name=${user}`
        );
        
        if (!response.ok) return false;
        
        // 3. Verify pubkey match
        const data = await response.json();
        return data.names[user] === this.currentUser.pubkey;
    } catch {
        return false;
    }
}
```

**REGEL 11:** NIP-05 Verifikation ist **optional** — nur für Public Profiles sinnvoll.

---

## Author Attribution (Dual-Field Strategy)

### Problem: Inkonsistente Autoren-Attribution

**Vor der Dual-Field Strategy:**

```typescript
// kanbanStore.svelte.ts - Nutzt nur pubkey
const author = authStore.getPubkey() || 'anonymous';
const board = new Board({ name, author });

// CardDetailsDialog.svelte - Nutzt komplexe Fallback-Chain
const author = authStore.getUserName() || authStore.getDisplayName() || authStore.getPubkey() || 'anonymous';
```

**Problem:**
- ❌ Inkonsistent: Ein Store speichert nur pubkey, UI nutzt Name
- ❌ UI zeigt Mix aus Namen ("Alice") und Hex-Keys ("0a1b2c3d...")
- ❌ Nach Browser-Reload: authorName ist weg (nicht persistiert)
- ❌ Keine einheitliche API für Author-Attribution

### Lösung: Dual-Field Strategy

Die `getAuthorAttribution()` Methode implementiert ein **konsistentes Pattern** für alle Entities (Board, Card, Comment):

```typescript
public getAuthorAttribution(): { 
    pubkey: string | null; 
    displayName: string | null 
}
```

**Rückgabewert:**
```typescript
{
    pubkey: "0a1b2c3d4e5f...",  // ← Nostr Identity (HEX, REQUIRED)
    displayName: "Alice"        // ← UI Display Name (OPTIONAL)
}
```

### Verwendung in BoardStore

```typescript
// src/lib/stores/kanbanStore.svelte.ts

public createBoard(name: string, description?: string): string {
    const { pubkey, displayName } = authStore.getAuthorAttribution();
    
    const board = new Board({
        name,
        description,
        author: pubkey || 'anonymous',      // ← REQUIRED für Nostr
        authorName: displayName             // ← OPTIONAL für UI (kann null sein)
    });
    
    this.board = board;
    this.triggerUpdate();
    return board.id;
}

public createCard(columnId: string, heading: string): string {
    const { pubkey, displayName } = authStore.getAuthorAttribution();
    
    const column = this.board.findColumn(columnId);
    const card = new Card({
        heading,
        author: pubkey || 'anonymous',
        authorName: displayName
    });
    
    column?.addCard(card);
    this.triggerUpdate();
    return card.id;
}

public async addComment(cardId: string, text: string): Promise<void> {
    const { pubkey, displayName } = authStore.getAuthorAttribution();
    
    const result = this.board.findCardAndColumn(cardId);
    if (!result) return;
    
    const { card } = result;
    card.addComment(text, pubkey || 'anonymous', displayName);
    
    this.triggerUpdate();
}
```

### Verwendung in UI

```svelte
<!-- Card.svelte - Zeige Author Name -->
<script lang="ts">
    import { authStore } from '$lib/stores/authStore.svelte';
    
    let { card } = $props();
    
    // Nutze authorName ODER lade via pubkey
    let authorDisplay = $derived(
        card.authorName || authStore.getDisplayNameForPubkey(card.author)
    );
</script>

<div class="card-footer">
    <p class="text-sm text-muted-foreground">
        Von: {authorDisplay}
    </p>
</div>
```

```svelte
<!-- CardDetailsDialog.svelte - Kommentar-Liste -->
{#each card.comments as comment}
    <div class="comment">
        <p class="comment-author">
            {#if comment.authorName}
                {comment.authorName}                                    <!-- ← Sofort lesbar -->
            {:else}
                {authStore.getDisplayNameForPubkey(comment.author)}     <!-- ← Async geladen -->
            {/if}
        </p>
        <p class="comment-text">{comment.text}</p>
    </div>
{/each}
```

### TypeScript Interfaces

```typescript
// src/lib/classes/BoardModel.ts

export interface Comment extends NostrElement {
    text: string;
    author: string;         // ← REQUIRED: Nostr pubkey (hex)
    authorName?: string;    // ← OPTIONAL: Display name for UI
    createdAt: string;
}

export interface CardProps {
    id?: string;
    heading: string;
    content?: string;
    author?: string;        // ← REQUIRED: Nostr pubkey (hex)
    authorName?: string;    // ← OPTIONAL: Display name for UI
    // ...
}

export interface BoardProps {
    id?: string;
    name: string;
    description?: string;
    author?: string;        // ← REQUIRED: Nostr pubkey (hex)
    authorName?: string;    // ← OPTIONAL: Display name for UI
    // ...
}
```

### Backward Compatibility

**Alte Boards ohne `authorName` funktionieren weiter:**

```typescript
// Alte Boards haben NUR author (pubkey)
const oldBoard = {
    id: '123',
    name: 'Old Board',
    author: '0a1b2c3d...',
    // authorName: undefined  ← Fehlt!
};

// UI zeigt trotzdem Name (via async fetch)
const displayName = oldBoard.authorName || authStore.getDisplayNameForPubkey(oldBoard.author);
// → "Alice" (async geladen) oder "0a1b2c3d..." (fallback)
```

**Optional: Migration für bessere Performance**

```typescript
// Phase 3: Comment-Migration (Optional)
// Reichert alte Comments mit authorName an
async function enrichOldComments(board: Board): Promise<void> {
    for (const column of board.columns) {
        for (const card of column.cards) {
            for (const comment of card.comments) {
                if (!comment.authorName && comment.author) {
                    // Lade Name asynchron
                    const name = await authStore.getDisplayNameForPubkey(comment.author);
                    
                    // Speichere in Comment (nur wenn nicht "0a1b...")
                    if (!name.startsWith('0')) {
                        comment.authorName = name;
                    }
                }
            }
        }
    }
    
    // Save enriched board
    boardStore.triggerUpdate();
}
```

### Vorteile der Dual-Field Strategy

| Vorteil | Beschreibung |
|---------|-------------|
| ✅ **Konsistenz** | Ein API-Aufruf für beide Felder |
| ✅ **Lesbarkeit** | UI zeigt "Alice" statt "0a1b2c3d..." |
| ✅ **Nostr-Compliance** | pubkey bleibt erhalten (REQUIRED) |
| ✅ **Backward Compatible** | authorName ist OPTIONAL |
| ✅ **Performance** | Kein Async-Fetch bei jedem Render |
| ✅ **Einfache Migration** | Bestehende Boards funktionieren |

### Anti-Patterns (NICHT machen!)

```typescript
// ❌ FALSCH - Inkonsistent
const author1 = authStore.getPubkey() || 'anonymous';
const author2 = authStore.getUserName() || authStore.getPubkey() || 'anonymous';

// ❌ FALSCH - Nur Name speichern (keine Nostr-Identity)
const board = new Board({ author: authStore.getUserName() });

// ❌ FALSCH - Beide Felder separat holen
const pubkey = authStore.getPubkey();
const name = authStore.getUserName();

// ✅ RICHTIG - Dual-Field API nutzen
const { pubkey, displayName } = authStore.getAuthorAttribution();
const board = new Board({ 
    author: pubkey || 'anonymous', 
    authorName: displayName 
});
```

---

## API-Referenz

### Public Properties

```typescript
class AuthStore {
    // Reaktive States
    public currentUser: SessionUser | null
    public isAuthenticated: boolean  // $derived
    public isLoading: boolean
    public errorMessage: string | null
}
```

### Login-Methoden

```typescript
// Production
loginWithNip07(): Promise<SessionUser>

// Development ONLY
loginWithNsec(nsec: string): Promise<SessionUser>

// Demo-Modus
createDemoSession(): void

// NIP-46
loginWithNip46(connectionString: string): Promise<SessionUser>   // bunker://
generateNip46QRCode(): Promise<{ url: string; waitForApproval: () => Promise<SessionUser> }>
```

### User-Info Getter

```typescript
// Public Key (Hex)
getPubkey(): string | null

// NPub (Bech32)
getNpub(): string | null

// Display Name (with fallback)
getUserName(): string | null        // Returns profile.name or null
getDisplayName(): string            // Returns profile.name or "Nostr Nutzer" (never null)
getUserInitials(): string           // Returns initials from name or "NN"
getAvatarColor(): string            // Returns consistent Tailwind color class based on pubkey

// 🆕 Author Attribution (DUAL-FIELD STRATEGY)
getAuthorAttribution(): { pubkey: string | null; displayName: string | null }
// Returns BOTH pubkey AND display name for storing in Board/Card/Comment
// Use this when creating boards, cards, or comments to store proper author data

// SSR-Safe Variants (return fallback instead of throwing)
getPubkeySafe(): string | null
getUserNameSafe(): string | null
getDisplayNameSafe(): string        // Returns "Nostr Nutzer" if not initialized
getUserInitialsSafe(): string       // Returns "NN" if not initialized
getAvatarColorSafe(): string        // Returns "bg-slate-500" if not initialized
```

**Verwendung in UI:**
```typescript
// ✅ RICHTIG - Nutze getDisplayName() für UI-Anzeige
<p>{authStore.getDisplayName()}</p>  // "Alice" oder "Nostr Nutzer"

// ✅ RICHTIG - Nutze getUserInitials() für Avatar
<Avatar.Fallback>{authStore.getUserInitials()}</Avatar.Fallback>  // "AL" oder "NN"

// ✅ RICHTIG - Nutze getAvatarColor() für konsistente Farbe
<Avatar.Fallback class={`${authStore.getAvatarColor()} text-white`}>
  {authStore.getUserInitials()}
</Avatar.Fallback>

// 🆕 RICHTIG - Nutze getAuthorAttribution() beim Erstellen von Entities
const { pubkey, displayName } = authStore.getAuthorAttribution();
const board = new Board({
  name: 'My Board',
  author: pubkey || 'anonymous',
  authorName: displayName  // ← kann null sein, wird gespeichert
});

// ❌ FALSCH - Nutze nicht getUserName() direkt in UI (kann null sein)
<p>{authStore.getUserName()}</p>  // Kann leer sein!
```

**Dual-Field Author Attribution Pattern:**

Die neue `getAuthorAttribution()` Methode implementiert das **Dual-Field Strategy Pattern** für konsistente Autoren-Attribution:

```typescript
// 1. Beim Erstellen von Boards
const { pubkey, displayName } = authStore.getAuthorAttribution();
const board = new Board({
  name: 'My Board',
  author: pubkey || 'anonymous',      // ← Nostr Identity (REQUIRED)
  authorName: displayName              // ← UI Display Name (OPTIONAL)
});

// 2. Beim Erstellen von Cards
const { pubkey, displayName } = authStore.getAuthorAttribution();
const card = new Card({
  heading: 'Task',
  author: pubkey || 'anonymous',
  authorName: displayName
});

// 3. Beim Hinzufügen von Comments
const { pubkey, displayName } = authStore.getAuthorAttribution();
const comment = new Comment({
  text: 'Great work!',
  author: pubkey || 'anonymous',
  authorName: displayName
});

// 4. In der UI: Zeige authorName ODER lade Name via pubkey
{#if card.authorName}
  <p>Von: {card.authorName}</p>                           <!-- ← Sofort lesbar -->
{:else}
  <p>Von: {authStore.getDisplayNameForPubkey(card.author)}</p>  <!-- ← Async geladen -->
{/if}
```

**Warum Dual-Field?**
- ✅ **author (pubkey)**: REQUIRED für Nostr-Protocol (Identity, Permissions)
- ✅ **authorName (displayName)**: OPTIONAL für UI (Lesbarkeit, UX)
- ✅ **Backward Compatible**: Alte Boards ohne authorName funktionieren weiter
- ✅ **Consistent API**: Ein Aufruf liefert beide Werte
- ✅ **No Redundancy**: Nur `getAuthorAttribution()` nutzen statt `getPubkey() + getUserName()`

**Migration bestehender Boards:**
```typescript
// Alte Boards haben NUR author (pubkey), kein authorName
// UI kann authorName via getDisplayNameForPubkey() nachladen
if (!card.authorName && card.author) {
  card.authorName = await authStore.getDisplayNameForPubkey(card.author);
  // Optional: Save enriched card back to storage
}


// Display Name
getUserName(): string | null

// Status
getStatus(): {
    isAuthenticated: boolean
    isLoading: boolean
    user: SessionUser | null
    error: string | null
}

// Session-Info (Debug)
getSessionInfo(): {
    isAuthenticated: boolean
    user: any
    session: UserSession | null
}
```

### Session-Management

```typescript
logout(): Promise<void>
updateProfile(profileData: {...}): Promise<void>
verifyNip05(identifier: string): Promise<boolean>
isDemoSessionAllowed(): boolean
```

---

## Security-Rules

### RULE 1: Niemals Private Keys speichern

```typescript
// ❌ FALSCH - SICHERHEITSLECK!
localStorage.setItem('nsec', nsec);
const session = { pubkey, nsec };  // ← nsec NIEMALS speichern!

// ✅ RICHTIG
const session = {
    pubkey,  // ← Nur Public Key!
    npub,
    profile: {...},
    signerType: 'nip07'
};
```

**Warum?** Private Keys in localStorage = **sofortiger Account-Verlust** bei XSS!

### RULE 2: nsec-Login nur in Development

```typescript
// ✅ RICHTIG: Environment-Check
public async loginWithNsec(nsec: string): Promise<SessionUser> {
    if (import.meta.env.PROD) {
        throw new Error('nsec login is disabled in production');
    }
    // ... login logic
}
```

**Implementation:**
- In `vite.config.ts` setze `define: { 'import.meta.env.ALLOW_NSEC': 'false' }` für Production
- Oder: Vollständig entfernen via Tree-Shaking

### RULE 3: Session Expiration

```typescript
// Bei Login
const expires = Date.now() + 7 * 24 * 60 * 60 * 1000;  // 7 Tage

// Bei Restore
if (Date.now() > session.expires) {
    this.logout();  // ← Auto-Logout
}
```

**REGEL 12:** Abgelaufene Sessions MÜSSEN automatisch gelöscht werden.

### RULE 4: Profile Pictures validieren

```typescript
// ✅ RICHTIG: URL-Validierung
function sanitizeImageUrl(url: string): string {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:') return '';  // ← Nur HTTPS!
        return url;
    } catch {
        return '';  // ← Fehlerhafte URL = keine Anzeige
    }
}
```

**REGEL 13:** User-Input (Profile URLs) MUSS validiert werden!

---

## Integration

### Initialisierung in +layout.svelte

```typescript
import { initializeAuth } from '$lib/stores/authStore.svelte';
import { setDefaultRelays } from '$lib/nostr/pool';

// 1. Default-Relays setzen (Profile, NIP-42 AUTH, QR-Relays)
setDefaultRelays(allRelays);

// 2. AuthStore initialisieren (kein ndk-Parameter mehr)
const authStore = initializeAuth();

// 3. Session wiederherstellen
await authStore.restoreSession();
```

**REGEL 14:** Reihenfolge ist **kritisch**: Config → Default-Relays → AuthStore!

### Verwendung in Komponenten

```svelte
<script lang="ts">
    import { authStore } from '$lib/stores/authStore.svelte.ts';
    
    let user = $derived(authStore.currentUser);
    let isLoggedIn = $derived(authStore.isAuthenticated);
    let userName = $derived(authStore.getUserName() || 'Gast');
    
    async function handleLogin() {
        try {
            await authStore.loginWithNip07();
        } catch (error) {
            console.error('Login failed:', error);
        }
    }
</script>

{#if isLoggedIn}
    <div>Eingeloggt als: {userName}</div>
    <button onclick={() => authStore.logout()}>Logout</button>
{:else}
    <button onclick={handleLogin}>Login mit Nostr</button>
{/if}
```

### Autorisierungs-Checks in BoardStore

```typescript
// In BoardStore
import { authStore } from './authStore.svelte';

public addCard(columnId: string, props: CardProps) {
    const signerPubkey = authStore.getPubkey();
    if (!this.board.canAddCard(signerPubkey ?? undefined)) {
        throw new Error('❌ Keine Berechtigung');
    }
    // ... Karte hinzufügen
}
```

**REGEL 15:** ALLE Write-Operationen MÜSSEN `authStore.getPubkey()` für Autorisierung nutzen!

---

## 🔗 Verwandte Dokumentationen

- **[AUTH-UI-COMPONENTS.md](../AUTH-UI-COMPONENTS.md)** — UI-Komponenten (LoginSheet, UserHeader, ProfileEditor)
- **[REACTIVITY.md](../REACTIVITY.md)** — Svelte 5 Runes Pattern
- **[NOSTR-APPLESAUCE.md](../NOSTR-APPLESAUCE.md)** — Signer, Pool, query/publish
- **[UX-RULES.md](../UX-RULES.md)** — shadcn-svelte Guidelines

---

## Zusammenfassung: Kritische Regeln

| Regel | Beschreibung | Severity |
|-------|--------------|----------|
| **REGEL 1** | NIP-07 ist einzige Production-Login-Methode | 🔴 CRITICAL |
| **REGEL 2** | nsec-Login NIEMALS in Production | 🔴 CRITICAL |
| **REGEL 4** | Sessions ohne Private Keys speichern | 🔴 CRITICAL |
| **REGEL 12** | Auto-Logout bei Expiration | 🟠 HIGH |
| **REGEL 13** | User-Input validieren (Profile URLs) | 🟠 HIGH |
| **REGEL 14** | Initialisierung: Config → Default-Relays → AuthStore | 🔴 CRITICAL |

**Ohne diese Regeln: Account-Diebstahl & Security-Breaches! ⚠️**
