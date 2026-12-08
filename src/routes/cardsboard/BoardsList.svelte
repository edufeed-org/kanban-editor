<script lang="ts">
    import { flip } from 'svelte/animate';
    import { Button } from '$lib/components/ui/button/index.js';
    import { Input } from '$lib/components/ui/input/index.js';
    import { Label } from '$lib/components/ui/label/index.js';
    import * as Dialog from '$lib/components/ui/dialog/index.js';
    import * as RadioGroup from '$lib/components/ui/radio-group/index.js';
    import { isLocalOnly } from '$lib/stores/boardstore/localOnlyBoards.js';
    import type { PublishState } from '$lib/classes/BoardModel';
    import * as Popover from '$lib/components/ui/popover/index.js';
    import { slide } from 'svelte/transition';
    import { goto } from '$app/navigation';
    import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
    import { authStore } from '$lib/stores/authStore.svelte.js';
    import { BoardRole } from '$lib/types/sharing';
    import { toast } from 'svelte-sonner';
    import { createBoardNaddrUrl } from '$lib/utils/nostrEvents.js';
    import { parseRepoRef } from '$lib/nostr/gitIssues';
    import { issueInbox } from '$lib/stores/issueInbox.svelte.js';

    import { ISSUE_BOARD_COLUMNS, type RepoLink } from '$lib/classes/BoardModel';
    import NewBoardDialog from './NewBoardDialog.svelte';
    import MenuItem from './MenuItem.svelte';
    import SubmenuItem from './SubmenuItem.svelte';

    import { ProfileEditor } from '$lib/components/auth/index.js';
    import ShareDialog from '$lib/components/board/ShareDialog.svelte';
    import ShareToCommunitiesDialog from '$lib/components/board/ShareToCommunitiesDialog.svelte';
    import VersionHistory from '$lib/components/board/VersionHistory.svelte';
    import { DownloadIcon, FileTextIcon, UploadIcon, PackageOpenIcon, 
        UserPlusIcon, LinkIcon, PencilIcon, EyeIcon, BookIcon, InfoIcon,
        GlobeIcon, SendIcon, SquarePlusIcon, TrashIcon,
        LoaderIcon, CircleIcon, SearchIcon, Share2Icon, UsersIcon, HouseIcon, 
        CircleQuestionMarkIcon, CheckIcon, XIcon} from '@lucide/svelte/icons';
    import LiaScriptExportDialog from '$lib/components/LiaScriptExportDialog.svelte';
    import PublishToEdufeedDialog from './PublishToEdufeedDialog.svelte';
    import FAQDialog from './FAQDialog.svelte';
    import PublicBoardsDialog from './PublicBoardsDialog.svelte';
    import { settingsStore } from '$lib/stores/settingsStore.svelte.js';
    // Sicherer Flip-Wrapper: Vermeidet Fehler bei ungültigen Größen (NaN-Werte)
    type FlipParams = {
        delay?: number;
        duration?: number | ((len: number) => number);
        easing?: (t: number) => number;
    };

    function safeFlip(
        node: Element,
        { from, to }: { from: DOMRect; to: DOMRect },
        params?: FlipParams
    ) {
        const valid =
            Number.isFinite(from.width) &&
            Number.isFinite(from.height) &&
            Number.isFinite(to.width) &&
            Number.isFinite(to.height) &&
            from.width > 0 &&
            from.height > 0 &&
            to.width > 0 &&
            to.height > 0;

        if (!valid) {
            return { duration: 0 };
        }

        return flip(node, { from, to }, params);
    }

    // Props
    let { 
        currentBoardId = '', 
        hamburgerMenuOpen = $bindable(false)
    }: { 
        currentBoardId?: string;
        hamburgerMenuOpen?: boolean;
    } = $props();

    // State
    let searchQuery = $state('');
    let isCreating = $state(false);
    let isLoading = $state(false);
    
    // Board Settings Dialog State
    let settingsDialogOpen = $state(false);
    let previousDialogState = $state(false);
    
    // Profile Editor Dialog State
    let profileEditorOpen = $state(false);
    
    let sharePopoverOpen = $state(false);
    let shareToCommunitiesOpen = $state(false);
    let shareEditorsOpen = $state(false);
    let shareLinksOpen = $state(false);
    
    // Import & Export States
    let importExportPopoverOpen = $state(false);
    let liaScriptExportDialogOpen = $state(false);
    let publishToEdufeedDialogOpen = $state(false);
    let importDialogOpen = $state(false);
    
    // Wissenswertes States
    let wissenswertesPopoverOpen = $state(false);
    let faqDialogOpen = $state(false);
    let publicBoardsDialogOpen = $state(false);
    let newBoardDialogOpen = $state(false);
    let importFile = $state<File | null>(null);
    let importMode = $state<'merge' | 'new' | 'overwrite'>('merge');
    
    // Board Settings Form
    let metaForm = $state({
        title: '',
        description: '',
        tags: '',
        license: 'cc-by-4.0',
        publishState: 'private' as PublishState
    });
    
    // Derived values for board settings
    let currentBoardTitle = $derived(boardStore.boardMeta.name || 'Mein Projekt Board');
    let currentBoardDescription = $derived(boardStore.boardMeta.description || '');
    let currentBoardPublishState = $derived(boardStore.data?.publishState || 'private');
    let currentBoardLicense = $derived(boardStore.data?.ccLicense || 'cc-by-4.0');
    let currentUserRole = $derived(boardStore.getCurrentUserRole());
    let canEditBoardMeta = $derived(currentUserRole === BoardRole.OWNER);
    
    // Linked repos (owner-only, saved at once like the board event they live in)
    let repoInput = $state('');
    let repoError = $state('');
    let linkedRepos = $derived(boardStore.data?.repos ?? []);

    function addRepo() {
        const link = parseRepoRef(repoInput);
        if (!link) {
            repoError = 'Kein gültiger Repo-Link';
            return;
        }
        repoError = '';
        repoInput = '';
        if (linkedRepos.some((r) => r.coord === link.coord)) return;
        boardStore.updateCurrentBoardMeta({ repos: [...linkedRepos, link] });
    }

    function removeRepo(coord: string) {
        boardStore.updateCurrentBoardMeta({ repos: linkedRepos.filter((r) => r.coord !== coord) });
    }

    const repoName = (coord: string) =>
        issueInbox.repos.find((r) => r.coord === coord)?.name ?? coord.split(':').slice(2).join(':');

    // CC License options
    const ccLicenses = [
        { value: 'cc0', label: 'CC0 1.0 (Public Domain)' },
        { value: 'cc-by-4.0', label: 'CC BY 4.0 (Attribution)' },
        { value: 'cc-by-sa-4.0', label: 'CC BY-SA 4.0 (Attribution-ShareAlike)' },
        { value: 'cc-by-nc-4.0', label: 'CC BY-NC 4.0 (Attribution-NonCommercial)' },
        { value: 'cc-by-nd-4.0', label: 'CC BY-ND 4.0 (Attribution-NoDerivs)' },
        { value: 'cc-by-nc-sa-4.0', label: 'CC BY-NC-SA 4.0 (Attribution-NonCommercial-ShareAlike)' },
        { value: 'cc-by-nc-nd-4.0', label: 'CC BY-NC-ND 4.0 (Attribution-NonCommercial-NoDerivs)' }
    ];

    // ⚠️ FIXED: Trigger shared boards loading in $effect (not in $derived!)
    // This prevents state_unsafe_mutation error
    $effect(() => {
        // Trigger when user logs in/out
        const user = authStore.currentUser;
        if (user) {
            boardStore.triggerLoadSharedBoards();
        }
    });
    
    // Sync form data when dialog opens
    $effect(() => {
        if (settingsDialogOpen && !previousDialogState) {
            metaForm.title = currentBoardTitle;
            metaForm.description = currentBoardDescription;
            metaForm.tags = boardStore.data?.tags?.join(', ') || '';
            metaForm.license = currentBoardLicense;
            metaForm.publishState = currentBoardPublishState;
        }
        previousDialogState = settingsDialogOpen;
    });

    // Einladungen: geteilte Boards von Ownern, von denen der Nutzer noch kein Board angenommen hat
    let pendingBoards = $derived.by(() => {
        boardStore.updateTrigger;
        return boardStore.pendingSharedBoards();
    });
    let showAllPending = $state(false);

    // Abgeleitete Boards-Liste (mit Filterung + geteilte Boards)
    let filteredBoards = $derived.by(() => {
        // ⚡ KRITISCH: updateTrigger für Reaktivität!
        // Ohne dies wird die Liste nicht aktualisiert bei neuen Boards von Nostr
        boardStore.updateTrigger;
        
        // Eigene Boards + Boards bei denen User Maintainer/Follower ist
        const ownBoards = boardStore.filterBoards(searchQuery);
        const sharedBoards = boardStore.filterSharedBoards(searchQuery);
        
        // Eigene Boards anreichern: Prüfe ob Board dem aktuellen User gehört
        // getAllBoards() gibt auch Boards zurück bei denen User Maintainer (Editor) ist!
        const currentPubkey = authStore.getPubkey();
        const enrichedOwnBoards = ownBoards.map(board => {
            const isOwner = !board.author || board.author === currentPubkey;
            return {
                ...board,
                isShared: !isOwner,
                userRole: isOwner ? 'owner' : 'editor'
            };
        });
        
        // Kombiniere beide Listen und entferne Duplikate
        // ⚠️ WICHTIG: Bei Duplikaten (Board ist sowohl own als auch shared) bevorzuge shared-Metadaten
        // Dies verhindert dass Editor-Klicks fälschlich deleteBoard() auslösen
        const boardMap = new Map();
        
        // Füge erst eigene Boards hinzu
        for (const board of enrichedOwnBoards) {
            boardMap.set(board.id, board);
        }
        
        // Überschreibe mit shared boards (damit isShared/userRole korrekt sind)
        for (const board of sharedBoards) {
            boardMap.set(board.id, board);
        }

        // ✅ Aktives Fremd-Board einfügen wenn es nicht in boardMap ist (z.B. nach Seiten-Reload).
        // Nach einem Reload ist cachedSharedBoards leer (onAuthChanged clears it) und die Nostr-
        // Abfrage noch nicht abgeschlossen. Das Board ist aber in localStorage vorhanden und wird
        // vom Store geladen – es fehlt nur in der Sidebar-Liste.
        const activeBoardId = boardStore.data?.id;
        const activeBoard = boardStore.data;
        if (
            activeBoardId &&
            activeBoardId === currentBoardId &&
            !boardMap.has(activeBoardId) &&
            activeBoard?.author &&
            activeBoard.author !== authStore.getPubkey()
        ) {
            const lastAccTimestamp = activeBoard.lastAccessedAt
                ? new Date(activeBoard.lastAccessedAt).getTime()
                : undefined;
            const updatedTimestamp = activeBoard.updatedAt
                ? new Date(activeBoard.updatedAt).getTime()
                : undefined;
            const createdTimestamp = activeBoard.createdAt
                ? new Date(activeBoard.createdAt).getTime()
                : Date.now();
            // Ermittle die echte Rolle aus dem geladenen Board (korrekt für Editor/Viewer)
            const activeBoardRole = boardStore.getCurrentUserRole();
            const activeBoardRoleStr = activeBoardRole === 'owner' ? 'owner'
                : activeBoardRole === 'editor' ? 'editor'
                : 'viewer';
            boardMap.set(activeBoardId, {
                id: activeBoardId,
                name: activeBoard.name,
                description: activeBoard.description,
                createdAt: createdTimestamp,
                updatedAt: updatedTimestamp,
                lastAccessed: lastAccTimestamp,
                isShared: true,
                userRole: activeBoardRoleStr,
                author: activeBoard.author
            });
        }
        
        // Konvertiere zu Array und sortiere nach lastAccessed (neueste zuerst)
        const uniqueBoards = Array.from(boardMap.values()).sort((a, b) => {
            const timeA = a.lastAccessed || a.updatedAt || a.createdAt || 0;
            const timeB = b.lastAccessed || b.updatedAt || b.createdAt || 0;
            return timeB - timeA; // Neueste zuerst
        });
        
        return uniqueBoards;
    });

    /**
     * Navigiere zur naddr-URL des aktuellen Boards.
     * Nutzt replaceState damit kein neuer History-Eintrag pro Board-Wechsel entsteht.
     */
    function navigateToBoardUrl() {
        const board = boardStore.data;
        
        // Demo-Board Check: Keine naddr-URL für Demo-Boards erstellen
        const isDemoBoard = board?.id === 'demo-board' || 
                           board?.author === 'demo' || 
                           board?.author === '0000000000000000000000000000000000000000000000000000000000000000';
        
        if (isDemoBoard) {
            // Demo-Board: Bleibe auf /cardsboard/ (keine naddr)
            goto('/cardsboard/', { replaceState: true });
        } else if (board?.author) {
            try {
                const naddrUrl = createBoardNaddrUrl(board.id, board.author);
                goto(naddrUrl, { replaceState: true });
            } catch (error) {
                console.warn('⚠️ Konnte naddr-URL nicht erstellen:', error);
                // Fallback: Bleibe auf /cardsboard/
                goto('/cardsboard/', { replaceState: true });
            }
        } else {
            // Kein Author (z.B. lokales Board ohne Nostr-Pubkey) → einfache URL
            goto('/cardsboard/', { replaceState: true });
        }
    }

    // Event: Neues Board erstellen
    async function handleCreateBoard(result: { name: string; kind: 'learning' | 'issues'; repos: RepoLink[]; encrypted: boolean }) {
        isCreating = true;
        try {
            const newBoardId = boardStore.createBoard(
                result.name,
                undefined,
                { ...(result.kind === 'issues' ? { columns: ISSUE_BOARD_COLUMNS, repos: result.repos } : {}), encrypted: result.encrypted }
            );
            boardStore.loadBoard(newBoardId);
            currentBoardId = newBoardId;
            navigateToBoardUrl();

            searchQuery = '';
        } catch (error) {
            console.error('❌ Fehler beim Erstellen:', error);
            toast.error('Board konnte nicht erstellt werden', { description: error instanceof Error ? error.message : undefined });
        } finally {
            isCreating = false;
        }
    }

    // Event: Board auswählen/laden
    async function handleSelectBoard(boardId: string) {
        if (boardId === currentBoardId) {
            console.log('📌 Board bereits aktiv:', boardId);
            return;
        }
        
        isLoading = true;
        try {
            const success = boardStore.loadBoard(boardId);
            if (success) {
                currentBoardId = boardId;
                navigateToBoardUrl();
                console.log('✅ Board geladen:', boardId);
            }
        } catch (error) {
            console.error('❌ Fehler beim Laden:', error);
        } finally {
            isLoading = false;
        }
    }

    // Event: Board löschen oder verlassen
    async function handleDeleteBoard(boardId: string, event: Event) {
        event.stopPropagation();
        
        // Finde das Board in der gefilterten Liste um isShared und userRole zu prüfen
        const targetBoard = filteredBoards.find(b => b.id === boardId);
        
        // Fallback: Wenn Board nicht in filteredBoards, prüfe ob es ein Fremd-Board ist
        const isShared = targetBoard?.isShared ?? (boardStore.data?.id === boardId && boardStore.data?.author !== authStore.getPubkey() && !!boardStore.data?.author);
        const storeRole = boardId === boardStore.data?.id ? boardStore.getCurrentUserRole() : null;
        const userRole = targetBoard?.userRole ?? (storeRole === 'owner' ? 'owner' : storeRole === 'editor' ? 'editor' : storeRole === 'viewer' ? 'viewer' : 'owner');
        
        const actionText = isShared 
            ? (userRole === 'owner' ? 'Board löschen' : 'Board verlassen')
            : 'Board löschen';
            
        const warningText = isShared && userRole !== 'owner'
            ? '⚠️ Dieses Board wirklich verlassen? Sie verlieren den Zugang!'
            : '⚠️ Dieses Board wirklich löschen? Die Aktion kann nicht rückgängig gemacht werden!';
        
        if (!confirm(warningText)) {
            return;
        }
        
        try {
            if (isShared && userRole !== 'owner') {
                // Board verlassen: Nutzer aus Maintainer/Follower Liste entfernen
                await boardStore.leaveBoard(boardId);
                console.log('🚪 Board verlassen:', boardId);
            } else {
                // Normales Löschen (eigenes Board oder Owner von geteiltem Board)
                const ok = boardStore.deleteBoard(boardId);
                if (ok) {
                    console.log('🗑️ Board gelöscht:', boardId);
                } else {
                    console.log('🚫 Board NICHT gelöscht (fehlende Berechtigung oder Schutz-Guard):', boardId);
                }
            }
            
            // Wenn das gelöschte Board das aktuelle war, wird loadBoard() automatisch ein anderes laden
            if (boardId === currentBoardId) {
                const remaining = boardStore.getAllBoards();
                if (remaining.length > 0) {
                    currentBoardId = remaining[0].id;
                }
            }
        } catch (error) {
            console.error('❌ Fehler beim Löschen/Verlassen:', error);
        }
    }

    // Formatierung: Datum
    function formatDate(timestamp: number): string {
        const date = new Date(timestamp);
        const today = new Date();
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        
        if (date.toDateString() === today.toDateString()) {
            return date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        } else if (date.toDateString() === yesterday.toDateString()) {
            return 'Gestern';
        } else {
            return date.toLocaleDateString('de-DE', { month: 'short', day: 'numeric' });
        }
    }
    
    // Board Settings: Save handler
    function handleSaveBoardSettings() {
        if (!canEditBoardMeta) {
            toast.error('Keine Berechtigung', {
                description: 'Nur der Board-Owner kann Metadaten bearbeiten.'
            });
            return;
        }
        
        try {
            // Update board metadata
            boardStore.updateCurrentBoardMeta({
                name: metaForm.title,
                description: metaForm.description,
                tags: metaForm.tags.split(',').map(t => t.trim()).filter(Boolean),
                ccLicense: metaForm.license,
                // encrypted is fixed at creation; the form never changes it
                ...(metaForm.publishState === 'encrypted' ? {} : { publishState: metaForm.publishState })
            });
            
            toast.success('✅ Board-Einstellungen gespeichert');
            settingsDialogOpen = false;
        } catch (error) {
            console.error('❌ Fehler beim Speichern:', error);
            toast.error('Fehler beim Speichern der Einstellungen');
        }
    }
</script>

<div class="flex flex-col gap-3 h-full overflow-hidden p-2">
    
    <!-- Expandable Menu (Dropdown-Style) -->
    {#if hamburgerMenuOpen}
        <div transition:slide={{ duration: 200 }} class="border-b rounded -mx-0 -mt-2 mb-1 max-h-[40vh] overflow-y-auto bg-[var(--card)]">
            <!-- 1. Einstellungen (Board Settings) -->
            <MenuItem 
                icon={PackageOpenIcon} 
                label="Einstellungen"
                onclick={() => { 
                    settingsDialogOpen = true;
                    hamburgerMenuOpen = false;
                }}
                disabled={!authStore.isAuthenticated}
                showBorder={false}
            />
            
            <!-- 2. Import & Export Menu Item with Popover Submenu -->
            <Popover.Root bind:open={importExportPopoverOpen}>
                <Popover.Trigger class="w-full">
                    <MenuItem 
                        icon={DownloadIcon} 
                        label="Import & Export" 
                        onclick={() => {}}
                        showBorder={false}
                        showChevron={true}
                    />
                </Popover.Trigger>
                <Popover.Content side="right" align="start" class="w-56 p-0">
                    <div class="space-y-0">
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem 
                                icon={UploadIcon} 
                                label="Von JSON importieren" 
                                onclick={() => { 
                                    importDialogOpen = true;
                                    importExportPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem 
                                icon={DownloadIcon} 
                                label="Als JSON downloaden" 
                                onclick={() => { 
                                    try {
                                        const jsonString = boardStore.exportBoardAsJson(true);
                                        const blob = new Blob([jsonString], { type: 'application/json' });
                                        const url = URL.createObjectURL(blob);
                                        const boardName = boardStore.data?.name?.replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'board';
                                        const dateStr = new Date().toISOString().split('T')[0];
                                        const filename = `${boardName}_${dateStr}.json`;
                                        const a = document.createElement('a');
                                        a.href = url;
                                        a.download = filename;
                                        document.body.appendChild(a);
                                        a.click();
                                        document.body.removeChild(a);
                                        URL.revokeObjectURL(url);
                                        toast.success('Board als JSON exportiert');
                                        importExportPopoverOpen = false;
                                        hamburgerMenuOpen = false;
                                    } catch (error) {
                                        console.error('❌ Export fehlgeschlagen:', error);
                                        toast.error('Export fehlgeschlagen');
                                    }
                                }}
                            />
                        </div>
                        
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem 
                                icon={FileTextIcon} 
                                label="Als Liascript exportieren" 
                                onclick={() => { 
                                    liaScriptExportDialogOpen = true;
                                    importExportPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                    </div>
                </Popover.Content>
            </Popover.Root>
            
            <!-- 3. Teilen (Share): on encrypted boards only for the owner, and only edit rights -->
            {#if currentBoardPublishState === 'encrypted' && !(boardStore.data?.keyId && boardStore.data?.author === authStore.getPubkey())}
                <p class="px-3 py-2 text-sm text-muted-foreground" data-testid="share-disabled-encrypted">Nur der Owner kann dieses verschlüsselte Board teilen; ältere verschlüsselte Boards lassen sich gar nicht teilen.</p>
            {:else}
            <Popover.Root bind:open={sharePopoverOpen}>
                <Popover.Trigger class="w-full">
                    <MenuItem 
                        icon={Share2Icon} 
                        label="Teilen" 
                        onclick={() => {}}
                        showBorder={false}
                        showChevron={true}
                    />
                </Popover.Trigger>
                <Popover.Content side="right" align="start" class="w-56 p-0">
                    <div class="space-y-0">
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={UserPlusIcon}
                                label="Schreibrechte zuweisen"
                                onclick={() => {
                                    shareEditorsOpen = true;
                                    sharePopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <!-- encrypted boards: only edit rights (the board key goes along), no links or publishing -->
                        {#if currentBoardPublishState !== 'encrypted'}
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={LinkIcon}
                                label="Link für Beobachter"
                                onclick={() => {
                                    shareLinksOpen = true;
                                    sharePopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem 
                                icon={UsersIcon} 
                                label="In Communities teilen" 
                                onclick={() => { 
                                    shareToCommunitiesOpen = true;
                                    sharePopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem 
                                icon={SendIcon} 
                                label="An Edufeed senden" 
                                onclick={() => { 
                                    publishToEdufeedDialogOpen = true;
                                    sharePopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        {/if}
                    </div>
                </Popover.Content>
            </Popover.Root>
            {/if}
            
            <!-- 4. Board duplizieren -->
            <MenuItem 
                icon={SquarePlusIcon} 
                label="Board duplizieren" 
                onclick={() => {
                    if (!currentBoardId) {
                        toast.error('Kein Board ausgewählt');
                        return;
                    }
                    
                    hamburgerMenuOpen = false;
                    
                    try {
                        const newBoardId = boardStore.duplicateBoard(currentBoardId);
                        if (newBoardId) {
                            // Switch to the duplicated board
                            window.location.href = `/cardsboard?board=${newBoardId}`;
                        }
                    } catch (error) {
                        console.error('❌ Fehler beim Duplizieren:', error);
                        toast.error('Fehler beim Duplizieren des Boards');
                    }
                }}
                showBorder={false}
            />

            <!-- 4b. Versionen -->
            <VersionHistory />
            
            <!-- 5. Board löschen / verlassen -->
            <MenuItem 
                icon={TrashIcon} 
                label={(() => {
                    const targetBoard = filteredBoards.find(b => b.id === currentBoardId);
                    const isShared = targetBoard?.isShared ?? (boardStore.data?.author !== authStore.getPubkey() && !!boardStore.data?.author);
                    const userRole = targetBoard?.userRole ?? boardStore.getCurrentUserRole() ?? 'owner';
                    return isShared && userRole !== 'owner' ? 'Board verlassen' : 'Board löschen';
                })()}
                variant="danger"
                onclick={() => {
                    if (!currentBoardId) {
                        toast.error('Kein Board ausgewählt');
                        return;
                    }
                    
                    const targetBoard = filteredBoards.find(b => b.id === currentBoardId);
                    const isShared = targetBoard?.isShared ?? (boardStore.data?.author !== authStore.getPubkey() && !!boardStore.data?.author);
                    // Fallback: getCurrentUserRole() wenn Board noch nicht in filteredBoards (z.B. direkt nach Reload)
                    const storeRole = boardStore.getCurrentUserRole();
                    const userRole = targetBoard?.userRole ?? (storeRole === 'owner' ? 'owner' : storeRole === 'editor' ? 'editor' : 'viewer');
                    
                    const warningText = isShared && userRole !== 'owner'
                        ? '⚠️ Dieses Board wirklich verlassen? Sie verlieren den Zugang!'
                        : '⚠️ Dieses Board wirklich löschen? Die Aktion kann nicht rückgängig gemacht werden!';
                    
                    if (!confirm(warningText)) {
                        return;
                    }
                    
                    hamburgerMenuOpen = false;
                    
                    try {
                        if (isShared && userRole !== 'owner') {
                            boardStore.leaveBoard(currentBoardId);
                            console.log('🚪 Board verlassen:', currentBoardId);
                            toast.success('Board erfolgreich verlassen');
                        } else {
                            const ok = boardStore.deleteBoard(currentBoardId);
                            if (ok) {
                                console.log('🗑️ Board gelöscht:', currentBoardId);
                                toast.success('Board erfolgreich gelöscht');
                            } else {
                                console.log('🚫 Board NICHT gelöscht (fehlende Berechtigung):', currentBoardId);
                                toast.error('Fehler: Board konnte nicht gelöscht werden');
                                return;
                            }
                        }
                        
                        // Switch to another board
                        const remaining = boardStore.getAllBoards();
                        if (remaining.length > 0) {
                            const newBoardId = remaining[0].id;
                            boardStore.loadBoard(newBoardId);
                            currentBoardId = newBoardId;
                            navigateToBoardUrl();
                        } else {
                            currentBoardId = '';
                            goto('/cardsboard/', { replaceState: true });
                        }
                    } catch (error) {
                        console.error('❌ Fehler beim Löschen/Verlassen:', error);
                        toast.error('Fehler beim Löschen des Boards');
                    }
                }}
                disabled={!currentBoardId || !authStore.isAuthenticated}
                showBorder={false}
            />
            
            <!-- 6. Wissenswertes -->
            <Popover.Root bind:open={wissenswertesPopoverOpen}>
                <Popover.Trigger class="w-full">
                    <MenuItem 
                        icon={FileTextIcon} 
                        label="Wissenswertes" 
                        onclick={() => {}}
                        showBorder={false}
                        showChevron={true}
                    />
                </Popover.Trigger>
                <Popover.Content side="right" align="start" class="w-56 p-0">
                    <div class="space-y-0">
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={HouseIcon}
                                label="Willkommen"
                                onclick={() => {
                                    goto('/willkommen', {});
                                }}
                            />
                        </div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={GlobeIcon}
                                label="Öffentliche Boards"
                                onclick={() => {
                                    publicBoardsDialogOpen = true;
                                    wissenswertesPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <div class="border-t"></div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={FileTextIcon}
                                label="Source Code"
                                onclick={() => {
                                    window.open(settingsStore.settings.sourceCodeUrl, "_blank");
                                    wissenswertesPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={BookIcon}
                                label="Dokumentation"
                                onclick={() => {
                                    window.open(settingsStore.settings.documentationUrl, "_blank");
                                    wissenswertesPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={InfoIcon}
                                label="Über"
                                onclick={() => {
                                    window.open(settingsStore.settings.aboutUrl, "_blank");
                                    wissenswertesPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                        <div class="border-t"></div>
                        <div class="px-1 py-1 editor-menu-item rounded-sm cursor-pointer transition-colors">
                            <SubmenuItem
                                icon={CircleQuestionMarkIcon}
                                label="FAQ"
                                onclick={() => {
                                    faqDialogOpen = true;
                                    wissenswertesPopoverOpen = false;
                                    hamburgerMenuOpen = false;
                                }}
                            />
                        </div>
                    </div>
                </Popover.Content>
            </Popover.Root>
        </div>
    {/if}
    
    <h2 class="text-lg font-semibold upper">Meine Boards</h2>

    <div class="m-0 flex-shrink-0">
        <div class="relative">
            <SearchIcon class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
                type="text"
                placeholder="Boards suchen..."
                bind:value={searchQuery}
                class="h-9 pl-9"
            />
        </div>
    </div>

    {#if pendingBoards.length > 0}
        <section class="flex-shrink-0 space-y-1" aria-label="Einladungen">
            <h3 class="text-xs font-semibold text-muted-foreground">Einladungen ({pendingBoards.length})</h3>
            {#each showAllPending ? pendingBoards : pendingBoards.slice(0, 10) as invite (invite.id)}
                <div
                    data-testid="board-invitation"
                    class="flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-1 text-sm"
                >
                    <div class="min-w-0 flex-1">
                        <div class="truncate font-medium">{invite.name}</div>
                        <div class="truncate text-xs text-muted-foreground">
                            von {authStore.getDisplayNameForPubkey(invite.author ?? '')}
                        </div>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        class="h-7 w-7"
                        title="Annehmen"
                        aria-label={`Einladung zu ${invite.name} annehmen`}
                        onclick={() => boardStore.acceptSharedBoard(invite.id)}
                    >
                        <CheckIcon class="h-4 w-4" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        class="h-7 w-7"
                        title="Ablehnen"
                        aria-label={`Einladung zu ${invite.name} ablehnen`}
                        onclick={() => boardStore.declineSharedBoard(invite.id)}
                    >
                        <XIcon class="h-4 w-4" />
                    </Button>
                </div>
            {/each}
            {#if pendingBoards.length > 10 && !showAllPending}
                <Button variant="link" size="sm" class="h-6 px-0" onclick={() => (showAllPending = true)}>
                    Alle {pendingBoards.length} anzeigen
                </Button>
            {/if}
        </section>
    {/if}

    <!-- Boards-Liste -->
    <div class="flex-1 overflow-y-auto space-y-2 min-h-0">
        {#if filteredBoards.length === 0 && !authStore.isAuthenticated}
            <div class="flex flex-col items-center justify-center h-32 text-xs text-muted-foreground text-center space-y-2">
                <p>👋 Willkommen!</p>
                <p>Probieren Sie unsere Demo aus</p>
                <p>oder melden Sie sich an.</p>
            </div>
        {:else if filteredBoards.length === 0}
            <div class="flex items-center justify-center h-32 text-xs text-muted-foreground">
                {#if searchQuery.trim()}
                    Keine Boards gefunden
                {:else}
                    Noch keine Boards
                {/if}
            </div>
        {:else}
            {#each filteredBoards as board (board.id)}
                {@const isActive = currentBoardId === board.id}
                <div
                    animate:safeFlip={{ duration: 300 }}
                    data-testid="board-list-item"
                    class="w-full board-list-item rounded-md border border-border px-1 py-1 text-sm transition-all relative bg-[var(--board-bg)] dark:bg-[var(--card)] hover:bg-[var(--card-hover)] shadow-sm
                        {isActive
                            ? 'active-board'
                            : ''}"
                >
                    <button
                        onclick={() => handleSelectBoard(board.id)}
                        disabled={isLoading}
                        class="w-full text-left pr-10 p-1.5"
                        title={`${board.name}${isActive ? ' (✅ Aktives Board)' : ''}`}
                    >
                        <!-- Board Name mit Unseen Changes Badge -->
                        <div class="font-medium flex items-start gap-2 board-title text-sm md:text-base leading-snug">
                            {#if isActive}
                                <!-- Active indicator icon -->
                                <!-- <SquareArrowRight class="active-board-indicator"/> -->
                            {/if}
                            {board.name}
                        </div>
                        
                        <!-- Description (optional) -->
                        {#if board.description}
                            <div class="text-xs opacity-75 line-clamp-2 leading-snug">
                                {board.description}
                            </div>
                        {/if}
                        
                        <!-- Erstellungs-Datum -->
                        <div class="text-xs opacity-60 mt-1">
                            {formatDate(board.createdAt)}
                        </div>
                    </button>

                    <!-- Right icon rail: always visible for accessibility -->
                    <div class="absolute right-2 top-1/2 -translate-y-1/2 flex flex-col items-center gap-1.5">
                        {#if board.isShared}
                            <span
                                class="inline-flex h-6 w-6 items-center justify-center rounded-full border text-muted-foreground"
                                title={board.userRole === 'editor' ? 'Geteiltes Board (Editor)' : 'Geteiltes Board (Viewer)'}
                                aria-label={board.userRole === 'editor' ? 'Geteiltes Board, Editor' : 'Geteiltes Board, Viewer'}
                            >
                                {#if board.userRole === 'editor'}
                                    <PencilIcon class="h-3 w-3" />
                                {:else}
                                    <EyeIcon class="h-3 w-3" />
                                {/if}
                            </span>
                        {/if}

                        {#if board.hasUnseenChanges && !isActive}
                            <span
                                class="inline-flex h-6 w-6 items-center justify-center rounded-full border bg-accent/10 text-accent"
                                title="Ungelesene Aenderungen"
                                aria-label="Ungelesene Aenderungen"
                            >
                                <CircleIcon class="h-2.5 w-2.5 fill-accent text-accent animate-pulse" />
                            </span>
                        {/if}

                        {#if !board.isShared || board.userRole === 'owner' || board.userRole === 'editor'}
                            <button
                                onclick={(e) => handleDeleteBoard(board.id, e)}
                                class="destructive inline-flex h-6 w-6 items-center justify-center rounded-full border bg-background hover:bg-destructive/10 transition-colors trash"
                                title={board.isShared && board.userRole !== 'owner' ? 'Board verlassen' : 'Board löschen'}
                                aria-label={board.isShared && board.userRole !== 'owner' ? 'Board verlassen' : 'Board löschen'}
                                type="button"
                            >
                                <TrashIcon class="h-3.5 w-3.5" />
                            </button>
                        {/if}
                    </div>
                </div>
            {/each}
        {/if}
    </div>

    <Button
        onclick={authStore.isAuthenticated ? () => { newBoardDialogOpen = true; } : null}
        disabled={authStore.isAuthenticated ? false : true}
        class="w-full gap-2 h-auto py-2 whitespace-normal"
        variant="default"
        data-testid="create-board-button"
    >
        {#if isCreating}
            <LoaderIcon class="h-4 w-4 animate-spin flex-shrink-0" />
        {:else}
            <SquarePlusIcon class="h-4 w-4 flex-shrink-0" />
        {/if}
        <span class="break-words text-left">Neues Board</span>
    </Button>
</div>

<NewBoardDialog bind:open={newBoardDialogOpen} onCreate={handleCreateBoard} />

<!-- Board Settings Dialog -->
<Dialog.Root bind:open={settingsDialogOpen}>
    <Dialog.Content class="w-[95vw] sm:w-auto sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <Dialog.Header>
            <Dialog.Title>Board-Einstellungen</Dialog.Title>
            <Dialog.Description>
                {#if !canEditBoardMeta}
                    <span class="text-xs text-muted-foreground">Nur der Board-Owner kann diese Einstellungen bearbeiten.</span>
                {/if}
            </Dialog.Description>
        </Dialog.Header>
        <div class="space-y-4 py-4">
            <div class="space-y-2">
                <Label for="board-title">Titel</Label>
                <Input
                    id="board-title"
                    bind:value={metaForm.title}
                    placeholder="Projekt-Titel"
                    readonly={!canEditBoardMeta}
                />
            </div>
            
            <div class="space-y-2">
                <Label for="board-description">Beschreibung</Label>
                <textarea
                    id="board-description"
                    bind:value={metaForm.description}
                    placeholder="Projekt-Beschreibung"
                    readonly={!canEditBoardMeta}
                    rows="4"
                    class="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                ></textarea>
            </div>
            
            <div class="space-y-2">
                <Label>Veröffentlichungsstatus</Label>
                {#if metaForm.publishState === 'encrypted'}
                    <p class="text-sm" data-testid="board-encrypted-state">Verschlüsselt (nur du und deine Editoren können es lesen). Das lässt sich nicht ändern.</p>
                {:else}
                <RadioGroup.Root bind:value={metaForm.publishState} disabled={!canEditBoardMeta}>
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="private" id="state-private" />
                        <Label for="state-private" class="font-normal">Nicht gelistet (für alle mit Relay-Zugang lesbar, nicht verschlüsselt)</Label>
                    </div>
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="published" id="state-published" />
                        <Label for="state-published" class="font-normal">Veröffentlicht (in „Öffentliche Boards“ gelistet)</Label>
                    </div>
                </RadioGroup.Root>
                {/if}
                {#if isLocalOnly(boardStore.data?.id)}
                    <p class="text-sm text-muted-foreground">Dieses Board liegt bisher nur auf diesem Gerät. Erst wenn du hier speicherst, geht es an deine Relays.</p>
                {/if}
            </div>
            
            <div class="space-y-2">
                <Label for="board-tags">Tags (komma-getrennt)</Label>
                <Input
                    id="board-tags"
                    bind:value={metaForm.tags}
                    placeholder="tag1, tag2, tag3"
                    readonly={!canEditBoardMeta}
                />
            </div>
            
            <div class="space-y-2">
                <Label for="cc-license">Creative Commons Lizenz</Label>
                <select
                    id="cc-license"
                    bind:value={metaForm.license}
                    class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={!canEditBoardMeta}
                >
                    {#each ccLicenses as license (license.value)}
                        <option value={license.value}>{license.label}</option>
                    {/each}
                </select>
            </div>
            {#if canEditBoardMeta}
            <div class="space-y-2">
                <Label for="board-repo">Repo verknüpfen</Label>
                <div class="flex gap-2">
                    <Input
                        id="board-repo"
                        bind:value={repoInput}
                        placeholder="naddr1…, nostr://… oder gitworkshop.dev-Link"
                        aria-invalid={repoError ? 'true' : undefined}
                        aria-describedby={repoError ? 'board-repo-error' : undefined}
                        onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRepo(); } }}
                    />
                    <Button variant="outline" onclick={addRepo}>Repo hinzufügen</Button>
                </div>
                {#if repoError}
                    <p id="board-repo-error" class="text-sm text-destructive">{repoError}</p>
                {/if}
                {#if linkedRepos.length}
                    <ul class="space-y-1">
                        {#each linkedRepos as repo (repo.coord)}
                            <li class="flex items-center justify-between gap-2 rounded-md border px-3 py-1 text-sm">
                                <span class="truncate">{repoName(repo.coord)}</span>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    class="h-7 w-7"
                                    aria-label={`Repo ${repoName(repo.coord)} entfernen`}
                                    onclick={() => removeRepo(repo.coord)}
                                >
                                    <TrashIcon class="h-4 w-4" />
                                </Button>
                            </li>
                        {/each}
                    </ul>
                {/if}
            </div>
            {/if}
        </div>
        
        <Dialog.Footer>
            <Button
                variant="outline"
                onclick={() => { settingsDialogOpen = false; }}
            >
                Abbrechen
            </Button>
            <Button
                onclick={handleSaveBoardSettings}
                disabled={!canEditBoardMeta}
            >
                Speichern
            </Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>

<!-- Profile Editor Dialog -->
<ProfileEditor open={profileEditorOpen} onClose={() => profileEditorOpen = false} />

<!-- Import Dialog -->
<Dialog.Root bind:open={importDialogOpen}>
    <Dialog.Content class="sm:max-w-md">
        <Dialog.Header>
            <Dialog.Title>Board importieren</Dialog.Title>
            <Dialog.Description>
                Wählen Sie eine JSON-Datei zum Importieren
            </Dialog.Description>
        </Dialog.Header>
        <div class="space-y-4 py-4">
            <div class="space-y-2">
                <Label>Import-Modus</Label>
                <RadioGroup.Root bind:value={importMode}>
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="merge" id="mode-merge" />
                        <Label for="mode-merge" class="font-normal">Zusammenführen (neue IDs)</Label>
                    </div>
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="new" id="mode-new" />
                        <Label for="mode-new" class="font-normal">Als neue Kopie</Label>
                    </div>
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="overwrite" id="mode-overwrite" />
                        <Label for="mode-overwrite" class="font-normal">Überschreiben (Vorsicht!)</Label>
                    </div>
                </RadioGroup.Root>
            </div>
            <div class="space-y-2">
                <Label for="import-file">JSON-Datei</Label>
                <Input
                    id="import-file"
                    type="file"
                    accept=".json"
                    onchange={(e) => {
                        const input = e.target as HTMLInputElement;
                        importFile = input.files?.[0] || null;
                    }}
                />
            </div>
        </div>
        <Dialog.Footer>
            <Button
                variant="outline"
                onclick={() => { importDialogOpen = false; importFile = null; }}
            >
                Abbrechen
            </Button>
            <Button
                onclick={async () => {
                    if (!importFile) {
                        toast.error('Bitte wählen Sie eine Datei');
                        return;
                    }
                    try {
                        const jsonString = await importFile.text();
                        const result = boardStore.importBoardFromJson(jsonString, importMode);
                        if (result.success && result.board) {
                            // 🔥 CRITICAL: Board MUSS zuerst gespeichert werden!
                            // importBoardFromJson() gibt das Board nur im Speicher zurück.
                            // saveImportedBoard() speichert es in localStorage + setzt es als aktives Board.
                            const overwrite = importMode === 'overwrite';
                            boardStore.saveImportedBoard(result.board, overwrite);
                            
                            toast.success(`Board erfolgreich importiert: ${result.board.name}`);
                            importDialogOpen = false;
                            importFile = null;
                            navigateToBoardUrl();
                        } else {
                            toast.error(`Import fehlgeschlagen: ${result.error}`);
                        }
                    } catch (error) {
                        console.error('Import error:', error);
                        toast.error('Import fehlgeschlagen');
                    }
                }}
                disabled={!importFile}
            >
                Importieren
            </Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>

<!-- LiaScript Export Dialog -->
<LiaScriptExportDialog bind:open={liaScriptExportDialogOpen} />

<!-- Publish to Edufeed Dialog -->
<PublishToEdufeedDialog bind:open={publishToEdufeedDialogOpen} />

<!-- Share to Communities Dialog -->
<ShareToCommunitiesDialog bind:open={shareToCommunitiesOpen} />

            <!-- Share Dialogs (Links / Editoren) -->
            <ShareDialog bind:open={shareLinksOpen} mode="links" initialTab="nostr-link" />
            <ShareDialog bind:open={shareEditorsOpen} mode="editors" initialTab="editors" />

<!-- FAQ Dialog -->
<FAQDialog bind:open={faqDialogOpen} />

<!-- Public Boards Dialog -->
{#if publicBoardsDialogOpen}
    <PublicBoardsDialog bind:open={publicBoardsDialogOpen} />
{/if}

<style>
    div {
        --apply-flex: true;
    }
    
</style>
