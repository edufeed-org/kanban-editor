<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import { settingsStore } from '$lib/stores/settingsStore.svelte.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
	import { authStore } from '$lib/stores/authStore.svelte.js';
	import ColorSelector from './ColorSelector.svelte';
	import * as Avatar from '$lib/components/ui/avatar/index.js';
	import MarkdownRenderer from '$lib/components/ui/markdown-renderer/MarkdownRenderer.svelte';
	import MarkdownEditor from '$lib/components/ui/markdown-editor/MarkdownEditor.svelte';
	import { issueParticipants, issueUrl, statusLabel, ISSUE, type Role } from '$lib/nostr/gitIssues';
	import GitPullRequestIcon from '@lucide/svelte/icons/git-pull-request';
	import CircleDotIcon from '@lucide/svelte/icons/circle-dot';
	import GitStatusIcon from './GitStatusIcon.svelte';
	import EyeIcon from '@lucide/svelte/icons/eye';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import SendIcon from '@lucide/svelte/icons/send';
	import LoaderIcon from '@lucide/svelte/icons/loader';
	import TrashIcon from '@lucide/svelte/icons/trash';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import CheckIcon from '@lucide/svelte/icons/check';
	import SquarePlusIcon from '@lucide/svelte/icons/square-plus';
	import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
	import WifiOffIcon from '@lucide/svelte/icons/wifi-off';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';
	import UserCheckIcon from '@lucide/svelte/icons/user-check';
	import { Checkbox } from '$lib/components/ui/checkbox/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import LinkIcon from '@lucide/svelte/icons/link';
	import ImageIcon from '@lucide/svelte/icons/image';
	import BrainIcon from '@lucide/svelte/icons/brain';
	import OerImagePicker from '$lib/components/OerImagePicker.svelte';
	import { onMount, onDestroy, untrack } from 'svelte';
	import UserAvatar from '$lib/components/UserAvatar.svelte';
	import { fade, slide } from 'svelte/transition';

	interface Props {
		cardId: string | number;
		open: boolean;
		onEditMode?: () => void;
		readOnly?: boolean;
	}
	let { cardId, open = $bindable(), onEditMode, readOnly = false }: Props = $props();

	let commentText = $state('');
	let isSubmitting = $state(false);
	let editName = $state('');
	let selectedColor = $state('slate');
	let editDescription = $state('');
	let newLabelInput = $state('');
	let editLabels = $state<string[]>([]);
	let newLinkUrl = $state('');
	let newLinkTitle = $state('');
	let isEditingImage = $state(false);
	let editImageUrl = $state('');
	let imageMode = $state<'url' | 'oer'>('url');
	let isAddingLink = $state(false);
	let isEditingDescription = $state(false);
	let isImageModalOpen = $state(false);
	let editingLinkIndex = $state<number | null>(null);
	let editLinkUrl = $state('');
	let editLinkTitle = $state('');

	// Reference for scrolling
	// svelte-ignore non_reactive_update
	let actionBarRef: HTMLDivElement;

	// Subscription cleanup function
	let unsubscribeComments: (() => void) | undefined;

	/**
	 * 🔥 Load existing comments THEN subscribe to real-time updates
	 * 🚀 Wait for Nostr to be ready first (prevents race condition)
	 */
	onMount(async () => {
		// Guard: Ignore DnD placeholder cards (they're temporary and have no real data)
		if (String(cardId).includes('dnd-shadow-placeholder')) {
			console.debug('[CardViewDialog] Skipping DnD placeholder card:', cardId);
			return;
		}

		// Guard: Ensure card exists before loading comments
		const result = boardStore.findCardAndColumn(String(cardId));
		if (!result) {
			console.warn('[CardViewDialog] Card not found:', cardId);
			return;
		}

		// 🚀 Wait for Nostr to be ready before attempting Nostr operations
		if (!boardStore.nostrReady) {
			console.debug('[CardViewDialog] Waiting for Nostr to be ready...');
			// Wait up to 5 seconds for Nostr
			const maxWait = 5000;
			const startTime = Date.now();
			while (!boardStore.nostrReady && (Date.now() - startTime) < maxWait) {
				await new Promise(resolve => setTimeout(resolve, 100));
			}
			
			if (!boardStore.nostrReady) {
				console.warn('[CardViewDialog] Nostr not ready after timeout - skipping Nostr operations');
				return;
			}
		}

		// 1. Load existing comments from Nostr first
		await boardStore.loadComments(String(cardId));
		
		// 2. Then subscribe to new comments
		unsubscribeComments = boardStore.subscribeToComments(String(cardId));
	});

	/**
	 * 🔥 Cleanup subscription on unmount to prevent leaks
	 */
	onDestroy(() => {
		console.log('[CardViewDialog] Unmounting - cleaning up comment subscription');
		unsubscribeComments?.();
	});

	/**
	 * 🔥 Lese die Karte DIREKT aus boardStore.uiData
	 * Änderungen (z.B. neue Kommentare) sind sofort sichtbar!
	 */
	let currentCard = $derived.by(() => {
		for (const col of boardStore.uiData) {
			const found = col.items.find(c => String(c.id) === String(cardId));
			if (found) return found;
		}
		return null;
	});

	// Finde die Spalte für diese Karte (für AI-Kontext)
	let currentColumn = $derived.by(() => {
		for (const col of boardStore.uiData) {
			const found = col.items.find(c => String(c.id) === String(cardId));
			if (found) return col;
		}
		return null;
	});

	/**
	 * Fügt die Karte zum AI-Kontext hinzu (für Mobile Alternative)
	 */
	function handleAddToAIContext() {
		if (!currentCard || !currentColumn) return;
		
		const event = new CustomEvent('addCardToAIContext', {
			detail: {
				cardId: String(currentCard.id),
				cardName: currentCard.name,
				columnId: currentColumn.id,
				columnName: currentColumn.name
			}
		});
		window.dispatchEvent(event);
		
		// Optional: Dialog schließen nach Hinzufügen
		// open = false;
	}

	// Abgeleitete Werte
	let displayComments = $derived(currentCard?.comments || []);
	let card = $derived(currentCard || {
		id: cardId,
		name: 'Unbekannte Karte',
		description: '',
		comments: [],
		attendees: [],
		labels: [],
		color: 'slate',
		author: '',
		authorName: ''
	});

	const trackedUrl = $derived(card.tracked?.repo ? issueUrl({ id: card.tracked.eventId, repo: card.tracked.repo, kind: card.tracked.kind }) : '');

	// The text of a tracker card belongs to its issue
	const textLocked = $derived(readOnly || !!card.tracked);

	// Beschreibung aufgeteilt nach Teaser-Marker (+++)
	let descriptionParts = $derived.by(() => {
		const desc = card.description;
		if (!desc) return [];
		// Splitte bei +++ und filtere leere Teile
		const parts = desc.split(/\s*\+\+\+\s*/);
		return parts.filter(p => p.trim().length > 0);
	});

	// Sync the edit fields with the card. Local edits win while the dialog is open: a field follows a store update
	// only if the user has not changed it since the last sync (or it already equals the new value, e.g. after saving).
	// Opening the dialog or switching to another card re-initialises every field.
	let synced = { name: '', color: 'slate', description: '', labels: '[]' };
	let syncedFor: string | null = null;
	$effect(() => {
		const next = {
			name: card.name,
			color: card.color || 'slate',
			description: card.description || '',
			labels: JSON.stringify(card.labels || [])
		};
		const key = open ? String(cardId) : null;
		untrack(() => {
			const reset = key !== syncedFor;
			const follow = (local: string, field: keyof typeof next) =>
				reset || local === synced[field] || local === next[field];
			if (follow(editName, 'name')) editName = next.name;
			if (follow(selectedColor, 'color')) selectedColor = next.color;
			if (follow(editDescription, 'description')) editDescription = next.description;
			if (follow(JSON.stringify(editLabels), 'labels')) editLabels = JSON.parse(next.labels);
			synced = next;
			syncedFor = key;
		});
	});

	// Auto-focus & select title when dialog opens for a newly-created card
	// (e.g. default heading 'Neue Karte')
	// svelte-ignore non_reactive_update
	let titleInput: HTMLInputElement | null;

	$effect(() => {
		if (open && titleInput) {
			// Wait a tick to ensure DOM is rendered and editName is synced
			if (editName === 'Neue Karte') {
				setTimeout(() => {
					try {
						titleInput?.focus();
						titleInput?.select();
					} catch (e) {
						console.debug('Could not focus/select title input', e);
					}
				}, 50);
			}
		}
	});

	const attendees = $derived(
		card.tracked
			? issueParticipants(card.tracked.author, displayComments.map((c) => c.author))
			: card.attendees && card.attendees.length > 0
			? card.attendees
			: card.authorName
				? [card.authorName]
				: []
	);

	// Assignees and reviewers (tracker cards): the store re-checks permissions against a fresh announcement
	const assignees = $derived(card.tracked?.assignees ?? []);
	const reviewers = $derived(card.tracked?.reviewers ?? []);
	const isMaintainer = $derived.by(() => {
		const me = authStore.getPubkey();
		return !!me && !!card.tracked?.repo && (card.tracked.maintainers ?? []).includes(me);
	});
	const canAssign = $derived(isMaintainer);
	const isPr = $derived(!!card.tracked && card.tracked.kind !== ISSUE);
	const canReview = $derived(isPr && !!card.tracked?.repo && (isMaintainer || authStore.getPubkey() === card.tracked?.author));
	const roleCandidates = (current: string[]) =>
		[...new Set([...current, ...(card.tracked?.maintainers ?? []), ...attendees])].filter((pk): pk is string => typeof pk === 'string' && /^[0-9a-f]{64}$/.test(pk));
	let assigning = $state(false);
	async function toggleRole(role: Role, current: string[], pk: string, on: boolean) {
		assigning = true;
		try {
			await boardStore.setTrackedRole(String(cardId), role, on ? [...current, pk] : current.filter((p) => p !== pk));
		} finally {
			assigning = false;
		}
	}

	/**
	 * Handles comment submission.
	 * Der Store setzt author = Pubkey und authorName = Anzeigename (Pubkey wird fuer Loeschrechte gebraucht).
	 */
	async function handleAddComment() {
		if (!commentText.trim()) return;

		try {
			isSubmitting = true;
			boardStore.addComment(card.id as string, commentText.trim());
			commentText = '';
		} catch (error) {
			console.error('❌ Fehler beim Hinzufügen des Kommentars:', error);
		} finally {
			isSubmitting = false;
		}
	}

	/**
	 * 🔥 Retry publishing a failed comment
	 */
	async function handleRetryComment(commentId: string) {
		try {
			// Find the failed comment
			const comment = displayComments.find(c => c.id === commentId);
			if (!comment) return;
			
			// Delete the failed comment first, then re-add it (this will trigger publish)
			boardStore.deleteComment(String(cardId), commentId);
			boardStore.addComment(String(cardId), comment.text);
			
			console.log('✅ Comment retry initiated');
		} catch (error) {
			console.error('❌ Comment retry failed:', error);
		}
	}

	/**
	 * Handles comment deletion
	 */
	function handleDeleteComment(commentId: string) {
		try {
			boardStore.deleteComment(card.id as string, commentId);
		} catch (error) {
			console.error('❌ Fehler beim Löschen des Kommentars:', error);
		}
	}

	/**
	 * Generate consistent color for avatar (based on pubkey hash)
	 */
	function getAvatarColor(pubkey: string): string {
		const colors = [
			'#3b82f6',
			'#10b981',
			'#ef4444',
			'#eab308',
			'#a855f7',
			'#ec4899',
			'#6366f1',
			'#06b6d4'
		];
		const hash = pubkey.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
		return colors[hash % colors.length];
	}

	/**
	 * Get initials from pubkey (first 2 chars)
	 */
	function getInitials(pubkey: string): string {
		return pubkey.slice(0, 2).toUpperCase();
	}

	/**
	 * ✅ OPTIMIZED (Phase 1): Dual-Field Author Attribution
	 * - Priority 1: Use authorName (stored display name, fastest - NO Nostr lookup!)
	 * - Priority 2: Use authStore.getDisplayNameForPubkey() (async fetch from Nostr)
	 * - Short name (< 20 chars): Display full (e.g. "Alice", "Bob")
	 * - Long pubkey: Fetch from Nostr or truncate to first 8 + last 4 chars
	 * - Caches profiles for performance
	 * 
	 * @param author - Pubkey (hex) or name string
	 * @param authorName - Optional display name (from Comment.authorName field)
	 * @returns Readable display name
	 */
	function formatAuthorName(author: string, authorName?: string): string {
		if (!author) return 'Anonym';
		
		// ⚡ NEW (Phase 1): Prefer stored authorName (no lookup needed!)
		if (authorName) {
			return authorName;
		}
		
		// Short name (< 20 chars) → display full (likely already a name)
		if (author.length < 20) {
			return author;
		}
		
		// Long pubkey → fetch from authStore (with cache + async fetch)
		return authStore.getDisplayNameForPubkey(author);
	}

	/**
	 * Handle card rename
	 */
	function handleRenameChange() {
		if (editName.trim() && editName !== card.name) {
			boardStore.updateCard(card.id as string, { heading: editName });
		}
	}

	/**
	 * Handle color change
	 */
	function handleColorChange(colorValue: string) {
		boardStore.updateCard(card.id as string, { color: colorValue });
	}
	
	// ============================================================================
	// 🆕 INLINE-EDITING FUNKTIONEN
	// ============================================================================
	
	/**
	 * Beschreibung speichern
	 */
	function handleSaveDescription() {
		if (editDescription !== card.description) {
			boardStore.updateCard(card.id as string, { content: editDescription });
		}
		isEditingDescription = false;
	}
	
	/**
	 * Label hinzufügen
	 */
	function handleAddLabel() {
		const trimmedLabel = newLabelInput.trim();
		if (trimmedLabel && !editLabels.includes(trimmedLabel)) {
			const updatedLabels = [...editLabels, trimmedLabel];
			editLabels = updatedLabels;
			boardStore.updateCard(card.id as string, { labels: updatedLabels });
			newLabelInput = '';
		}
	}
	
	/**
	 * Label entfernen
	 */
	function handleRemoveLabel(labelToRemove: string) {
		const updatedLabels = editLabels.filter(label => label !== labelToRemove);
		editLabels = updatedLabels;
		boardStore.updateCard(card.id as string, { labels: updatedLabels });
	}
	
	/**
	 * Label Keyboard handler
	 */
	function handleLabelKeyDown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			handleAddLabel();
		}
	}
	
	/**
	 * Link hinzufügen
	 */
	function handleAddLink() {
		if (!newLinkUrl.trim() || !newLinkTitle.trim()) return;
		
		const newLink = {
			id: crypto.randomUUID(),
			url: newLinkUrl.trim(),
			title: newLinkTitle.trim()
		};
		
		const currentLinks = card.links || [];
		const updatedLinks = [...currentLinks, newLink];
		boardStore.updateCard(card.id as string, { links: updatedLinks });
		
		newLinkUrl = '';
		newLinkTitle = '';
		isAddingLink = false;
	}
	
	/**
	 * Link entfernen (per Index)
	 */
	function handleRemoveLink(index: number) {
		const currentLinks = card.links || [];
		const updatedLinks = currentLinks.filter((_, i) => i !== index);
		boardStore.updateCard(card.id as string, { links: updatedLinks });
	}
	
	/**
	 * Link bearbeiten starten
	 */
	function handleStartEditLink(index: number) {
		const currentLinks = card.links || [];
		const link = currentLinks[index];
		if (link) {
			editingLinkIndex = index;
			editLinkUrl = link.url;
			editLinkTitle = link.title;
		}
	}
	
	/**
	 * Link bearbeiten abbrechen
	 */
	function handleCancelEditLink() {
		editingLinkIndex = null;
		editLinkUrl = '';
		editLinkTitle = '';
	}
	
	/**
	 * Link bearbeiten speichern
	 */
	function handleSaveEditLink() {
		if (editingLinkIndex === null || !editLinkUrl.trim() || !editLinkTitle.trim()) return;
		
		const currentLinks = card.links || [];
		const updatedLinks = [...currentLinks];
		updatedLinks[editingLinkIndex] = {
			id: updatedLinks[editingLinkIndex].id,
			url: editLinkUrl.trim(),
			title: editLinkTitle.trim()
		};
		
		boardStore.updateCard(card.id as string, { links: updatedLinks });
		
		editingLinkIndex = null;
		editLinkUrl = '';
		editLinkTitle = '';
	}

	function getCardColor(colorName: string | undefined): string {
		return colorName ? `var(--color-${colorName})` : 'var(--muted)';
	}
</script>

{#snippet roleLine(role: Role, label: string, action: string, Icon: typeof UserCheckIcon, current: string[], canEdit: boolean)}
	<div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
		<Icon class="h-4 w-4" />
		<span>{label}</span>
		{#each current as pk (pk)}
			<span class="flex items-center gap-1">
				<UserAvatar pubkey={pk} class="h-5 w-5" />
				{formatAuthorName(pk)}
			</span>
		{:else}
			<span>niemand</span>
		{/each}
		{#if canEdit}
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button {...props} variant="ghost" size="sm" class="h-7 px-2" disabled={assigning}>
							{#if assigning}<LoaderIcon class="mr-2 h-4 w-4 animate-spin" />{:else}<PencilIcon class="mr-2 h-4 w-4" />{/if}
							{action}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="start" class="w-64">
					<div class="space-y-1" role="group" aria-label={action}>
						{#each roleCandidates(current) as pk (pk)}
							<div class="flex items-center gap-2 text-sm">
								<Checkbox
									id={`${role}-${pk}`}
									checked={current.includes(pk)}
									disabled={assigning}
									onCheckedChange={(v) => toggleRole(role, current, pk, v === true)}
								/>
								<UserAvatar pubkey={pk} class="h-5 w-5" />
								<Label for={`${role}-${pk}`} class="font-normal truncate">{formatAuthorName(pk)}</Label>
							</div>
						{/each}
					</div>
				</Popover.Content>
			</Popover.Root>
		{/if}
	</div>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content 
		class="w-full max-w-3xl sm:max-w-3xl max-h-[90vh] flex flex-col overflow-hidden p-0"
		showCloseButton={false}
		style="border-bottom: 5px solid {getCardColor(selectedColor)};"
	>
		<!-- Header: 2 Zeilen Layout -->
		<div class="px-6 py-4 border-b bg-background space-y-3">
			<!-- Zeile 1: Heading (links) | Delete + Close Button (rechts) -->
			<div class="flex items-center justify-between gap-4">
					<!-- Author Avatar  {@const} müssen innerhalb von {#if} stehen -->
				{#if true}
					<!-- a tracker card shows the issue opener, not who placed it -->
					{@const authorName = card.tracked?.author ? formatAuthorName(card.tracked.author) : card.authorName || 'Nostr Nutzer:in'}
					{@const authorPubkey = card.tracked?.author || card.author}
					<Avatar.Root class="h-8 w-8 flex-shrink-0">
						{#if authorPubkey && authStore.getPictureForPubkey(authorPubkey)}
							<Avatar.Image src={authStore.getPictureForPubkey(authorPubkey)} alt={authorName} class="object-cover" />
						{/if}
						<Avatar.Fallback class="{Avatar.getAvatarColor(authorPubkey)} text-white text-xs font-semibold">
							{Avatar.getInitials(authorName)}
						</Avatar.Fallback>
					</Avatar.Root>
				{/if}
				<input
					type="text"
					bind:value={editName}
					bind:this={titleInput}
					onblur={textLocked ? undefined : handleRenameChange}
					onkeydown={textLocked ? undefined : (e) => e.key === 'Enter' && handleRenameChange()}
					disabled={textLocked}
					class="text-xl font-semibold bg-transparent border-none outline-none flex-1 min-w-0 focus:ring-2 focus:ring-primary/20 rounded px-1 -ml-1 {textLocked ? '' : 'hover:bg-muted/50'} transition-colors {textLocked ? 'cursor-default' : ''}"
					placeholder="Kartentitel eingeben..."
				/>
				<div class="flex items-center gap-1 flex-shrink-0">
					{#if !readOnly}
					{#if settingsStore.aiEnabled}
					<!-- AI-Kontext Button (besonders nützlich für Mobile) -->
					<Button 
						variant="ghost" 
						size="sm"
						onclick={handleAddToAIContext}
						class="h-8 w-8 p-0 text-muted-foreground hover:text-primary hover:bg-primary/10"
						aria-label="Zum AI-Kontext hinzufügen"
						title="Zum AI-Kontext hinzufügen"
					>
						<BrainIcon class="h-4 w-4" />
					</Button>
					{/if}
					{#if !card.tracked}
					<Button 
						variant="ghost" 
						size="sm"
						onclick={() => {
							const newCardId = boardStore.duplicateCard(String(card.id));
							if (newCardId) {
								open = false;
								// Optional: Open the duplicated card
								// setTimeout(() => {
								// 	window.location.href = `/cardsboard?card=${newCardId}`;
								// }, 100);
							}
						}}
						class="h-8 w-8 p-0 text-muted-foreground hover:text-primary hover:bg-primary/10"
						aria-label="Karte duplizieren"
						title="Karte duplizieren"
					>
						<SquarePlusIcon class="h-4 w-4" />
					</Button>
					{/if}
					<Button 
						variant="ghost" 
						size="sm"
						onclick={() => {
							if (confirm('Möchtest du diese Karte wirklich löschen?')) {
								boardStore.deleteCard(String(card.id));
								open = false;
							}
						}}
						class="h-8 w-8 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
						aria-label="Karte löschen"
					>
						<TrashIcon class="h-4 w-4" />
					</Button>
					{/if}
					<Button 
						variant="ghost" 
						size="sm"
						onclick={() => open = false}
						class="h-8 w-8 p-0"
						aria-label="Dialog schließen"
					>
						<XIcon class="h-4 w-4" />
					</Button>
				</div>
			</div>

			{#if card.tracked}
				<div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
					<span>
						{card.tracked.repoName ?? ''}
						{#if card.tracked.author}
							· eröffnet von {formatAuthorName(card.tracked.author)}
						{/if}
					</span>
					{#if trackedUrl}
						<Button variant="secondary" size="sm" href={trackedUrl} target="_blank" rel="noopener noreferrer">
							<ExternalLinkIcon class="mr-2 h-4 w-4" />
							{card.tracked.kind === ISSUE ? 'Issue' : 'PR'} öffnen
						</Button>
					{/if}
				</div>
				{#if assignees.length || canAssign}
					{@render roleLine('assignee', 'Zugewiesen:', 'Zuweisen', UserCheckIcon, assignees, canAssign)}
				{/if}
				{#if isPr && (reviewers.length || canReview)}
					{@render roleLine('reviewer', 'Review:', 'Reviewer wählen', EyeIcon, reviewers, canReview)}
				{/if}
				{#if card.tracked.links?.length}
					<div class="flex flex-wrap items-start gap-2 text-xs text-muted-foreground">
						{#if card.tracked.kind === ISSUE}<GitPullRequestIcon class="h-4 w-4" />{:else}<CircleDotIcon class="h-4 w-4" />{/if}
						<span>{card.tracked.kind === ISSUE ? 'Entwicklung:' : 'Schließt:'}</span>
						<ul class="flex flex-col gap-1 min-w-0">
							{#each card.tracked.links as pr (pr.id)}
								{@const url = card.tracked.repo ? issueUrl({ id: pr.id, repo: card.tracked.repo, kind: pr.kind, pubkey: pr.pubkey }) : ''}
								<li class="flex items-center gap-1.5 min-w-0">
									<GitStatusIcon status={pr.status} kind={pr.kind} class="h-4 w-4" />
									{#if url}
										<a href={url} target="_blank" rel="noopener noreferrer" class="truncate text-foreground hover:underline">{pr.subject}</a>
									{:else}
										<span class="truncate text-foreground">{pr.subject}</span>
									{/if}
									<span>· {statusLabel(pr.status, pr.kind)}</span>
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			{/if}

			<!-- Zeile 2: Labels (links) | ColorPicker (rechts) -->
			<div class="flex items-center justify-between gap-4">
				<!-- Labels -->
				<div class="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
					{#each editLabels as label}
						<Badge 
							variant="secondary" 
							class="text-xs px-2 py-1 bg-blue-100 text-blue-900 dark:bg-blue-900 dark:text-blue-100 flex items-center gap-1 group"
						>
							{label}
							{#if !textLocked}
							<button
								onclick={() => handleRemoveLabel(label)}
								class="opacity-0 group-hover:opacity-100 hover:bg-blue-200 dark:hover:bg-blue-800 rounded-full p-0.5 transition-opacity"
								aria-label="Label entfernen"
							>
								<XIcon class="h-3 w-3" />
							</button>
							{/if}
						</Badge>
					{/each}
					
					<!-- Inline Add Label (hidden in readOnly mode) -->
					{#if !textLocked}
					<div class="flex items-center gap-1">
						<Input 
							bind:value={newLabelInput} 
							placeholder="+ Label"
							onkeydown={handleLabelKeyDown}
							class="h-6 w-20 text-xs px-2 border-dashed focus:w-32 transition-all"
						/>
						{#if newLabelInput.trim()}
							<Button 
								variant="ghost" 
								size="sm"
								onclick={handleAddLabel}
								class="h-6 w-6 p-0"
							>
								<PlusIcon class="h-3 w-3" />
							</Button>
						{/if}
					</div>
					{/if}
				</div>

				<!-- Color Selector (hidden in readOnly mode) -->
				{#if !readOnly}
				<div class="flex items-center gap-3 flex-shrink-0">
					<ColorSelector 
						selectedColor={selectedColor} 
						onColorChange={(colorValue) => {
							selectedColor = colorValue;
							handleColorChange(colorValue);
						}} 
						compact={true}
					/>
				</div>
				{/if}
			</div>
		</div>

		<!-- Main Content: Scrollable -->
		<div class="flex-1 px-6 py-4 space-y-4 overflow-y-auto">
			<!-- Image Display Section (only shows existing image, not for editing) -->
			{#if card.image && !isEditingImage}
			<div class="space-y-2">

					{#if isEditingImage && !readOnly}
						<!-- Edit Mode: URL oder OER -->
						<div class="space-y-3 p-3 border rounded-md bg-muted/30">
							<!-- Mode Toggle -->
							<div class="flex gap-1">
								<Button
									type="button"
									variant={imageMode === 'url' ? 'default' : 'outline'}
									size="sm"
									onclick={() => (imageMode = 'url')}
								>
									URL eingeben
								</Button>
								<Button
									type="button"
									variant={imageMode === 'oer' ? 'default' : 'outline'}
									size="sm"
									onclick={() => (imageMode = 'oer')}
								>
									OER suchen
								</Button>
							</div>

							{#if imageMode === 'url'}
								<!-- URL Input -->
								<div class="flex gap-2">
									<Input
										bind:value={editImageUrl}
										placeholder="https://example.com/image.jpg"
										class="flex-1"
									/>
								</div>
								
								<!-- URL Preview -->
								{#if editImageUrl && editImageUrl !== card.image}
									<div class="rounded-md overflow-hidden bg-muted border-2 border-blue-400">
										<img
											src={editImageUrl}
											alt="Vorschau"
											class="w-full h-auto max-h-48 object-contain"
											onerror={(e) => {
												(e.target as HTMLImageElement).style.display = 'none';
											}}
										/>
										<div class="text-xs text-muted-foreground p-1 text-center bg-blue-400/20">
											Vorschau - noch nicht gespeichert
										</div>
									</div>
								{/if}
							{:else}
								<!-- OER Picker -->
								<OerImagePicker
									onSelect={(url) => {
										editImageUrl = url;
										imageMode = 'url';
									}}
								/>
							{/if}

							<!-- Action Buttons -->
							<div class="flex justify-between items-center pt-2 border-t">
								<div>
									{#if card.image}
										<Button
											variant="ghost"
											size="sm"
											onclick={() => {
												boardStore.editCard(String(card.id), { image: '' });
												isEditingImage = false;
											}}
											class="text-destructive hover:text-destructive"
										>
											<TrashIcon class="h-3 w-3 mr-1" />
											Bild entfernen
										</Button>
									{/if}
								</div>
								<div class="flex gap-2">
									<Button
										variant="ghost"
										size="sm"
										onclick={() => {
											isEditingImage = false;
											editImageUrl = '';
										}}
									>
										Abbrechen
									</Button>
									<Button
										size="sm"
										onclick={() => {
											if (editImageUrl !== card.image) {
												boardStore.editCard(String(card.id), { image: editImageUrl });
											}
											isEditingImage = false;
										}}
										disabled={!editImageUrl && !card.image}
									>
										<CheckIcon class="h-3 w-3 mr-1" />
										Speichern
									</Button>
								</div>
							</div>
						</div>
					{/if}

					{#if card.image && !isEditingImage}
						<!-- Display Mode: Bild anzeigen mit Hover-Edit -->
						<div class="relative group">
							<button
								type="button"
								class="rounded-md overflow-hidden bg-muted border cursor-pointer hover:opacity-90 transition-opacity w-full block p-0"
								onclick={() => isImageModalOpen = true}
								title="Klicken zum Vergrößern"
							>
								<img
									src={card.image}
									alt="Kartenbild"
									class="w-full h-auto object-contain max-h-[200px]"
									onerror={(e) => {
										(e.target as HTMLImageElement).style.display = 'none';
									}}
								/>
							</button>
							<!-- Edit-Button Overlay (hidden in readOnly mode) -->
							{#if !readOnly}
							<Button
								variant="secondary"
								size="sm"
								onclick={() => {
									isEditingImage = true;
									editImageUrl = card.image || '';
									imageMode = 'url';
									// Scroll to action bar after a short delay to ensure DOM is updated
									setTimeout(() => {
										actionBarRef?.scrollIntoView({ behavior: 'smooth', block: 'center' });
									}, 100);
								}}
								class="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity h-7 px-2 text-xs"
							>
								<PencilIcon class="h-3 w-3 mr-1" />
								Ändern
							</Button>
							{/if}
						</div>
					{/if}
				</div>
			{/if}

			<!-- Description Section -->
			<div class="space-y-2">
				<div class="flex items-center justify-between">
					<h3 class="text-sm font-semibold text-muted-foreground">Beschreibung</h3>
					{#if !textLocked && !isEditingDescription}
						<Button
							variant="secondary"
							size="sm"
							onclick={() => isEditingDescription = true}
							class="h-6 px-2 text-xs"
						>
							<PencilIcon class="h-3 w-3 mr-1" />
							Bearbeiten
						</Button>
					{/if}
				</div>
				
				{#if isEditingDescription && !textLocked}
					<!-- Edit Mode: MarkdownEditor with toolbar -->
					<div 
						class="border rounded-md overflow-hidden"
						in:fade={{ duration: 200, delay: 50 }}
						out:fade={{ duration: 150 }}
					>
						<MarkdownEditor
							value={editDescription}
							onchange={(content) => {
								editDescription = content;
							}}
							placeholder="Beschreibung eingeben..."
							disabled={false}
						/>
					</div>
					<!-- Save/Cancel Buttons -->
					<div class="flex justify-end gap-2 pt-2">
						<Button
							variant="outline"
							size="sm"
							onclick={() => {
								editDescription = card.description || '';
								isEditingDescription = false;
							}}
						>
							Abbrechen
						</Button>
						<Button variant="default"
							size="sm"
							onclick={handleSaveDescription}
						>
							<CheckIcon class="h-3 w-3 mr-1" />
							Speichern
						</Button>
					</div>
				{:else}
					<!-- View Mode: Clean MarkdownRenderer -->
					{#if card.description}
						<div 
							class="min-h-[4rem] p-3 bg-muted/50 rounded-md text-sm border {textLocked ? '' : 'cursor-pointer hover:bg-muted transition-colors'}"
							in:fade={{ duration: 200, delay: 50 }}
							out:fade={{ duration: 150 }}
							onclick={() => !textLocked && (isEditingDescription = true)}
							role={textLocked ? undefined : 'button'}
							onkeydown={(e) => !textLocked && e.key === 'Enter' && (isEditingDescription = true)}
						>
							{#each descriptionParts as part, i}
								<MarkdownRenderer content={part} />
								{#if i < descriptionParts.length - 1}
									<!-- Teaser-Trennlinie zwischen den Teilen -->
									<hr class="my-4 border-t-2 border-dashed border-muted-foreground/30" />
								{/if}
							{/each}
						</div>
					{:else}
						<div 
							class="p-3 min-h-[100px] bg-muted/30 rounded-md text-sm border border-dashed text-muted-foreground text-center {textLocked ? '' : ' cursor-pointer hover:bg-muted/80 transition-colors'}"
							in:fade={{ duration: 200, delay: 50 }}
							out:fade={{ duration: 150 }}
							onclick={() => !textLocked && (isEditingDescription = true)}
							role={textLocked ? undefined : 'button'}
							onkeydown={(e) => !textLocked && e.key === 'Enter' && (isEditingDescription = true)}
						>
							{textLocked ? 'Keine Beschreibung vorhanden' : 'Klicken um Beschreibung hinzuzufügen...'}
						</div>
					{/if}
				{/if}
			</div>

			<!-- 🆕 Centered Action Bar (Icons with hover text) - Mutually Exclusive -->
			{#if !readOnly}
			<div bind:this={actionBarRef} class="flex justify-center gap-3 py-2">
				<Button
					variant={isEditingImage ? 'default' : 'secondary'}
					size="sm"
					onclick={() => {
						isEditingImage = !isEditingImage;
						if (isEditingImage) {
							isAddingLink = false;
							editImageUrl = card.image || '';
							imageMode = 'url';
						} else {
							editImageUrl = '';
						}
					}}
					class="group h-9 transition-all {isEditingImage ? 'px-4' : 'px-3'}"
				>
					<ImageIcon class="h-4 w-4" />
					<span class="{isEditingImage ? 'ml-2' : 'max-w-0 overflow-hidden group-hover:max-w-xs group-hover:ml-2'} transition-all duration-200">
						Bild {isEditingImage ? 'schließen' : 'hinzufügen'}
					</span>
				</Button>
				<Button
					variant={isAddingLink ? 'default' : 'secondary'}
					size="sm"
					onclick={() => {
						isAddingLink = !isAddingLink;
						if (isAddingLink) {
							isEditingImage = false;
						} else {
							newLinkUrl = '';
							newLinkTitle = '';
						}
					}}
					class="group h-9 transition-all {isAddingLink ? 'px-4' : 'px-3'}"
				>
					<LinkIcon class="h-4 w-4" />
					<span class="{isAddingLink ? 'ml-2' : 'max-w-0 overflow-hidden group-hover:max-w-xs group-hover:ml-2'} transition-all duration-200">
						Link {isAddingLink ? 'schließen' : 'hinzufügen'}
					</span>
				</Button>
			</div>
			{/if}

			<!-- Image Editing Form (appears below action bar) -->
			{#if isEditingImage && !readOnly}
			<div 
				class="space-y-3 p-3 border rounded-md bg-muted/30"
				in:slide={{ duration: 250, axis: 'y' }}
				out:slide={{ duration: 200, axis: 'y' }}
			>
				<!-- Mode Toggle -->
				<div class="flex gap-1">
					<Button
						variant={imageMode === 'url' ? 'default' : 'outline'}
						size="sm"
						onclick={() => (imageMode = 'url')}
					>
						URL eingeben
					</Button>
					<Button
						variant={imageMode === 'oer' ? 'default' : 'outline'}
						size="sm"
						onclick={() => (imageMode = 'oer')}
					>
						OER suchen
					</Button>
				</div>

				{#if imageMode === 'url'}
					<!-- URL Input -->
					<div class="flex gap-2">
						<Input
							bind:value={editImageUrl}
							placeholder="https://example.com/image.jpg"
							class="flex-1"
						/>
					</div>
					
					<!-- URL Preview -->
					{#if editImageUrl && editImageUrl !== card.image}
						<div class="rounded-md overflow-hidden bg-muted border-2 border-blue-400">
							<img
								src={editImageUrl}
								alt="Vorschau"
								class="w-full h-auto max-h-48 object-contain"
								onerror={(e) => {
									(e.target as HTMLImageElement).style.display = 'none';
								}}
							/>
							<div class="text-xs text-muted-foreground p-1 text-center bg-blue-400/20">
								Vorschau - noch nicht gespeichert
							</div>
						</div>
					{/if}
				{:else}
					<!-- OER Picker -->
					<OerImagePicker
						onSelect={(url) => {
							editImageUrl = url;
							imageMode = 'url';
						}}
					/>
				{/if}

				<!-- Action Buttons -->
				<div class="flex justify-between items-center pt-2 border-t">
					<div>
						{#if card.image}
							<Button
								variant="ghost"
								size="sm"
								onclick={() => {
									boardStore.editCard(String(card.id), { image: '' });
									isEditingImage = false;
								}}
								class="text-destructive hover:text-destructive"
							>
								<TrashIcon class="h-3 w-3 mr-1" />
								Bild entfernen
							</Button>
						{/if}
					</div>
					<div class="flex gap-2">
						<Button
							variant="ghost"
							size="sm"
							onclick={() => {
								isEditingImage = false;
								editImageUrl = '';
							}}
						>
							Abbrechen
						</Button>
						<Button
							size="sm"
							onclick={() => {
								if (editImageUrl !== card.image) {
									boardStore.editCard(String(card.id), { image: editImageUrl });
								}
								isEditingImage = false;
							}}
							disabled={!editImageUrl && !card.image}
						>
							<CheckIcon class="h-3 w-3 mr-1" />
							Speichern
						</Button>
					</div>
				</div>
			</div>
			{/if}

			<!-- Link Add Form (appears below action bar) -->
			{#if isAddingLink && !readOnly}
					<div 
						class="flex flex-col gap-2 p-3 bg-muted/30 rounded-md border border-dashed"
						in:slide={{ duration: 250, axis: 'y' }}
						out:slide={{ duration: 200, axis: 'y' }}
					>
						<Input 
							bind:value={newLinkTitle} 
							placeholder="Titel"
							class="text-sm"
						/>
						<Input 
							bind:value={newLinkUrl} 
							placeholder="https://..."
							class="text-sm"
						/>
						<div class="flex justify-end gap-2">
							<Button variant="outline" size="sm" onclick={() => { isAddingLink = false; newLinkUrl = ''; newLinkTitle = ''; }}>
								Abbrechen
							</Button>
							<Button size="sm" onclick={handleAddLink} disabled={!newLinkUrl.trim() || !newLinkTitle.trim()}>
								<PlusIcon class="h-4 w-4 mr-1" />
								Hinzufügen
							</Button>
						</div>
					</div>
				{/if}
				
				{#if card.links && card.links.length > 0}
				<div class="space-y-2">
						{#each card.links as link, index (link.id || `link-${index}`)}
							{#if editingLinkIndex === index}
								<!-- Edit Mode -->
								<div 
									class="flex flex-col gap-2 p-3 bg-muted/30 rounded-md border"
									in:slide={{ duration: 250, axis: 'y' }}
									out:slide={{ duration: 200, axis: 'y' }}
								>
									<Input 
										bind:value={editLinkTitle} 
										placeholder="Titel"
										class="text-sm"
									/>
									<Input 
										bind:value={editLinkUrl} 
										placeholder="https://..."
										class="text-sm"
									/>
									<div class="flex justify-end gap-2">
										<Button variant="outline" size="sm" onclick={handleCancelEditLink}>
											Abbrechen
										</Button>
										<Button size="sm" onclick={handleSaveEditLink} disabled={!editLinkUrl.trim() || !editLinkTitle.trim()}>
											<CheckIcon class="h-4 w-4 mr-1" />
											Speichern
										</Button>
									</div>
								</div>
							{:else}
								<!-- Display Mode -->
								<div class="group flex items-center gap-2 p-2 bg-muted/50 rounded-md hover:bg-muted transition-colors border text-sm">
									<a
										href={link.url}
										target="_blank"
										rel="noopener noreferrer"
										class="flex items-center gap-2 flex-1 min-w-0"
										onclick={(e) => e.stopPropagation()}
									>
										<LinkIcon class="h-4 w-4 flex-shrink-0 text-muted-foreground" />
										<div class="flex-1 min-w-0">
											<div class="font-medium truncate">{link.title}</div>
											<div class="text-xs text-muted-foreground truncate">{link.url}</div>
										</div>
									</a>
									{#if !readOnly}
									<div class="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
										<button
											type="button"
											onclick={() => handleStartEditLink(index)}
											class="p-1 rounded hover:bg-primary/10 hover:text-primary transition-all"
											title="Link bearbeiten"
										>
											<PencilIcon class="h-3.5 w-3.5" />
										</button>
										<button
											type="button"
											onclick={() => handleRemoveLink(index)}
											class="p-1 rounded hover:bg-destructive/10 hover:text-destructive transition-all"
											title="Link entfernen"
										>
											<XIcon class="h-3.5 w-3.5" />
										</button>
									</div>
									{/if}
								</div>
							{/if}
						{/each}
					</div>
			{/if}

			<!-- Attendees / AvatarStack - mit Popover auf Avatar Click -->
			{#if attendees.length > 0}
				<div class="space-y-2">
					<h3 class="text-sm font-semibold text-muted-foreground">Teilnehmer</h3>
					<div class="flex items-center gap-3">
						<!-- Clickable Avatars mit Popover -->
						<div class="flex -space-x-3">
							{#each attendees.slice(0, 5) as author}
								<Popover.Root>
									<Popover.Trigger
										class="avatar w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold text-white border-2 border-background cursor-pointer hover:z-50 transition-transform hover:scale-110"
										style="background-color: {getAvatarColor(author)}"
										title={author}
										type="button"
									>
										{#if authStore.getPictureForPubkey(author)}
											<UserAvatar pubkey={author} class="h-full w-full border-0" />
										{:else}
											{getInitials(author)}
										{/if}
									</Popover.Trigger>
									<Popover.Content side="top" align="center" class="w-48">
										<div class="space-y-2">
											<div class="text-sm font-semibold px-2 py-1">
												{card.tracked ? formatAuthorName(author) : card.authorName || 'Teilnehmer'}
											</div>
											<div class="text-xs text-muted-foreground px-2 font-mono break-all">
												{author}
											</div>
										</div>
									</Popover.Content>
								</Popover.Root>
							{/each}
						</div>

						<span class="text-xs text-muted-foreground">
							{attendees.length} {attendees.length === 1 ? 'Person' : 'Personen'}
						</span>
					</div>
				</div>
			{/if}

			<!-- Divider -->
			<div class="my-2 border-t"></div>

			<!-- Comments Section Header with Load Button -->
			<div class="flex items-center justify-between">
				<h3 class="text-sm font-semibold text-muted-foreground">
					Kommentare ({displayComments.length})
				</h3>
				<!-- 🚀 Phase 4B: Load Comments button entfernt - Auto-Load aktiv -->
			</div>

			<!-- Existing Comments List -->
			{#if displayComments.length > 0}
				<div class="space-y-3">
					{#each displayComments as comment, index (comment.id || `comment-${index}`)}
						<div class="flex gap-3">
							<!-- Avatar Links - mit Popover -->
							<Popover.Root>
								<Popover.Trigger
									class="avatar w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold text-white border border-border flex-shrink-0 cursor-pointer hover:scale-110 transition-transform"
									style="background-color: {getAvatarColor(comment.author)}"
									title={comment.author}
									type="button"
								>
									{#if authStore.getPictureForPubkey(comment.author)}
										<UserAvatar pubkey={comment.author} class="h-full w-full border-0" />
									{:else}
										{getInitials(comment.author)}
									{/if}
								</Popover.Trigger>
								<Popover.Content side="top" align="start" class="w-48">
									<div class="space-y-2">
										<!-- 🚀 Show formatted name (truncated if pubkey) -->
										<div class="text-sm font-semibold px-2 py-1">
											{formatAuthorName(comment.author, comment.authorName)}
										</div>
										<!-- Full pubkey in small text (for copy-paste) -->
										<div class="text-xs text-muted-foreground px-2 font-mono break-all">
											{comment.author}
										</div>
									</div>
								</Popover.Content>
							</Popover.Root>

							<!-- Kommentar-Inhalt -->
							<div class="flex-1 min-w-0 space-y-2">
								<div class="flex justify-between items-start gap-2">
									<div class="flex-1 min-w-0">
										<div class="flex items-center gap-2">
											<!-- 🚀 Show formatted name instead of raw pubkey -->
											<span class="font-medium text-sm">{formatAuthorName(comment.author, comment.authorName)}</span>
											
											<!-- 🔥 Sync Status Icon -->
											{#if comment.syncStatus === 'syncing'}
												<span title="Wird synchronisiert...">
													<LoaderIcon class="h-3 w-3 animate-spin text-blue-500" />
												</span>
											{:else if comment.syncStatus === 'synced'}
												<span title="Synchronisiert">
													<CheckIcon class="h-3 w-3 text-green-500" />
												</span>
											{:else if comment.syncStatus === 'failed'}
												<span title="Synchronisation fehlgeschlagen">
													<CircleAlertIcon class="h-3 w-3 text-red-500" />
												</span>
											{:else if comment.syncStatus === 'local'}
												<span title="Nur lokal (Offline)">
													<WifiOffIcon class="h-3 w-3 text-amber-500" />
												</span>
											{/if}
										</div>
										<div class="text-xs text-muted-foreground">
											{new Date(comment.createdAt).toLocaleDateString('de-DE', {
												year: 'numeric',
												month: '2-digit',
												day: '2-digit',
												hour: '2-digit',
												minute: '2-digit'
											})}
										</div>
									</div>
									
									<!-- Action Buttons: Retry (if failed) + Delete (hidden in readOnly mode) -->
									{#if !readOnly}
									<div class="flex gap-1">
										{#if comment.syncStatus === 'failed'}
											<Button
												variant="ghost"
												size="sm"
												onclick={() => handleRetryComment(comment.id || `fallback-${index}`)}
												class="h-6 w-6 p-0 text-amber-600 hover:text-amber-700"
												title="Erneut versuchen"
											>
												<RefreshCwIcon class="size-3" />
											</Button>
										{/if}
										<Button
											variant="ghost"
											size="sm"
											onclick={() => handleDeleteComment(comment.id || `fallback-${index}`)}
											class="btn text-destructive bg-destructive h-6 w-6 p-0"
										>
											<TrashIcon class="size-3" />
										</Button>
									</div>
									{/if}
								</div>
								<MarkdownRenderer content={comment.text} class="text-sm text-foreground break-words" />
							</div>
						</div>
					{/each}
				</div>
			{:else}
				<p class="text-sm text-muted-foreground text-center py-4">Keine Kommentare vorhanden</p>
			{/if}

			<!-- Comment Input Form (hidden in readOnly mode) -->
			{#if !readOnly}
			<div class="space-y-3">
				<Textarea
					placeholder="Schreibe einen Kommentar..."
					bind:value={commentText}
					disabled={isSubmitting}
					class="min-h-20 resize-none"
				/>
				<div class="flex justify-end gap-2">
					<Button
						variant="outline"
						size="sm"
						class="gap-2 bg-secondary"
						onclick={() => (commentText = '')}
						disabled={isSubmitting || !commentText.trim()}
					>
						Abbrechen
					</Button>
					<Button
						size="sm"
						onclick={handleAddComment}
						disabled={isSubmitting || !commentText.trim()}
						class="gap-2"
						variant="secondary"
					>
						{#if isSubmitting}
							<LoaderIcon class="h-4 w-4 animate-spin" />
							<span>Wird gesendet...</span>
						{:else}
							<SendIcon class="h-4 w-4" />
							<span>Kommentar absenden</span>
						{/if}
					</Button>
				</div>
			</div>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Image Modal for full-size view -->
<Dialog.Root bind:open={isImageModalOpen}>
	<Dialog.Content class="max-w-[90vw] max-h-[90vh] p-0">
		<div class="relative w-full h-full flex items-center justify-center bg-black/90 rounded-lg overflow-hidden">
			<img
				src={card.image}
				alt="Kartenbild (vergrößert)"
				class="max-w-full max-h-[85vh] object-contain"
				onerror={(e) => {
					(e.target as HTMLImageElement).style.display = 'none';
				}}
			/>
			<Button
				variant="secondary"
				size="sm"
				onclick={() => isImageModalOpen = false}
				class="absolute top-4 right-4"
				title="Schließen"
			>
				✕
			</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>
