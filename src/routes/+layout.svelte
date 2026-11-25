<script lang="ts">
  import "../app.css";
  import { setContext, onMount } from 'svelte';
  import { Toaster } from "svelte-sonner";
  // import "$lib/utils/demoBoardLoader.js"; // Demo-Funktionen für Browser-Console registrieren
  // import "$lib/utils/consoleTip.ts"; // Console-Tipps beim Start anzeigen
  // import "$lib/utils/reactiveTestLoader.ts"; // Reaktivitäts-Test-Funktionen
  // import "$lib/utils/nostrPublishingTest.ts"; // 🧪 Nostr Publishing Test Suite
  import { initializeAuth } from '$lib/stores/authStore.svelte';
  import { setDefaultRelays } from '$lib/nostr/pool';
  import { boardStore } from '$lib/stores/kanbanStore.svelte';
  import { settingsStore } from '$lib/stores/settingsStore.svelte';

  const { children } = $props();

  // Default-Relays erst nach dem Merge von config.json setzen: vorher stehen die eingebauten
  // oeffentlichen Relays in den Settings (E2E-/Dev-Events landeten sonst dort). Danach folgen sie den Settings.
  const relayUrls = () => [...new Set([
    ...settingsStore.settings.relaysPublic,
    ...settingsStore.settings.relaysPrivate,
    ...settingsStore.settings.relaysEdufeed  // Edufeed-Relays fuer AMB publishing und NIP-42 AUTH
  ])];
  let configLoaded = $state(false);
  $effect(() => {
    if (configLoaded) setDefaultRelays(relayUrls());
  });

  const authStore = initializeAuth();

  onMount(async () => {
    await settingsStore.configReady;
    setDefaultRelays(relayUrls());
    configLoaded = true;

    // Apply theme (system/light/dark) on initial load
    settingsStore.applyTheme();
    // 🔑 SECOND: Initialize SyncManager (before AuthStore restores session)
    // Must exist before AuthStore restores a session
    try {
      const { initializeSyncManager } = await import('$lib/stores/syncManager.svelte');
      initializeSyncManager();
      console.log('✅ SyncManager initialized');
    } catch (error) {
      console.warn('⚠️ SyncManager init failed:', error);
    }

    // ✅ THIRD: Initialize BoardStore Nostr (applesauce pool, default relays set above)
    // MUST be BEFORE restoreSession() because onAuthChanged() needs it!
    try {
      boardStore.initializeNostr();
      console.log('✅ BoardStore Nostr initialized - publishing ready');
    } catch (error) {
      console.error('⚠️ Failed to initialize BoardStore:', error);
    }

    // 🔐 FOURTH: Restore AuthStore session
    // At this point: SyncManager ready, BoardStore Nostr initialized
    // restoreSession() will call onAuthChanged() which loads shared boards
    try {
      await authStore.restoreSession();
      console.log('✅ AuthStore session restored');
    } catch (error) {
      console.warn('⚠️ AuthStore session restore failed:', error);
    }
	});

  // Keep theme in sync when settings change
  $effect(() => {
    settingsStore.settings.theme;
    settingsStore.applyTheme();
  });

  // Aktualisiere Board-Author wenn User sich einloggt
  $effect(() => {
    if (authStore.isAuthenticated) {
      console.log('🔐 User eingeloggt, aktualisiere Board-Author...');
      // Dynamischer Import um circular dependency zu vermeiden
      import('$lib/stores/kanbanStore.svelte').then(({ boardStore }) => {
        boardStore.updateBoardAuthor();
      });
    }
  });

  setContext('authStore', authStore);
</script>

<Toaster 
  richColors 
  position="top-right" 
  closeButton={true}
  duration={5000}
/>

<div class="container viewport w-full h-full max-w-full mx-auto p-0">
    {@render children?.()}
</div>
