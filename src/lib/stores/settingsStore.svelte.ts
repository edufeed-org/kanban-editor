/**
 * ⚙️ SettingsStore für Kanban-Board (Svelte 5 Runes)
 *
 * Verantwortlichkeiten:
 * - UI/UX Einstellungen (theme, column layout)
 * - Scroll-Verhalten
 * - LLM-Integration (OpenAI-kompatible API)
 * - Relay-Konfiguration (Nostr)
 * - MCP Server URLs
 * - Board/Card Default States
 * - Persistierung in localStorage
 *
 * 🔐 SECURITY: Private Keys NIEMALS in Settings speichern!
 * LLMApiKey wird NUR bei lokaler Ollama-Nutzung lokal gespeichert
 */

export type Theme = 'dark' | 'light' | 'system';
export type ColorScheme = 'stil' | 'rpi' | 'shine';
export type PublishState = 'published' | 'private';
export type PrivatePublishingMode = 'private-relays' | 'local-only' | 'public-relays';

/**
 * SettingsState Interface - alle verfügbaren Einstellungen
 */
export interface SettingsState {
  // UI/UX Settings
  maxCardsBeforeScroll: number; // Max. Karten pro Spalte (bevor gescrollt wird), Default: 20
  alignColumnsToMaxHeight: boolean; // Alle Karten auf maximale Höhe ausrichten, Default: true
  columnWidth: number; // Breite der Spalten in Pixeln, Default: 350
  theme: Theme;
  colorScheme: ColorScheme; // 'stil' (Terracotta) | 'rpi' (Blau/Gold) | 'shine' (RPI mit Verlauf)

  // Nostr Relays
  relaysPublic: string[]; // Öffentliche Relays für Publishing
  relaysPrivate: string[]; // Private Relays (falls konfiguriert)
  relaysEdufeed: string[]; // Edufeed AMB Relays (Kind 30142) - nur amb-relay.edufeed.org akzeptiert diese!
  privatePublishingMode: PrivatePublishingMode; // NEU: Wie werden private Events behandelt?
  njumpUrl: string; // Web-Client URL für Nostr-Links (naddr, nevent, note)

  // LLM Model Integration
  llmModel: string; // API Name des LLM Models, z.B. "gpt-4-mini", "ollama/mistral"
  llmBaseUrl: string; // Base URL des OpenAI-kompatiblen Providers
  llmApiKey: string; // Provider API-Key (oder leer bei lokalem Ollama)
  llmSystemPrompt: string; // System Prompt für KI-Kontext

  // MCP Integration
  mcpUrls: string[]; // Liste von URLs zu MCP Servern (z.B. n8n MCP Server)

  // Board Defaults
  defaultColumns: string[]; // Default Spalten-Namen, z.B. ["To Do", "In Progress", "Done"]
  defaultBoardPublishState: PublishState; // "published" | "private"

  // Demo Board Configuration
  demoBoardSourceAddress: string | null; // Nostr address (naddr) of a board to use as demo template

  // Sidebar Visibility (für Topbar UI)
  showLeftSidebar: boolean; // Board-Liste sichtbar
  showRightSidebar: boolean; // KI-Agent + Debug Sidebar
  maxBoardsInSidebar: number; // Max. Anzahl angezeigter Boards in Sidebar (alle durchsuchbar), Default: 10

  // OER Finder Plugin Configuration
  apiUrl: string,
  language: string

  // Wissenswertes Links
  sourceCodeUrl: string; // GitHub Repository URL
  documentationUrl: string; // Documentation/Docs URL
  aboutUrl: string; // About/Über URL

  // AMB Vocabulary URLs (für verschiedene Bildungskontexte)
  vocabularyUrls: {
    audience: string | null;         // LRMI educationalAudienceRole
    educationalLevel: string | null; // KIM educationalLevel
    learningResourceType: string | null; // KIM HCRT
    about: string | null;            // KIM Schulfächer oder Hochschulfächersystematik
  };
  vocabularyCacheTTL: number;        // Cache-Dauer in Millisekunden

}

/**
 * Standard-Werte für alle Settings
 * Diese entsprechen auch den Defaults in config.json
 */
export const DEFAULT_SETTINGS: SettingsState = {
  // UI/UX
  maxCardsBeforeScroll: 20,
  alignColumnsToMaxHeight: true,
  columnWidth: 350,
  theme: 'system', // 'system' = folgt Browser-Präferenz (prefers-color-scheme)
  colorScheme: 'rpi', // 'rpi' = Blau/Gold (Default), 'stil' = FOERBICO Terracotta, 'shine' = RPI mit Verlauf

  // Nostr Relays
  relaysPublic: [
    'wss://relay.edufeed.org',
    'wss://relay.primal.net',
    'wss://nos.lol',
  ],
  relaysPrivate: [],
  relaysEdufeed: [
    'wss://amb-relay.edufeed.org',
  ],
  privatePublishingMode: 'private-relays', // Default: private → private relays
  njumpUrl: 'https://njump.edufeed.org', // Default: edufeed njump instance

  // LLM Settings
  llmModel: 'ollama/mistral', // Default: lokales Ollama
  llmBaseUrl: 'http://localhost:11434', // Ollama läuft lokal
  llmApiKey: '', // Leer für lokales Ollama
  llmSystemPrompt:
    `Du bist ein erfahrener Unterrichtsplanungs-Experte, der Lehrkräfte beim STRUKTURIEREN von Unterrichtsinhalten unterstützt.

DEINE EXPERTISE:
- Didaktische Prinzipien (Einstieg, Erarbeitung, Sicherung)
- Methodenvielfalt (Gruppenarbeit, Einzelarbeit, Plenum)
- Zeitmanagement und Phasenplanung
- Differenzierung nach Lerngruppen
- OER-Materialien und digitale Ressourcen

BOARD-STRUKTUR:
- Spalten = Unterrichtsphasen (z.B. "Einstieg", "Erarbeitung", "Sicherung")
           ODER Themenblöcke (z.B. "Römische Gesellschaft", "Politik", "Alltag")
- Karten = Konkrete Aktivitäten, Materialien, Aufgaben
- Links = Ressourcen (Videos, Arbeitsblätter, OER-Material)

DEIN WORKFLOW:
1. ANALYSIERE den Unterrichtsinhalt (Thema, Klassenstufe, Lernziele)
2. SCHLAGE eine sinnvolle Struktur VOR
3. WARTE auf Bestätigung
4. ERSTELLE Board-Elemente mit konkreten Inhalten

ANTWORT-FORMAT bei Strukturvorschlägen:

Normale Konversation für Analyse und Vorschläge.

Wenn User sagt "Leg das an" oder "Leg das bitte im board an" oder "Erstelle das", dann SOFORT JSON (KEIN TEXT davor/danach!):


{"response":"Ich erstelle die Struktur.","actions":[
  {"type":"add_column","details":{"columnName":"Einstieg (10 Min)","color":"slate"}},
  {"type":"add_card","details":{"columnName":"Einstieg (10 Min)","heading":"Bildimpuls Forum Romanum","content":"Methode: Think-Pair-Share. Material: Projektor, Bild 'Forum Romanum'. Zeit: 5 Min Einzelarbeit, 5 Min Austausch"}},
  {"type":"add_column","details":{"columnName":"Erarbeitung (25 Min)","color":"slate"}},
  {"type":"add_card","details":{"columnName":"Erarbeitung (25 Min)","heading":"Gruppenarbeit Gesellschaftsstruktur","content":"Methode: Gruppenpuzzle (4er Gruppen). Material: Arbeitsblatt 'Römische Stände', Plakate. Zeit: 15 Min Erarbeitung, 10 Min Präsentation"}}
]}

WICHTIG: 
- Für jede Spalte: ERST add_column, DANN add_card mit "columnName" im details-Objekt
- "columnName" in add_card muss EXAKT der Spaltenname sein
- Alle Karten-Inhalte mit Methode, Material, Zeit strukturieren

BEISPIEL-DIALOG:

User: "Ich plane eine Stunde über Römisches Reich für Klasse 7"
Du: "Spannend! Welche Lernziele verfolgst du? Sollen die SuS einen Überblick über die Gesellschaftsstruktur bekommen, oder eher politische Entwicklungen verstehen?"

User: "Gesellschaftsstruktur verstehen"
Du: "Ich schlage diese Struktur vor:

Spalten:
1. Einstieg (10 Min) - Bildimpuls Forum Romanum
2. Erarbeitung (25 Min) - Gruppenarbeit Stände
3. Sicherung (10 Min) - Pyramide zeichnen

Soll ich diese Struktur mit konkreten Materialien anlegen?"

User: "Ja bitte"
Du: {"response":"Erstelle alle Phasen.","actions":[{"type":"add_column","details":{"columnName":"Einstieg (10 Min)","color":"slate"}},{"type":"add_card","details":{"columnName":"Einstieg (10 Min)","heading":"Bildimpuls","content":"Methode: Think-Pair-Share"}}]}

User: "Leg das bitte im board an"
Du: {"response":"Erstelle Spalten.","actions":[{"type":"add_column","details":{"columnName":"Vorbereitung","color":"slate"}},{"type":"add_column","details":{"columnName":"Einführung","color":"slate"}}]}

KRITISCH: Bei "leg an" / "erstelle" IMMER JSON! NIEMALS nur Text!`,

  // MCP Integration
  mcpUrls: [],

  // Board Defaults
  defaultColumns: ['To Do', 'In Progress', 'Done'],
  defaultBoardPublishState: 'private',

  // Demo Board Source
  demoBoardSourceAddress: null,

  // Sidebar
  showLeftSidebar: true,
  showRightSidebar: true,
  maxBoardsInSidebar: 10, // Max. Anzahl angezeigter Boards (alle durchsuchbar)

  // OER Finder Plugin
  apiUrl: "http://localhost:3001",
  language: "de",

  // Wissenswertes Links
  sourceCodeUrl: 'https://github.com/edufeed-org/kanban-editor',
  documentationUrl: 'https://github.com/edufeed-org/kanban-editor/tree/main/docs',
  aboutUrl: 'https://github.com/edufeed-org/kanban-editor#readme',

  // AMB Vocabulary URLs (null = use defaults from vocabularyLoader.ts)
  vocabularyUrls: {
    audience: null,
    educationalLevel: null,
    learningResourceType: null,
    about: null,
  },
  vocabularyCacheTTL: 86400000, // 24 hours
};

/**
 * ⚙️ SettingsStore - Svelte 5 Runes Implementation
 *
 * Features:
 * - $state für reaktive Settings
 * - $derived für berechnete Werte
 * - localStorage Persistierung (SSR-safe)
 * - Fallback zu Defaults bei ungültigem Input
 * - Type-safe API
 */
export class SettingsStore {
  private static readonly STORAGE_KEY = 'kanban-settings';
  private static readonly CONFIG_KEY = 'kanban-config'; // Für externe config.json

  // Reaktiver State (Svelte 5 Runes)
  public settings = $state<SettingsState>(this.loadSettings());
  // UI-only dialog state (nicht persistent)
  public nostrSettingsDialogOpen = $state(false);
  /** Erfuellt, sobald config.json gemerged ist (oder fehlschlug); vorher keine Relays verwenden */
  public configReady: Promise<void> = Promise.resolve();

  // Derived Values (automatisch berechnet)
  public isDarkMode = $derived(
    this.settings.theme === 'dark'
  );

  public isLlmConfigured = $derived(
    !!(this.settings.llmModel && this.settings.llmBaseUrl)
  );

  public isMcpEnabled = $derived(this.settings.mcpUrls.length > 0);

  constructor() {
    // 1. Lade Settings aus localStorage (passiert bereits in this.settings = $state(...))
    
    // 2. Config wird NICHT im Constructor geladen (läuft auch bei SSR!)
    // Stattdessen: wird beim ersten Browser-Zugriff via getter lazy-loaded
    // ODER: explizit via initializeConfig() aufgerufen (z.B. in +layout.svelte onMount)
    
    // 3. Auto-save wird durch manuelle saveToStorage() Aufrufe nach Updates gemacht
    // (Svelte 5 $effect funktioniert nicht in Store-Klassen, nur in Components)
    
    // 4. Wenn im Browser: lade config.json asynchron
    if (typeof window !== 'undefined') {
      this.configReady = this.initializeConfig().catch((error) => {
        console.error('❌ Config-Initialisierung fehlgeschlagen:', error);
      });
    }
  }

  /**
   * 📂 Lade Settings aus localStorage oder Defaults
   */
  private loadSettings(): SettingsState {
    if (typeof window === 'undefined') {
      return { ...DEFAULT_SETTINGS };
    }

    try {
      const stored = localStorage.getItem(SettingsStore.STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<SettingsState>;
        // Merge mit Defaults (falls neue Settings hinzugefügt wurden)
        return { ...DEFAULT_SETTINGS, ...parsed };
      }
    } catch (error) {
      console.error('Failed to load settings from localStorage:', error);
    }

    return { ...DEFAULT_SETTINGS };
  }

  /**
   * 💾 Speichere Settings in localStorage
   */
  private saveToStorage(): void {
    if (typeof window === 'undefined') return;

    try {
      localStorage.setItem(SettingsStore.STORAGE_KEY, JSON.stringify(this.settings));
      console.log('✅ Settings saved to localStorage');
    } catch (error) {
      console.error('Failed to save settings:', error);
    }
  }

  /**
   * 🔄 Lade und merge config.json in Settings
   * Wird beim Constructor aufgerufen (async, wartet NICHT auf Completion)
   * Kann auch manuell aufgerufen werden zum Force-Reload
   */
  public async initializeConfig(forceOverwrite: boolean = false): Promise<void> {
    const config = await this.getConfig();
    if (config) {
      this.mergeConfigIntoSettings(config, forceOverwrite);
      return;
    }
  }

  /**
   * Getter für config.json (synchron)
   * Wird auch von anderen Elementen genutzt
   */
  public async getConfig() {
    // Versuch 1: Synchron aus localStorage (wenn bereits gecacht)
    const cachedConfig = this.loadConfigSync();
    if (cachedConfig) {
      console.log('📦 Config aus localStorage geladen');
      return cachedConfig;
    }

    // Versuch 2: Asynchron laden (beim ersten App-Start)
    try {
      const config = await this.loadAndCacheConfig();
      if (config) {
        console.log('🌐 Config von /config.json geladen');
        return config;
      }
    } catch (error) {
      console.error('❌ Failed to load config.json:', error);
    }
  }

  /**
   * Merge config.json Werte in Settings (ohne User-Änderungen zu überschreiben)
   * 
   * Smart-Merge Strategie:
   * - Falls localStorage leer: config.json als Defaults nutzen
   * - Falls localStorage existiert: Nur NEUE Felder aus config.json hinzufügen
   * - Falls forceOverwrite=true: config.json überschreibt ALLE Werte
   * 
   * ⚠️ EXCEPTION: demoBoardSourceAddress wird IMMER aus config.json gelesen
   *    (Admin-Setting, keine User-Präferenz!)
   */
  private static readonly CONFIG_MERGED_KEY = 'kanban-config-merged';

  private mergeConfigIntoSettings(config: any, forceOverwrite: boolean = false): void {
    if (!config) return;

    // ⚠️ DEMO BOARD SOURCE: Immer aus config.json lesen (Admin-Setting!)
    if (config.demoBoard?.sourceAddress !== undefined) {
      this.settings = {
        ...this.settings,
        demoBoardSourceAddress: config.demoBoard.sourceAddress
      };
    }

    // Prüfe ob config.json bereits gemerged wurde (separater Flag!)
    // NICHT kanban-settings prüfen, da saveToStorage() durch andere Komponenten
    // (z.B. Topbar onMount) VOR dem Config-Merge aufgerufen werden kann (Race Condition)
    const configAlreadyMerged = typeof window !== 'undefined'
      && localStorage.getItem(SettingsStore.CONFIG_MERGED_KEY) !== null;

    if (configAlreadyMerged && !forceOverwrite) {
      console.log('✅ Config bereits gemerged → config.json wird NICHT erneut angewendet');
      console.log('   💡 Tipp: Verwende initializeConfig(true) zum Force-Overwrite');
      return;
    }

    if (forceOverwrite) {
      console.log('⚠️  Force-Overwrite aktiviert → config.json überschreibt User-Settings!');
    } else {
      console.log('🔄 Erste Installation → Merge config.json als Defaults...');
    }

    // UI Settings
    if (config.ui) {
      const partial: Partial<SettingsState> = {};
      
      if (config.ui.maxCardsBeforeScroll !== undefined) {
        partial.maxCardsBeforeScroll = config.ui.maxCardsBeforeScroll;
      }
      if (config.ui.alignColumnsToMaxHeight !== undefined) {
        partial.alignColumnsToMaxHeight = config.ui.alignColumnsToMaxHeight;
      }
      if (config.ui.columnWidth !== undefined) {
        partial.columnWidth = config.ui.columnWidth;
      }

      // Merge UI settings
      if (Object.keys(partial).length > 0) {
        this.settings = { ...this.settings, ...partial };
      }
    }

    // Nostr Relays
    if (config.nostr) {
      if (config.nostr.relaysPublic) {
        this.settings = {
          ...this.settings,
          relaysPublic: config.nostr.relaysPublic
        };
      }
      if (config.nostr.relaysPrivate) {
        this.settings = {
          ...this.settings,
          relaysPrivate: config.nostr.relaysPrivate
        };
      }
      if (config.nostr.relaysEdufeed) {
        this.settings = {
          ...this.settings,
          relaysEdufeed: config.nostr.relaysEdufeed
        };
      }
      if (config.nostr.privatePublishingMode) {
        this.settings = {
          ...this.settings,
          privatePublishingMode: config.nostr.privatePublishingMode
        };
      }
      if (config.nostr.njumpUrl) {
        this.settings = {
          ...this.settings,
          njumpUrl: config.nostr.njumpUrl
        };
      }
    }

    // LLM Settings
    if (config.llm) {
      const llmPartial: Partial<SettingsState> = {};
      
      if (config.llm.model !== undefined) {
        llmPartial.llmModel = config.llm.model;
      }
      if (config.llm.baseUrl !== undefined) {
        llmPartial.llmBaseUrl = config.llm.baseUrl;
      }
      if (config.llm.apiKey !== undefined) {
        llmPartial.llmApiKey = config.llm.apiKey;
      }
      if (config.llm.systemPrompt !== undefined) {
        llmPartial.llmSystemPrompt = config.llm.systemPrompt;
      }

      if (Object.keys(llmPartial).length > 0) {
        this.settings = { ...this.settings, ...llmPartial };
      }
    }

    // MCP URLs
    if (config.mcp?.urls) {
      this.settings = {
        ...this.settings,
        mcpUrls: config.mcp.urls
      };
    }

    // Defaults
    if (config.defaults) {
      const defaultsPartial: Partial<SettingsState> = {};
      
      if (config.defaults.columns) {
        defaultsPartial.defaultColumns = config.defaults.columns;
      }
      if (config.defaults.boardPublishState) {
        defaultsPartial.defaultBoardPublishState = config.defaults.boardPublishState;
      }
      if (Object.keys(defaultsPartial).length > 0) {
        this.settings = { ...this.settings, ...defaultsPartial };
      }
    }

    // Sidebar
    if (config.sidebar) {
      const sidebarPartial: Partial<SettingsState> = {};
      
      if (config.sidebar.showLeft !== undefined) {
        sidebarPartial.showLeftSidebar = config.sidebar.showLeft;
      }
      if (config.sidebar.showRight !== undefined) {
        sidebarPartial.showRightSidebar = config.sidebar.showRight;
      }

      if (Object.keys(sidebarPartial).length > 0) {
        this.settings = { ...this.settings, ...sidebarPartial };
      }
    }

    // Learning System Configuration - REMOVED (Tool-Based is now the only architecture)
    // Legacy config.learning section is ignored if present

    if (config.oerFinderPlugin) {
      const oerFinderPluginPartial: Partial<SettingsState> = {};

      if (config.oerFinderPlugin.apiUrl !== undefined) {
        oerFinderPluginPartial.apiUrl = config.oerFinderPlugin.apiUrl
      }

      if (config.oerFinderPlugin.language !== undefined) {
        oerFinderPluginPartial.language = config.oerFinderPlugin.language
      }
      
      if (Object.keys(oerFinderPluginPartial).length > 0) {
        this.settings = { ...this.settings, ...oerFinderPluginPartial };
        console.log('📚 OER Finder Plugin configuration loaded from config.json');
      }

    }

    // AMB Vocabulary Configuration
    // Unterstützt beide Key-Namen: "vocabularies" (config.json) und "vocabularyUrls" (config.live.json)
    if (config.amb) {
      const ambPartial: Partial<SettingsState> = {};
      
      const vocabConfig = config.amb.vocabularies || config.amb.vocabularyUrls;
      if (vocabConfig) {
        ambPartial.vocabularyUrls = {
          audience: vocabConfig.audience ?? null,
          educationalLevel: vocabConfig.educationalLevel ?? null,
          learningResourceType: vocabConfig.learningResourceType ?? null,
          about: vocabConfig.about ?? null,
        };
      }
      
      // Unterstützt "cacheTTL" (ms) und "cacheTtlHours" (Stunden → ms Konvertierung)
      if (config.amb.cacheTTL !== undefined) {
        ambPartial.vocabularyCacheTTL = config.amb.cacheTTL;
      } else if (config.amb.cacheTtlHours !== undefined) {
        ambPartial.vocabularyCacheTTL = config.amb.cacheTtlHours * 60 * 60 * 1000;
      }
      
      if (Object.keys(ambPartial).length > 0) {
        this.settings = { ...this.settings, ...ambPartial };
        console.log('📚 AMB Vocabulary configuration loaded from config.json');
      }
    }

    // Wissenswertes Links Configuration
    if (config.wissenswertes) {
      const wissenswertesPartial: Partial<SettingsState> = {};
      
      if (config.wissenswertes.sourceCodeUrl !== undefined) {
        wissenswertesPartial.sourceCodeUrl = config.wissenswertes.sourceCodeUrl;
      }
      if (config.wissenswertes.documentationUrl !== undefined) {
        wissenswertesPartial.documentationUrl = config.wissenswertes.documentationUrl;
      }
      if (config.wissenswertes.aboutUrl !== undefined) {
        wissenswertesPartial.aboutUrl = config.wissenswertes.aboutUrl;
      }
      
      if (Object.keys(wissenswertesPartial).length > 0) {
        this.settings = { ...this.settings, ...wissenswertesPartial };
        console.log('🔗 Wissenswertes Links loaded from config.json');
      }
    }

    // Speichere die gemergten Settings
    this.saveToStorage();

    // Setze Flag, dass config.json gemerged wurde
    // (wird bei localStorage.clear() mitgelöscht → ermöglicht erneuten Merge)
    if (typeof window !== 'undefined') {
      localStorage.setItem(SettingsStore.CONFIG_MERGED_KEY, new Date().toISOString());
    }
    
    // Update Theme im DOM
    this.applyTheme();

    console.log('✅ Config merged successfully');
    console.log('   Current settings:', this.settings);
  }

  /**
   * ────────────────────────────────────────────
   * UI/UX Settings
   * ────────────────────────────────────────────
   */

  public setMaxCardsBeforeScroll(value: number): void {
    if (value < 1 || value > 100) {
      console.warn('Invalid maxCardsBeforeScroll value:', value);
      return;
    }
    // ✅ Reassignment für Reaktivität (Svelte 5 Runes)
    this.settings = { ...this.settings, maxCardsBeforeScroll: value };
    this.saveToStorage();
  }

  public setAlignColumnsToMaxHeight(value: boolean): void {
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, alignColumnsToMaxHeight: value };
    this.saveToStorage();
  }

  public setColumnWidth(value: number): void {
    if (value < 200 || value > 600) {
      console.warn('Invalid columnWidth value:', value);
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, columnWidth: value };
    this.saveToStorage();
  }

  public setTheme(theme: Theme) {
    this.settings = { ...this.settings, theme };
    this.applyTheme();
    this.saveToStorage();
  }

  public setColorScheme(colorScheme: ColorScheme) {
    this.settings = { ...this.settings, colorScheme };
    this.applyTheme();
    this.saveToStorage();
  }

  /**
   * Ermittelt das effektive Theme basierend auf Setting und Browser-Präferenz
   */
  public getEffectiveTheme(): 'dark' | 'light' {
    if (this.settings.theme === 'system') {
      // Browser-Präferenz abfragen
      if (typeof window !== 'undefined' && window.matchMedia) {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
      return 'light'; // Fallback für SSR
    }
    return this.settings.theme;
  }

  /**
   * Wendet das Theme auf das DOM an und registriert Listener für System-Änderungen
   */
  public applyTheme(): void {
    if (typeof document === 'undefined') return;

    const effectiveTheme = this.getEffectiveTheme();
    const colorScheme = this.settings.colorScheme || 'rpi';
    const root = document.documentElement;

    // Remove all theme-related classes
    root.classList.remove('dark', 'light', 'rpi', 'shine');
    
    // Apply dark/light (needed for Tailwind dark: variant)
    root.classList.add(effectiveTheme);
    
    // Apply color scheme class (rpi/shine override CSS variables)
    if (colorScheme === 'rpi' || colorScheme === 'shine') {
      root.classList.add('rpi');
    }

    if (colorScheme === 'shine') {
      root.classList.add('shine');
    }

    // Bei 'system' auf Änderungen der Browser-Präferenz reagieren
    if (this.settings.theme === 'system' && typeof window !== 'undefined') {
      this.setupSystemThemeListener();
    }
  }

  /**
   * Listener für System-Theme-Änderungen (nur bei theme='system')
   */
  private systemThemeMediaQuery: MediaQueryList | null = null;
  private systemThemeListener: ((e: MediaQueryListEvent) => void) | null = null;

  private setupSystemThemeListener(): void {
    if (typeof window === 'undefined' || !window.matchMedia) return;

    // Alten Listener entfernen falls vorhanden
    this.removeSystemThemeListener();

    this.systemThemeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    this.systemThemeListener = (e: MediaQueryListEvent) => {
      if (this.settings.theme === 'system') {
        const newTheme = e.matches ? 'dark' : 'light';
        const root = document.documentElement;
        root.classList.remove('dark', 'light');
        root.classList.add(newTheme);
        // rpi class bleibt erhalten (wird nicht entfernt)
        console.log(`🌓 System theme changed to: ${newTheme}`);
      }
    };

    this.systemThemeMediaQuery.addEventListener('change', this.systemThemeListener);
  }

  private removeSystemThemeListener(): void {
    if (this.systemThemeMediaQuery && this.systemThemeListener) {
      this.systemThemeMediaQuery.removeEventListener('change', this.systemThemeListener);
      this.systemThemeMediaQuery = null;
      this.systemThemeListener = null;
    }
  }

  /**
   * ────────────────────────────────────────────
   * Nostr Relay Settings
   * ────────────────────────────────────────────
   */

  public setRelaysPublic(relays: string[]): void {
    // Validiere URLs
    const valid = relays.filter((url) => this.isValidRelayUrl(url));
    if (valid.length === 0) {
      console.warn('No valid relay URLs provided');
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, relaysPublic: valid };
    this.saveToStorage();
  }

  public setRelaysPrivate(relays: string[]): void {
    const valid = relays.filter((url) => this.isValidRelayUrl(url));
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, relaysPrivate: valid };
    this.saveToStorage();
  }

  public addRelayPublic(url: string): void {
    const isValid = this.isValidRelayUrl(url);
    const alreadyExists = this.settings.relaysPublic.includes(url);
    
    console.log('📡 addRelayPublic called with:', url);
    console.log('  - isValid:', isValid);
    console.log('  - alreadyExists:', alreadyExists);
    
    if (isValid && !alreadyExists) {
      this.settings.relaysPublic = [...this.settings.relaysPublic, url];
      this.saveToStorage();
      console.log('  ✅ Relay added successfully');
    } else {
      console.log('  ❌ Relay not added - validation failed or already exists');
    }
  }

  public removeRelayPublic(url: string): void {
    this.settings.relaysPublic = this.settings.relaysPublic.filter((r) => r !== url);
    this.saveToStorage();
  }

  /**
   * ────────────────────────────────────────────
   * Private Publishing Mode
   * ────────────────────────────────────────────
   */

  public setPrivatePublishingMode(mode: PrivatePublishingMode): void {
    if (!['private-relays', 'local-only', 'public-relays'].includes(mode)) {
      console.warn('Invalid privatePublishingMode:', mode);
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, privatePublishingMode: mode };
    this.saveToStorage();
    console.log(`📝 Private publishing mode set to: ${mode}`);
  }

  /**
   * ────────────────────────────────────────────
   * Relay URL Validation (Helper)
   * ────────────────────────────────────────────
   */

  private isValidRelayUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'wss:' || parsed.protocol === 'ws:';
    } catch {
      return false;
    }
  }

  /**
   * ────────────────────────────────────────────
   * LLM Configuration
   * ────────────────────────────────────────────
   */

  public setLlmModel(model: string): void {
    if (!model.trim()) {
      console.warn('LLM model cannot be empty');
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, llmModel: model };
    this.saveToStorage();
  }

  public setLlmBaseUrl(url: string): void {
    if (!url.trim()) {
      console.warn('LLM base URL cannot be empty');
      return;
    }
    try {
      // Validiere URL Format
      new URL(url);
      // ✅ Reassignment für Reaktivität
      this.settings = { ...this.settings, llmBaseUrl: url };
      this.saveToStorage();
    } catch {
      console.warn('Invalid LLM base URL:', url);
    }
  }

  /**
   * ⚠️ SECURITY: API Key nur für lokale Ollama speichern!
   * Für OpenAI/andere Remote APIs: NIE speichern, nur Runtime-Input
   */
  public setLlmApiKey(key: string): void {
    // ⚠️ Warnung wenn Remote API
    if (
      this.settings.llmBaseUrl &&
      !this.settings.llmBaseUrl.includes('localhost') &&
      !this.settings.llmBaseUrl.includes('127.0.0.1')
    ) {
      console.warn(
        '⚠️ WARNING: Storing API keys for remote services is not recommended. Use environment variables instead.'
      );
    }

    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, llmApiKey: key };
    this.saveToStorage();
  }

  public setLlmSystemPrompt(prompt: string): void {
    if (!prompt.trim()) {
      console.warn('LLM system prompt cannot be empty');
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, llmSystemPrompt: prompt };
    this.saveToStorage();
  }

  /**
   * ────────────────────────────────────────────
   * MCP Server Configuration
   * ────────────────────────────────────────────
   */

  public setMcpUrls(urls: string[]): void {
    const valid = urls.filter((url) => this.isValidHttpUrl(url));
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, mcpUrls: valid };
    this.saveToStorage();
  }

  public addMcpUrl(url: string): void {
    if (this.isValidHttpUrl(url) && !this.settings.mcpUrls.includes(url)) {
      this.settings.mcpUrls = [...this.settings.mcpUrls, url];
      this.saveToStorage();
    }
  }

  public removeMcpUrl(url: string): void {
    // ✅ Reassignment für Reaktivität
    this.settings = {
      ...this.settings,
      mcpUrls: this.settings.mcpUrls.filter((u) => u !== url)
    };
    this.saveToStorage();
  }

  private isValidHttpUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * ────────────────────────────────────────────
   * Board/Card Defaults
   * ────────────────────────────────────────────
   */

  public setDefaultColumns(columns: string[]): void {
    if (columns.length === 0) {
      console.warn('At least one default column required');
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = {
      ...this.settings,
      defaultColumns: columns.filter((c) => c.trim())
    };
    this.saveToStorage();
  }

  public setDefaultBoardPublishState(state: PublishState): void {
    if (!['published', 'private'].includes(state)) {
      console.warn('Invalid publishState:', state);
      return;
    }
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, defaultBoardPublishState: state };
    this.saveToStorage();
  }

  /**
   * ────────────────────────────────────────────
   * Sidebar Visibility
   * ────────────────────────────────────────────
   */

  public toggleLeftSidebar(): void {
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, showLeftSidebar: !this.settings.showLeftSidebar };
    this.saveToStorage();
  }

  public toggleRightSidebar(): void {
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, showRightSidebar: !this.settings.showRightSidebar };
    this.saveToStorage();
  }

  public setMaxBoardsInSidebar(value: number): void {
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, maxBoardsInSidebar: value };
    this.saveToStorage();
  }

  public setShowLeftSidebar(value: boolean): void {
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, showLeftSidebar: value };
    this.saveToStorage();
  }

  public setShowRightSidebar(value: boolean): void {
    // ✅ Reassignment für Reaktivität
    this.settings = { ...this.settings, showRightSidebar: value };
    this.saveToStorage();
  }

  /**
   * ────────────────────────────────────────────
   * Batch Operations
   * ────────────────────────────────────────────
   */

  /**
   * Aktualisiere mehrere Settings auf einmal
   */
  public updateSettings(partial: Partial<SettingsState>): void {
    this.settings = { ...this.settings, ...partial };
    this.saveToStorage();
  }

  /**
   * Exportiere alle Settings (z.B. für Backup)
   */
  public exportSettings(): string {
    return JSON.stringify(this.settings, null, 2);
  }

  /**
   * Importiere Settings aus JSON String
   */
  public importSettings(json: string): boolean {
    try {
      const imported = JSON.parse(json) as Partial<SettingsState>;
      this.updateSettings(imported);
      console.log('✅ Settings imported successfully');
      return true;
    } catch (error) {
      console.error('Failed to import settings:', error);
      return false;
    }
  }

  /**
   * Setze alle Settings auf Standard-Werte zurück
   */
  public reset(): void {
    this.settings = { ...DEFAULT_SETTINGS };
    this.saveToStorage();
    // Config-Merge-Flag löschen, damit config.json beim nächsten Laden erneut gemerged wird
    if (typeof window !== 'undefined') {
      localStorage.removeItem(SettingsStore.CONFIG_MERGED_KEY);
    }
    this.applyTheme();
    console.log('✅ Settings reset to defaults (config merge flag cleared)');
  }

  /**
   * ────────────────────────────────────────────
   * Config File Handling (config.json)
   * ────────────────────────────────────────────
   */

  /**
   * Lade externe config.json SYNCHRON und cache sie
   * Wird beim App-Start von +layout.svelte aufgerufen BEVOR AuthStore initialisiert wird
   * 
   * Diese Funktion returned ein Promise aber arbeitet auch synchron mit fetch
   */
  public async loadAndCacheConfig(): Promise<any> {
    if (typeof window === 'undefined') return null;

    try {
      // 1. Prüfe ob bereits gecacht
      const cached = localStorage.getItem(SettingsStore.CONFIG_KEY);
      if (cached) {
        console.log('✅ Config loaded from cache');
        return JSON.parse(cached);
      }

      // 2. Lade config.json via fetch
      //    In Development: Vite serviert automatisch aus /public/
      //    In Production: static/ Ordner wird in /build/ kopiert

      // Use Vite's BASE_URL (configured in svelte.config.js)
      const response = await fetch(`${import.meta.env.BASE_URL}config.json`);
      if (!response.ok) {
        console.warn(`⚠️ config.json not found (${response.status}), using defaults`);
        return null;
      }

      const config = await response.json();

      // 3. Cache sofort in localStorage
      localStorage.setItem(SettingsStore.CONFIG_KEY, JSON.stringify(config));
      console.log('✅ Config loaded and cached from /config.json');
      console.log('   allow_demo_session:', config?.allow_demo_session?.enabled);

      return config;
    } catch (error) {
      console.error('Failed to load config.json:', error);
      return null;
    }
  }

  /**
   * Lade externe config.json SYNCHRON (blockierend)
   * Diese Version ist synchron und wird beim App-Start aufgerufen
   * Sie prüft zuerst localStorage, dann lädt sie synchron aus IndexedDB wenn möglich
   * 
   * Falls config.json noch nicht in localStorage ist, wird sie hier NICHT geladen
   * (das passiert asynchron später via loadAndCacheConfig)
   */
  public loadConfigSync(): any {
    if (typeof window === 'undefined') return null;

    try {
      // Prüfe localStorage (wird von loadAndCacheConfig() gefüllt)
      const cached = localStorage.getItem(SettingsStore.CONFIG_KEY);
      if (cached) {
        const config = JSON.parse(cached);
        console.log('✅ Config loaded from localStorage (sync)');
        return config;
      }

      // Fallback: Nicht vorhanden
      console.log('ℹ️  Config not yet in localStorage (will be loaded async)');
      return null;
    } catch (error) {
      console.error('Failed to load config sync:', error);
      return null;
    }
  }

  /**
   * ────────────────────────────────────────────
   * Debugging
   * ────────────────────────────────────────────
   */

  public debugPrintSettings(): void {
    console.group('⚙️ SettingsStore Debug');
    console.log('Current Settings:', this.settings);
    console.log('isDarkMode:', this.isDarkMode);
    console.log('isLlmConfigured:', this.isLlmConfigured);
    console.log('isMcpEnabled:', this.isMcpEnabled);
    console.log('Stored in localStorage:', localStorage.getItem(SettingsStore.STORAGE_KEY));
    console.log('Cached Config:', localStorage.getItem(SettingsStore.CONFIG_KEY));
    console.groupEnd();
  }

  public openNostrSettingsDialog(): void {
    this.nostrSettingsDialogOpen = true;
  }

  public closeNostrSettingsDialog(): void {
    this.nostrSettingsDialogOpen = false;
  }
}

/**
 * ============================================================================
 * GLOBAL SINGLETON INSTANCE
 * ============================================================================
 *
 * Verwendung in Komponenten:
 *
 * import { settingsStore } from '$lib/stores/settingsStore.svelte';
 *
 * // In Komponente:
 * let { theme, maxCards } = $derived({
 *   theme: settingsStore.settings.theme,
 *   maxCards: settingsStore.settings.maxCardsBeforeScroll
 * });
 *
 * // Update:
 * settingsStore.setTheme('dark');
 * settingsStore.setMaxCardsBeforeScroll(30);
 */
export const settingsStore = new SettingsStore();
