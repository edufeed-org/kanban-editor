import { persisted } from "svelte-persisted-store";
import { ExtensionMissingError, ExtensionSigner, NostrConnectSigner, PrivateKeySigner } from "applesauce-signers";
import * as nip19 from "nostr-tools/nip19";
import { get } from 'svelte/store'
import { SvelteMap } from 'svelte/reactivity';

import { settingsStore } from "./settingsStore.svelte.js";
import { toast } from "svelte-sonner";
import { currentSigner, setSigner } from "$lib/nostr/signer.svelte";
import { defaultRelays, pool, publish, query } from "$lib/nostr/pool";
import { EVENT_KINDS } from "$lib/utils/nostrEvents";

export interface UserSession {
  pubkey: string;
  npub: string;
  profile: {
    name?: string;
    about?: string;
    picture?: string;
    nip05?: string;
    lud16?: string;
  };
  signerType: "nip07" | "nsec" | "nip46" | "demo";
  lastLogin: number;
  expires: number;
}

/** Parsed kind 0 content */
export type NostrProfile = UserSession["profile"] & {
  image?: string;
  display_name?: string;
  displayName?: string;
  [key: string]: unknown;
};

/** The logged-in user (also the shape the login methods resolve with) */
export interface SessionUser {
  pubkey: string;
  npub: string;
  profile?: NostrProfile;
}

/** Event kinds this app signs, plus NIP-44 for encrypted boards; requested up front from NIP-46 signers */
export const NIP46_PERMISSIONS = [
  ...NostrConnectSigner.buildSigningPermissions([
    ...new Set([
      ...Object.values(EVENT_KINDS),
      // signed outside nostrEvents.ts: profile, presence, relay auth, NIP-51 sets, long-form export, AMB, communities, snapshots,
      // gift-wrap seal and wrap for board keys (the wrap is signed by a throwaway key, listed for completeness)
      // and git issues opened from the board (1621, NIP-34)
      0, 13, 1059, 1621, 20000, 22242, 30000, 30023, 30142, 30222, 30303,
    ]),
  ]),
  'nip44_encrypt',
  'nip44_decrypt',
];

/** Newest kind 0 of a pubkey, parsed; undefined when none or malformed */
const PROFILE_RETRY_MS = 15_000;
const PROFILE_STORAGE_KEY = 'kanban-profiles';
const PROFILE_STORAGE_MAX = 500;

/** Profiles from earlier sessions (public kind 0 data): shown at once, refreshed by the first fetch of a session */
function loadStoredProfiles(): Record<string, NostrProfile> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PROFILE_STORAGE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveStoredProfiles(profiles: Record<string, NostrProfile>): void {
  try {
    // the newest entries are last: keep the last PROFILE_STORAGE_MAX
    const kept = Object.fromEntries(Object.entries(profiles).slice(-PROFILE_STORAGE_MAX));
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(kept));
  } catch {
    // storage full or unavailable: profiles still load from the relays
  }
}
const PROFILE_ATTEMPTS = 4;

async function fetchProfile(pubkey: string, requireRelay = false): Promise<NostrProfile | undefined> {
  const events = await query({ kinds: [0], authors: [pubkey] }, { requireRelay });
  const newest = events.reduce<(typeof events)[number] | undefined>(
    (a, e) => (!a || e.created_at > a.created_at ? e : a),
    undefined
  );
  if (!newest) return undefined;
  try {
    return JSON.parse(newest.content);
  } catch (error) {
    console.warn(`⚠️ Malformed profile for ${pubkey}:`, error);
    return undefined;
  }
}

async function toSessionUser(pubkey: string): Promise<SessionUser> {
  return { pubkey, npub: nip19.npubEncode(pubkey), profile: await fetchProfile(pubkey) };
}

/** Publish the offline queue right away instead of waiting for the periodic sync */
async function syncQueuedEvents(): Promise<void> {
  try {
    const { getSyncManager } = await import('./syncManager.svelte.js');
    getSyncManager().syncQueue().catch((error) => console.warn('[AuthStore] ⚠️ Queue sync failed:', error));
  } catch (error) {
    console.warn('[AuthStore] ⚠️ Queue sync skipped:', error);
  }
}

/** The stored session names another key than the signer holds */
class SessionKeyMismatchError extends Error {}

/**
 * Extension signer bound to the session's pubkey (restored session or fresh login). Checked on every use: the key the
 * extension reports before signing (applesauce caches it after the first success, so this catches a late or
 * tampered start), and the pubkey of every event it returns (catches an account switch in the extension
 * mid-session). Another key calls `onMismatch` and throws, so the event is never published.
 */
class SessionExtensionSigner extends ExtensionSigner {
  constructor(private readonly expected: string, private readonly onMismatch: () => void) {
    super();
  }
  async getPublicKey(): Promise<string> {
    const pubkey = await super.getPublicKey();
    if (pubkey !== this.expected) {
      this.onMismatch();
      throw new SessionKeyMismatchError("NIP-07 pubkey does not match the stored session");
    }
    return pubkey;
  }
  async signEvent(template: Parameters<ExtensionSigner["signEvent"]>[0]) {
    await this.getPublicKey();
    const event = await super.signEvent(template);
    if (event.pubkey !== this.expected) {
      this.onMismatch();
      throw new SessionKeyMismatchError("NIP-07 extension signed with another account than the session's");
    }
    return event;
  }
}

export class AuthStore {
  private sessionStore = persisted<UserSession | null>(
    "nostr-user-session",
    null
  );

  public currentUser = $state<SessionUser | null>(null);
  public isAuthenticated = $derived(!!this.currentUser);
  public isLoading = $state(false);
  public errorMessage = $state<string | null>(null);
  
  // pubkey → kind 0 profile (null: fetching or none); SvelteMap, so names and pictures re-render once loaded
  private userProfileCache = new SvelteMap<string, NostrProfile | null>();
  private storedProfiles = loadStoredProfiles();
  private profileFetches = new Set<string>(); // pubkeys with a profile fetch running or done

  /** Cancels a pending nostrconnect (QR) wait */
  private qrAbort: AbortController | null = null;
  
  constructor() {
    // ℹ️ restoreSessionOrCreateDemo ist jetzt async
    // Wird von +layout.svelte aufgerufen als await initializeAuth().restoreSession()
    
    // 🚨 CRITICAL: Pre-emptively check for invalid nsec sessions on construction
    // This catches stale sessions before any rendering happens
    if (typeof window !== 'undefined') {
      const storedSession = get(this.sessionStore);
      if (storedSession && storedSession.signerType === 'nsec') {
        const savedNsec = sessionStorage.getItem('nostr-nsec-temp');
        if (!savedNsec) {
          console.log(`🚨 [Constructor] Found stale ${storedSession.signerType} session without nsec - clearing immediately`);
          this.sessionStore.set(null);
          localStorage.removeItem('nostr-user-session');
          this.currentUser = null;
        }
      }
    }
  }

  /**
   * 🔄 Stelle Session wieder her oder erstelle Demo-Session
   * MUSS von +layout.svelte nach initializeAuth() aufgerufen werden!
   * 
   * @example
   * const authStore = initializeAuth();
   * await authStore.restoreSession();  // ← WICHTIG!
   */
  public async restoreSession(): Promise<void> {
    return this.restoreSessionOrCreateDemo();
  }

  /**
   * NIP-07 Browser Extension Login
   */
  public async loginWithNip07(): Promise<SessionUser> {
    try {
      this.isLoading = true;

      if (!window.nostr) {
        const message = 'Nostr-Browser-Extension nicht gefunden.';
        toast.error(message, {
          description: 'Installiere Alby oder nos2x.',
        });
        return Promise.reject(message);
      }

      const pubkey = await new ExtensionSigner().getPublicKey();
      // bound to the account that logged in: an account switch in the extension ends the session
      setSigner(new SessionExtensionSigner(pubkey, () => this.endSessionOnKeyMismatch())); // before the profile query: AUTH-protected relays need it
      const user = await toSessionUser(pubkey);

      this.currentUser = user;

      await this.saveSession(user, "nip07");
      void syncQueuedEvents();

      // 🔗 Nach erfolgreichem Login: Boards aus Nostr laden & Live-Subscription starten
      try {
        const { boardStore } = await import('./kanbanStore.svelte.js');
        // Board-Author ggf. aktualisieren
        boardStore.updateBoardAuthor?.();
        
        // 🆕 DEMO-BOARD MIGRATION: Vollständige Board-Migration nach Login
        await boardStore.onAuthChanged?.();
        
        await boardStore.loadBoardsFromNostrForCurrentUser?.();
        boardStore.subscribeToBoardUpdatesForCurrentUser?.();
        console.log('[AuthStore] ✅ Boards synced from Nostr after NIP-07 login');
      } catch (error) {
        console.warn('[AuthStore] ⚠️ Failed to sync boards from Nostr after NIP-07 login:', error);
      }

      return user;
    } catch (error) {
      const { message = 'NIP-07 Login fehlgeschlagen' } = error as Error;
      toast.error(message);
      return Promise.reject(message);
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Private Key (nsec) Login - DEVELOPMENT ONLY!
   */
  public async loginWithNsec(nsec: string): Promise<SessionUser> {
    try {
      // TODO: Check if in development environment and throw error if not

      this.isLoading = true;

      if (!nsec.startsWith("nsec1") || nsec.length !== 63) {
        const errorMessage = "Ungültiges nsec-Format";
        toast.error("Ungültiges nsec-Format", {
          description: "nsec muss mit 'nsec1' beginnen und 63 Zeichen lang sein.",
        });
        return Promise.reject(errorMessage);
      }

      const signer = PrivateKeySigner.fromKey(nsec);
      const pubkey = await signer.getPublicKey();
      setSigner(signer); // before the profile query: AUTH-protected relays need it
      const user = await toSessionUser(pubkey);

      this.currentUser = user;

      await this.saveSession(user, "nsec");
      
      // � WICHTIG: nsec temporär in sessionStorage speichern (für Reload-Recovery)
      // ⚠️ ACHTUNG: sessionStorage wird bei Tab-Schließung geleert (=sicher für Development)
      sessionStorage.setItem("nostr-nsec-temp", nsec);
      console.log("💾 nsec temporarily stored in sessionStorage (cleared on tab close)");
      void syncQueuedEvents();

      
      // 🔗 Nach erfolgreichem nsec-Login: Demo-Board Migration & Nostr Sync
      try {
        const { boardStore } = await import('./kanbanStore.svelte.js');
        boardStore.updateBoardAuthor?.();
        
        // 🆕 DEMO-BOARD MIGRATION: Vollständige Board-Migration nach Login
        await boardStore.onAuthChanged?.();
        
        await boardStore.loadBoardsFromNostrForCurrentUser?.();
        boardStore.subscribeToBoardUpdatesForCurrentUser?.();
        console.log('[AuthStore] ✅ Boards synced from Nostr after nsec login');
      } catch (error) {
        console.warn('[AuthStore] ⚠️ Failed to sync boards from Nostr after nsec login:', error);
      }
      
      return user;
    } catch (error) {
      const { message = 'Nsec login fehlgeschlagen' } = error as Error;
      toast.error(message);
      return Promise.reject(message);
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * NIP-46 Remote Signing - FUTURE
   */
  public async loginWithNip46(connectionString: string): Promise<SessionUser> {
    try {
      this.isLoading = true;
      this.errorMessage = null;

      if (!connectionString || connectionString.trim() === '') {
        const message = 'Bitte gib eine gültige Bunker-Verbindungszeichenfolge ein.';
        toast.error(message);
        return Promise.reject(message);
      }
      // NIP-46 relays come from the URI; they are no default relays, so authOpts() sends them no AUTH
      const signer = await NostrConnectSigner.fromBunkerURI(connectionString.trim(), {
        pool,
        permissions: NIP46_PERMISSIONS,
        onAuth: async (url) => {
          // Auth-URL kommt vom Bunker: nur https öffnen (kein javascript:/data:)
          if (/^https:\/\//i.test(url)) window.open(url, "auth", "width=600,height=600");
          else console.warn('[Auth] NIP-46 auth URL abgelehnt (kein https):', url);
        },
      });
      const pubkey = await signer.getPublicKey();
      setSigner(signer); // before the profile query: AUTH-protected relays need it
      const user = await toSessionUser(pubkey);

      this.currentUser = user;
      await this.saveSession(user, "nip46");
      void syncQueuedEvents();


      try {
        const { boardStore } = await import('./kanbanStore.svelte.js');
        boardStore.updateBoardAuthor?.();
        
        // 🆕 DEMO-BOARD MIGRATION: Vollständige Board-Migration nach Login
        await boardStore.onAuthChanged?.();
        
        await boardStore.loadBoardsFromNostrForCurrentUser?.();
        boardStore.subscribeToBoardUpdatesForCurrentUser?.();
        console.log('[AuthStore] ✅ Boards synced from Nostr after NIP-46 login');
      } catch (error) {
        console.warn('[AuthStore] ⚠️ Failed to sync boards from Nostr after NIP-46 login:', error);
      }

      return user
     } catch (error) {
      const { message = 'NIP-46 Login fehlgeschlagen' } = error as Error;
      this.errorMessage = message;
      toast.error(message)
      return Promise.reject(error);
    } finally {
      this.isLoading = false;
    }
  }

  /**
   * Generate NIP-46 QR Code for Mobile App Login
   * Creates a nostrconnect URL that can be scanned by mobile apps (Amber, etc.)
   * Returns the URL and waits for approval
   */
  public async generateNip46QRCode(): Promise<{
    url: string;
    waitForApproval: () => Promise<SessionUser | null>;
  }> {
    try {
      this.isLoading = true;
      this.errorMessage = null;

      // A new QR code replaces the previous one: stop listening for it
      this.qrAbort?.abort();
      const abort = (this.qrAbort = new AbortController());

      const relays = defaultRelays().filter((url) => url.startsWith('wss://'));
      console.log('[AuthStore] Using relays for NIP-46:', relays);

      // Ephemeral client keypair; the remote signer answers on these relays through the shared pool
      const remoteSigner = new NostrConnectSigner({ relays, pool });
      const nostrconnectUrl = remoteSigner.getNostrConnectURI({
        name: 'Kanban Board',
        url: window.location.origin,
        permissions: NIP46_PERMISSIONS,
      });
      // Listen from now on so an approval right after scanning is not missed
      const connected = remoteSigner.waitForSigner(abort.signal);
      connected.catch(() => {}); // handled in waitForApproval; avoids an unhandled rejection when never awaited

      console.log('🔗 Generated nostrconnect URL:', nostrconnectUrl.substring(0, 80) + '...');
      this.isLoading = false;

      return {
        url: nostrconnectUrl,
        waitForApproval: async () => {
          console.log('[AuthStore] Waiting for mobile approval...');
          this.isLoading = true;
          try {
            try {
              await connected;
            } catch (error) {
              if (abort.signal.aborted) return null; // superseded by a newer QR code: not an error
              throw error;
            }
            console.log('[AuthStore] Mobile approval received!');

            const pubkey = await remoteSigner.getPublicKey();
            setSigner(remoteSigner);
            const user = await toSessionUser(pubkey);
            this.currentUser = user;
            await this.saveSession(user, "nip46");
            void syncQueuedEvents();

            try {
              const { boardStore } = await import('./kanbanStore.svelte.js');
              boardStore.updateBoardAuthor?.();
              await boardStore.onAuthChanged?.();
              await boardStore.loadBoardsFromNostrForCurrentUser?.();
              boardStore.subscribeToBoardUpdatesForCurrentUser?.();
              console.log('[AuthStore] ✅ Boards synced from Nostr after NIP-46 QR login');
            } catch (error) {
              console.warn('[AuthStore] ⚠️ Failed to sync boards from Nostr after NIP-46 QR login:', error);
            }

            return user;
          } finally {
            if (this.qrAbort === abort) this.qrAbort = null;
            this.isLoading = false;
          }
        }
      };
    } catch (error) {
      this.isLoading = false;
      const { message = 'NIP-46 QR generation failed' } = error as Error;
      this.errorMessage = message;
      console.error('[AuthStore] QR generation error:', error);
      toast.error(message);
      return Promise.reject(error);
    }
  }

  /**
   * Logout - Clear auth state but keep instance alive for reactive UI
   * 
   * 🔴 CRITICAL FIX (25.11.2025):
   * Do NOT call AuthStoreWrapper.reset() here - that breaks reactive $derived values!
   * Reactive components use $derived(authStore.isAuthenticated) which depends on getInstance()
   * If instance is destroyed, components can't update to reflect logged-out state
   * Solution: Only clear state (currentUser, signer, profileCache) and keep instance alive
   * This allows $derived to reactively update and UI shows login state again
   */
  public async logout(): Promise<void> {
    this.currentUser = null;
    this.userProfileCache.clear(); this.profileFetches.clear(); // Clear profile cache to prevent data leaks
    this.qrAbort?.abort();
    const signer = currentSigner();
    if (signer instanceof NostrConnectSigner) void signer.close();
    setSigner(null);

    this.sessionStore.set(null);
    
    // 🔑 Clear nsec from sessionStorage on logout (security)
    sessionStorage.removeItem("nostr-nsec-temp");
    



    // ✅ IMPORTANT: Do NOT call AuthStoreWrapper.reset() here!
    // This would destroy the instance and break reactive $derived values
    // State is already cleared above (currentUser = null)
    // UI will reactively update because currentUser changed

    console.log("🚪 User logged out - state cleared, instance preserved for reactive UI");
  }

  /** The signer holds another key than the session: end it like a user logout (auth state, then the board UI). */
  private endSessionOnKeyMismatch(): void {
    void this.logout(); // synchronous up to its end: nothing is attributed to this session afterwards
    import('./kanbanStore.svelte.js')
      .then(({ boardStore }) => boardStore.invalidateDemoBoardCache?.())
      .catch((error) => console.warn('[AuthStore] ⚠️ Board UI reset after key mismatch failed:', error));
  }

  /**
   * Save Session (ohne Private Keys!)
   */
  private async saveSession(
    user: SessionUser,
    signerType: "nip07" | "nsec" | "nip46"
  ): Promise<void> {
    const session: UserSession = {
      pubkey: user.pubkey,
      npub: user.npub,
      profile: {
        name: user.profile?.name,
        about: user.profile?.about,
        picture: user.profile?.picture || user.profile?.image,
        nip05: user.profile?.nip05,
        lud16: user.profile?.lud16,
      },
      signerType,
      lastLogin: Date.now(),
      expires: Date.now() + 7 * 24 * 60 * 60 * 1000, // 7 Tage
    };

    this.sessionStore.set(session);
    console.log(`💾 Session saved for ${user.profile?.name || "Anonymous"}`);
  }

  /**
   * Restore Session or stay logged out
   * 🎯 NEUES VERHALTEN:
   * - Existierende Session? → Restore + Signer rekonstruieren
   * - Keine Session? → Bleibe ausgeloggt (User kann explizit Demo starten)
   * - Demo nur wenn config.allow_demo_session.enabled = true
   */
  private async restoreSessionOrCreateDemo(): Promise<void> {
    try {
      const stored = this.getStoredSession();

      // Fall 1: Session vorhanden
      if (stored && Object.keys(stored).length > 0) {
        if (Date.now() > stored.expires) {
          console.log("⏰ Session expired");
          this.sessionStore.set(null);
          this.currentUser = null;
          return;
        }

        // Stored sessions are untrusted: an unknown signer type, or a demo session the config does not allow (or
        // with a non-demo pubkey), is dropped instead of restored without a signer
        const known = ["nip07", "nsec", "nip46", "demo"].includes(stored.signerType);
        const demoOk = stored.signerType !== "demo" || (this.isDemoSessionAllowed() && /^demo-/.test(stored.pubkey));
        if (!known || !demoOk) {
          console.warn(`⚠️ Stored session with signer type ${JSON.stringify(stored.signerType)} not restored`);
          await this.logout();
          return;
        }

        // NIP-46: restored WITHOUT a signer and WITHOUT any pubkey check (the bunker is not reconnected after a
        // reload), so this session is unverified and display-only; nothing can be signed until a new login.
        // Changing this is a pending product decision.

        // CRITICAL PRE-CHECK: For nsec logins, verify nsec exists in sessionStorage
        // If not found, logout immediately before attempting any restoration
        if (stored.signerType === "nsec") {
          const savedNsec = sessionStorage.getItem("nostr-nsec-temp");
          if (!savedNsec) {
            console.log(`⚠️ nsec session found but nsec missing in sessionStorage - logging out`);
            
            // Clear session completely - both in-memory and persisted storage
            this.currentUser = null;
            setSigner(null);
            this.userProfileCache.clear(); this.profileFetches.clear();
            this.sessionStore.set(null);
            
            // Force clear localStorage to ensure persisted store syncs
            if (typeof window !== 'undefined') {
              localStorage.removeItem('nostr-user-session');
            }
            
            
            console.log('🚪 User logged out - session cleared from all storages');
            return;
          }
        }

        // �🔑 KRITISCH: Signer rekonstruieren basierend auf signerType
        let signer: ExtensionSigner | PrivateKeySigner | null = null;
        
        if (stored.signerType === "nip07") {
          console.log("🔄 Rekonstruiere NIP-07 Signer nach Page Reload...");
          try {
            // Set before verifying: an extension that injects window.nostr late is verified on first use
            signer = new SessionExtensionSigner(stored.pubkey, () => this.endSessionOnKeyMismatch());
            setSigner(signer);
            await signer.getPublicKey();
            console.log("✅ NIP-07 Signer successfully reconnected!");

            // ℹ️ Note: BoardStore will load boards from Nostr when initializeNostr() is called
            // Don't do it here - avoid duplicate loading and race conditions

          } catch (error) {
            console.warn("⚠️ NIP-07 Signer rekonstruktion fehlgeschlagen:", error);
            // another key: the signer already dropped the session
            if (error instanceof SessionKeyMismatchError) return;
            signer = null;
            // A missing extension may still inject late; any other failure must not sign
            if (!(error instanceof ExtensionMissingError)) setSigner(null);
          }
        } else if (stored.signerType === "nsec") {
          // 🔑 nsec-Restore: Nur wenn es noch im sessionStorage ist
          console.log(`🔄 Versuch nsec-Signer nach Page Reload zu rekonstruieren...`);
          const savedNsec = sessionStorage.getItem("nostr-nsec-temp");
          
          if (savedNsec) {
            try {
              signer = PrivateKeySigner.fromKey(savedNsec);
              if ((await signer.getPublicKey()) !== stored.pubkey) {
                throw new Error(`nsec pubkey mismatch`);
              }
              setSigner(signer);
              console.log(`✅ nsec Signer successfully reconnected!`);
              

              // ℹ️ Note: BoardStore will load boards from Nostr when initializeNostr() is called
              // Don't do it here - avoid duplicate loading and race conditions

            } catch (error) {
              // the held key is not the session's (tampered session) or unusable: never restore that pubkey
              console.warn(`⚠️ nsec Signer rekonstruktion fehlgeschlagen - logging out:`, error);
              await this.logout();
              return;
            }
          }
          
          // 🚪 CRITICAL: If nsec not found in sessionStorage, logout completely
          if (!savedNsec) {
            console.log(`⚠️ nsec not found in sessionStorage - logging out completely`);
            this.sessionStore.set(null);
            this.currentUser = null;
            return;
          }
        }

        // Für Demo-Sessions: Nicht neu laden, einfach direkt set
        if (stored.signerType === "demo") {
          this.currentUser = {
            pubkey: stored.pubkey,
            npub: stored.npub,
            profile: stored.profile
          };
          console.log(`✅ Demo-Session wiederhergestellt: ${stored.profile.name}`);
          return;
        }

        // Für echte Nostr-Sessions: Profil aus der Session (kein Netzwerk nötig)
        this.currentUser = { pubkey: stored.pubkey, npub: stored.npub, profile: stored.profile };
        if (signer) void syncQueuedEvents();

        console.log(
          `🔄 Session restored for ${stored.profile.name || "Anonymous"}`
        );

        // ✅ Signer wurde bereits oben rekonstruiert!
        
        // 🔗 KRITISCH: Boards nach Session-Restore laden
        // Ohne dies verliert der User nach Refresh alle gefolgten Boards!
        try {
          const { boardStore } = await import('./kanbanStore.svelte.js');
          console.log('🔄 Triggering board reload after session restore...');
          await boardStore.onAuthChanged?.();

          // 🧠 Zusätzlich: Owned-Boards aus Nostr laden + Live-Subscriptions starten.
          // initializeNostr() kann vor restoreSession laufen und dann wegen fehlendem Pubkey einmalig skippen.
          await boardStore.loadBoardsFromNostrForCurrentUser?.();
          boardStore.subscribeToBoardUpdatesForCurrentUser?.();

          console.log('✅ Boards reloaded after session restore');
        } catch (error) {
          console.warn('⚠️ Failed to reload boards after session restore:', error);
        }
        
        return;
      }

      // Fall 2: Keine Session vorhanden → User bleibt ausgeloggt
      console.log("👤 Keine Session gefunden → User ist ausgeloggt");
      this.currentUser = null;

    } catch (error) {
      console.error("Failed to restore session:", error);
      this.sessionStore.set(null);
      this.currentUser = null; // Ausgeloggt bei Error
    }
  }

  /**
   * PUBLIC: Erstelle Demo-Session für Anonymous User
   * 🎯 Wird vom User explizit ausgelöst (Button in Sidebar)
   * Gibt dem User eine lokale Identity (demo-xxxx)
   * 
   * @throws Error wenn config.allow_demo_session.enabled = false
   */
  public createDemoSession(): void {
    // 🔐 CHECK: Ist Demo in Config aktiviert?
    const isDemoAllowed = this.isDemoSessionAllowed();
    if (!isDemoAllowed) {
      throw new Error("Demo sessions are disabled in configuration");
    }

    const demoId = `demo-${Math.random().toString(36).slice(2, 10)}`;
    const demoSession: UserSession = {
      pubkey: demoId,
      npub: `npub_demo_${demoId.slice(5)}`,
      profile: {
        name: "Demo User",
        about: "Local demo session"
      },
      signerType: "demo",
      lastLogin: Date.now(),
      expires: Date.now() + 30 * 24 * 60 * 60 * 1000 // 30 Tage Demo
    };

    this.sessionStore.set(demoSession);
    
    // Demo-User ohne Signer
    this.currentUser = {
      pubkey: demoId,
      npub: demoSession.npub,
      profile: demoSession.profile
    };

    console.log(`✅ Demo-Session erstellt: ${demoId}`);
    console.log(`   User kann lokal Boards anlegen und bearbeiten`);
    console.log(`   Nach Login → echte Nostr-Session mit gleicher Validierung`);
  }

  /**
   * Check ob Demo-Sessions in der Config aktiviert sind
   * Liest aus config.json: allow_demo_session.enabled
   * 
   * IMPORTANT: Diese Funktion macht einen synchronen Check auf localStorage.
   * Bei erstem Call wird Config möglicherweise noch nicht geladen sein.
   * Bei Button-Click ist sie aber garantiert geladen.
   */
  public isDemoSessionAllowed(): boolean {
    if (typeof window === 'undefined') return false;
    
    try {
      // Versuche aus gecachter Config zu lesen (von SettingsStore)
      // localStorage Schlüssel: 'kanban-config'
      const cachedConfig = localStorage.getItem('kanban-config');
      if (cachedConfig) {
        try {
          const config = JSON.parse(cachedConfig);
          const demoAllowed = config?.allow_demo_session?.enabled;
          
          if (typeof demoAllowed === 'boolean') {
            console.log(`ℹ️  Demo sessions: ${demoAllowed ? 'enabled ✅' : 'disabled ❌'}`);
            return demoAllowed;
          }
        } catch (parseErr) {
          console.error("Failed to parse cached config:", parseErr);
        }
      }

      // Fallback: Wenn keine Config vorhanden: Default auf false (sicherer)
      // DEBUG: Zeige dass wir nachschlagen müssen
      console.log('ℹ️  Demo sessions: config not yet in localStorage (being loaded async)');
      return false;
    } catch (error) {
      console.error("Error checking demo session config:", error);
      return false;
    }
  }

  /**
   * Get stored session
   */
  private getStoredSession(): UserSession | null {
    const stored = get(this.sessionStore);
    return stored ? JSON.parse(JSON.stringify(stored)) : null;
  }

  /**
   * Update Profile (Kind 0)
   * 🎯 Für Demo-User: Lokal updaten, für Nostr-User: auf Relay publizieren
   */
  public async updateProfile(profileData: {
    name?: string;
    about?: string;
    picture?: string;
    nip05?: string;
    lud16?: string;
  }): Promise<void> {
    if (!this.currentUser) {
      throw new Error("No user session");
    }

    try {
      if (!this.currentUser.profile) {
        this.currentUser.profile = {};
      }

      Object.assign(this.currentUser.profile, profileData);

      // Nur für echte Nostr-User publizieren (nicht für Demo)
      const session = this.getStoredSession();
      if (session?.signerType !== "demo" && currentSigner()) {
        await publish({
          kind: 0,
          content: JSON.stringify(this.currentUser.profile),
          tags: [],
          created_at: Math.floor(Date.now() / 1000),
        });
      }

      const session2 = this.getStoredSession();
      if (session2) {
        session2.profile = { ...session2.profile, ...profileData };
        this.sessionStore.set(session2);
      }

      console.log("✅ Profile updated");
    } catch (error) {
      console.error("Failed to update profile:", error);
      throw error;
    }
  }

  /**
   * Verify NIP-05
   */
  public async verifyNip05(identifier: string): Promise<boolean> {
    if (!this.currentUser) return false;

    try {
      const [user, domain] = identifier.split("@");

      const response = await fetch(
        `https://${domain}/.well-known/nostr.json?name=${user}`
      );

      if (!response.ok) return false;

      const data = await response.json();

      return data.names[user] === this.currentUser.pubkey;
    } catch {
      return false;
    }
  }

  /**
   * 🔑 Get current user's public key (Hex format)
   */
  public getPubkey(): string | null {
    return this.currentUser?.pubkey ?? null;
  }

  /**
   * 🔑 Get current user's npub (Bech32 format)
   */
  public getNpub(): string | null {
    return this.currentUser?.npub ?? null;
  }

  /**
   * 👤 Get current user's display name
   * Returns the profile name if available, otherwise null
   */
  public getUserName(): string | null {
    return this.currentUser?.profile?.name ?? null;
  }

  /**
   * 👤 Get display name with fallback
   * Returns: profile.name OR "Nostr Nutzer" (never null)
   * Use this for UI display where you always want to show something
   */
  public getDisplayName(): string {
    return this.currentUser?.profile?.name || 'Nostr Nutzer';
  }

  /**
   * � Get Author Attribution (DUAL-FIELD STRATEGY)
   * 
   * Returns BOTH pubkey AND display name for storing in Board/Card/Comment
   * 
   * USE CASES:
   * - Creating new boards: `new Board({ author, authorName, ... })`
   * - Creating new cards: `new Card({ author, authorName, ... })`
   * - Adding comments: `new Comment({ author, authorName, ... })`
   * 
   * RETURN VALUE:
   * {
   *   pubkey: "0a1b2c3d4e5f..." (hex format, REQUIRED for Nostr identity)
   *   displayName: "Alice" | null (UI-friendly name, OPTIONAL)
   * }
   * 
   * BEHAVIOR:
   * - pubkey: ALWAYS present (or null if no session)
   * - displayName: profile.name if available, otherwise null
   * - This enables UI to show readable names while maintaining Nostr identity
   * 
   * STORAGE:
   * - author: string → pubkey (hex) - REQUIRED for Nostr protocol
   * - authorName?: string → displayName - OPTIONAL for UI display
   * 
   * @returns { pubkey: string | null, displayName: string | null }
   * 
   * @example
   * // In BoardStore.createBoard()
   * const { pubkey, displayName } = authStore.getAuthorAttribution();
   * const board = new Board({
   *   name: 'My Board',
   *   author: pubkey || 'anonymous',
   *   authorName: displayName  // ← kann null sein
   * });
   * 
   * @example
   * // In BoardStore.addComment()
   * const { pubkey, displayName } = authStore.getAuthorAttribution();
   * const comment = new Comment({
   *   text: '...',
   *   author: pubkey || 'anonymous',
   *   authorName: displayName
   * });
   * 
   * @example
   * // In UI (Card display)
   * {#if card.authorName}
   *   <p>Von: {card.authorName}</p>
   * {:else}
   *   <p>Von: {authStore.getDisplayNameForPubkey(card.author)}</p>
   * {/if}
   */
  public getAuthorAttribution(): { pubkey: string | null; displayName: string | null } {
    const pubkey = this.getPubkey();
    const displayName = this.getUserName(); // ← Returns null if no name
    
    return { pubkey, displayName };
  }

  /**
   * �🌐 Get display name for ANY pubkey (not just current user)
   * 
   * USE CASES:
   * - Comment authors (show name instead of truncated npub)
   * - Card attendees
   * - Board maintainers
   * - Any Nostr user reference
   * 
   * BEHAVIOR:
   * 1. If current user → return cached name immediately
   * 2. If in cache → return cached name
   * 3. If not cached → fetch from Nostr (async), return truncated npub meanwhile
   * 
   * CACHING:
   * - Profiles are cached in memory (Map<pubkey, name>)
   * - Cache persists during session
   * - Re-fetched on app reload
   * 
   * @param pubkey - Hex pubkey (NOT npub!)
   * @returns Display name or truncated pubkey (e.g. "0a1b2c3d...9e8f")
   * 
   * @example
   * // In component:
   * const authorName = authStore.getDisplayNameForPubkey(comment.author);
   * // Returns: "Alice" (if profile found) or "0a1b2c3d...9e8f" (fallback)
   */
  public getDisplayNameForPubkey(pubkey: string): string {
    if (!pubkey) return 'Anonym';
    
    // 1. Current user? → instant return
    if (this.currentUser?.pubkey === pubkey) {
      return this.getDisplayName();
    }
    
    // 2. In cache? → return cached
    // 3. Not fetched this session → fetch async (non-blocking); a stored profile shows meanwhile
    if (!this.userProfileCache.has(pubkey)) this.fetchUserProfile(pubkey);
    const p = this.profileOf(pubkey);
    const cachedName = p?.display_name || p?.displayName || p?.name;
    if (cachedName) return String(cachedName);
    
    // 4. Meanwhile: return truncated pubkey
    return this.truncatePubkey(pubkey);
  }

  /** This session's profile of a pubkey, else the one stored from an earlier session */
  private profileOf(pubkey: string): NostrProfile | undefined {
    return this.userProfileCache.get(pubkey) ?? this.storedProfiles[pubkey];
  }

  /** Profile picture URL of any pubkey (starts a fetch like getDisplayNameForPubkey); undefined when none. */
  public getPictureForPubkey(pubkey: string): string | undefined {
    if (!pubkey) return undefined;
    const own = this.currentUser?.pubkey === pubkey ? this.currentUser.profile : undefined;
    if (!this.userProfileCache.has(pubkey)) this.fetchUserProfile(pubkey);
    const p = own ?? this.profileOf(pubkey);
    const url = p?.picture || p?.image;
    return typeof url === 'string' && /^https?:\/\//.test(url) ? url : undefined;
  }

  /**
   * 🔍 Fetch user profile from Nostr (async, non-blocking)
   * Caches result in userProfileCache
   * 
   * @private
   */
  private async fetchUserProfile(pubkey: string, attempt = 1): Promise<void> {
    // Called from $derived/templates: a synchronous write to the SvelteMap there throws state_unsafe_mutation,
    // so the in-flight marker lives in a plain Set and the cache is written only after the await
    if (this.userProfileCache.has(pubkey) || (attempt === 1 && this.profileFetches.has(pubkey))) return;
    this.profileFetches.add(pubkey);
    try {
      // requireRelay: a timeout without any answer throws instead of looking like "no profile"
      const profile = (await fetchProfile(pubkey, true)) ?? null;
      this.userProfileCache.set(pubkey, profile); // null: none found, not fetched again
      if (profile) {
        delete this.storedProfiles[pubkey]; // re-insert: moves it to the newest end
        this.storedProfiles[pubkey] = profile;
        saveStoredProfiles(this.storedProfiles);
      }
    } catch (error) {
      console.warn(`⚠️ Failed to fetch profile for ${pubkey}:`, error);
      // flaky connection: ask again after a pause; after the last attempt the next page load asks again
      if (attempt < PROFILE_ATTEMPTS) setTimeout(() => this.fetchUserProfile(pubkey, attempt + 1), PROFILE_RETRY_MS);
    }
  }

  /**
   * 🔤 Truncate pubkey for display
   * Returns: "0a1b2c3d...9e8f" (first 8 + last 4 chars)
   * 
   * @private
   */
  private truncatePubkey(pubkey: string): string {
    if (pubkey.length < 20) return pubkey; // Short = display full
    return `${pubkey.slice(0, 8)}...${pubkey.slice(-4)}`;
  }

  /**
   * 🎨 Get user initials for avatar
   * Returns: Initials from name OR "NN" for "Nostr Nutzer"
   */
  public getUserInitials(): string {
    const name = this.currentUser?.profile?.name;
    if (!name) return 'NN';
    
    const parts = name.split(' ');
    if (parts.length > 1) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.substring(0, 2).toUpperCase();
  }

  /**
   * 🎨 Get consistent avatar color based on user's pubkey
   * Returns: Tailwind CSS class for background color
   * 
   * Uses pubkey for consistent color across all avatar instances
   * (profile sidebar, avatar stack, comments, etc.)
   */
  public getAvatarColor(): string {
    const pubkey = this.currentUser?.pubkey;
    if (!pubkey) return 'bg-slate-500';
    
    const colors = [
      'bg-red-500',
      'bg-blue-500',
      'bg-green-500',
      'bg-yellow-500',
      'bg-purple-500',
      'bg-pink-500',
      'bg-cyan-500',
      'bg-orange-500'
    ];
    
    // Hash über gesamten Pubkey für konsistente Verteilung
    const hash = pubkey.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
    return colors[hash % colors.length];
  }

  /**
   * 📊 Get current auth status
   */
  public getStatus() {
    return {
      isAuthenticated: this.isAuthenticated,
      isLoading: this.isLoading,
      user: this.currentUser,
      error: this.errorMessage
    };
  }

  /**
   * Get session info for debugging
   */
  public getSessionInfo() {
    return {
      isAuthenticated: this.isAuthenticated,
      user: this.currentUser?.profile,
      session: this.getStoredSession(),
    };
  }

  public async fetchProfileFromPubkey(pubkey: string): Promise<NostrProfile | undefined> {
    const profile = await fetchProfile(pubkey);
    if (!profile) console.warn(`⚠️ Profile not found for ${pubkey}`);
    return profile;
  }

}

/**
 * ✅ Singleton Pattern mit Init-Guard
 * authStore ist IMMER definiert, wird aber erst bei initializeAuth() vollständig initialisiert
 */
class AuthStoreWrapper {
  private static instance: AuthStore | null = null;
  private static initialized = false;

  static getInstance(): AuthStore {
    if (!this.instance) {
      throw new Error(
        '❌ authStore not initialized! Call initializeAuth() from +layout.svelte first.'
      );
    }
    return this.instance;
  }

  /**
   * Sichere Getter-Methode für SSR-Context
   * Gibt null zurück statt Error zu werfen
   */
  static getInstanceSafe(): AuthStore | null {
    return this.instance;
  }

  static initialize(): AuthStore {
    if (!this.instance) {
      console.log('🔄 Creating new AuthStore instance');
      this.instance = new AuthStore();
    }
    this.initialized = true;
    return this.instance;
  }

  static isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * 🆕 Reset method for testing/logout scenarios
   * Clears the cached instance so next initialize() creates fresh AuthStore
   */
  static reset(): void {
    this.instance = null;
    this.initialized = false;
    console.log('🔄 AuthStoreWrapper reset for fresh initialization');
  }
}

/**
 * Globale authStore Singleton - wird durch Proxy geschützt
 * Falls nicht initialisiert: Werft Error mit klarer Meldung
 */
class AuthStoreProxy {
  get isAuthenticated(): boolean {
    return AuthStoreWrapper.getInstance().isAuthenticated;
  }
  get currentUser() {
    return AuthStoreWrapper.getInstance().currentUser;
  }
  get isLoading() {
    return AuthStoreWrapper.getInstance().isLoading;
  }
  get errorMessage() {
    return AuthStoreWrapper.getInstance().errorMessage;
  }

  // Delegiere alle Methoden
  loginWithNip07() {
    return AuthStoreWrapper.getInstance().loginWithNip07();
  }
  loginWithNsec(nsec: string) {
    return AuthStoreWrapper.getInstance().loginWithNsec(nsec);
  }
  loginWithNip46(relayUrl: string) {
    return AuthStoreWrapper.getInstance().loginWithNip46(relayUrl);
  }
  generateNip46QRCode() {
    return AuthStoreWrapper.getInstance().generateNip46QRCode();
  }
  logout() {
    return AuthStoreWrapper.getInstance().logout();
  }
  createDemoSession() {
    return AuthStoreWrapper.getInstance().createDemoSession();
  }
  isDemoSessionAllowed() {
    return AuthStoreWrapper.getInstance().isDemoSessionAllowed();
  }
  getPubkey() {
    return AuthStoreWrapper.getInstance().getPubkey();
  }
  getNpub() {
    return AuthStoreWrapper.getInstance().getNpub();
  }
  getUserName() {
    return AuthStoreWrapper.getInstance().getUserName();
  }
  getDisplayName() {
    return AuthStoreWrapper.getInstance().getDisplayName();
  }
  getDisplayNameForPubkey(pubkey: string) {
    return AuthStoreWrapper.getInstance().getDisplayNameForPubkey(pubkey);
  }

  getPictureForPubkey(pubkey: string) {
    return AuthStoreWrapper.getInstance().getPictureForPubkey(pubkey);
  }
  getUserInitials() {
    return AuthStoreWrapper.getInstance().getUserInitials();
  }
  getAvatarColor() {
    return AuthStoreWrapper.getInstance().getAvatarColor();
  }
  
  /**
   * ✅ NEW (Phase 1): Dual-Field Author Attribution
   * Returns both pubkey and displayName for entity creation
   * 
   * @returns Object with pubkey (hex) and displayName (string | null)
   * @example
   * ```typescript
   * const { pubkey, displayName } = authStore.getAuthorAttribution();
   * const board = new Board({
   *   author: pubkey || 'anonymous',
   *   authorName: displayName
   * });
   * ```
   */
  getAuthorAttribution() {
    return AuthStoreWrapper.getInstance().getAuthorAttribution();
  }
  
  /**
   * Sichere Getter für SSR-Context (gibt null statt Error)
   */
  getPubkeySafe(): string | null {
    const instance = AuthStoreWrapper.getInstanceSafe();
    return instance ? instance.getPubkey() : null;
  }
  
  getUserNameSafe(): string | null {
    const instance = AuthStoreWrapper.getInstanceSafe();
    return instance ? instance.getUserName() : null;
  }
  
  getDisplayNameSafe(): string {
    const instance = AuthStoreWrapper.getInstanceSafe();
    return instance ? instance.getDisplayName() : 'Nostr Nutzer';
  }
  
  getDisplayNameForPubkeySafe(pubkey: string): string {
    const instance = AuthStoreWrapper.getInstanceSafe();
    return instance ? instance.getDisplayNameForPubkey(pubkey) : 'Anonym';
  }
  
  getUserInitialsSafe(): string {
    const instance = AuthStoreWrapper.getInstanceSafe();
    return instance ? instance.getUserInitials() : 'NN';
  }
  
  getAvatarColorSafe(): string {
    const instance = AuthStoreWrapper.getInstanceSafe();
    return instance ? instance.getAvatarColor() : 'bg-slate-500';
  }
  updateProfile(profile: Partial<UserSession['profile']>) {
    return AuthStoreWrapper.getInstance().updateProfile(profile);
  }
  verifyNip05(nip05: string) {
    return AuthStoreWrapper.getInstance().verifyNip05(nip05);
  }
  getStatus() {
    return AuthStoreWrapper.getInstance().getStatus();
  }
  getSessionInfo() {
    return AuthStoreWrapper.getInstance().getSessionInfo();
  }
  fetchProfileFromPubkey(pubkey: string) {
    return AuthStoreWrapper.getInstance().fetchProfileFromPubkey(pubkey);
  }
}

// ✅ Exportiere Proxy - nicht die echte Instanz
export const authStore = new AuthStoreProxy();

/**
 * Initialize function (MUSS aus +layout.svelte aufgerufen werden!)
 * 
 * @example
 * // In src/routes/+layout.svelte:
 * import { initializeAuth } from '$lib/stores/authStore.svelte.ts';
 * 
 * initializeAuth();  // ✅ Muss VOR Komponenten-Render aufgerufen werden!
 */
export function initializeAuth(): AuthStore {
  return AuthStoreWrapper.initialize();
}


