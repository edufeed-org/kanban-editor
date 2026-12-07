<script lang="ts">
	import { safeColor } from '$lib/utils/nostrEvents.js';
	import { broadcastCardDragState as broadcastDragState } from '$lib/utils/cardDragState.js';
	import { flip } from 'svelte/animate';
	import { dragHandleZone, dragHandle } from 'svelte-dnd-action';
 	import Card from "./Card.svelte";
	import * as Popover from "$lib/components/ui/popover/index.js";
	import { Button } from "$lib/components/ui/button/index.js";
	import { Input } from "$lib/components/ui/input/index.js";
	import { Separator } from "$lib/components/ui/separator/index.js";
 	import type { CardItem, ColumnDropHandler } from "./types.js";
	import { boardStore } from "$lib/stores/kanbanStore.svelte.js";
	import { BoardRole } from "$lib/types/sharing";
	import { showEditorPermissionToast } from "$lib/utils/permissionToast";
	import EllipsisVerticalIcon from '@lucide/svelte/icons/ellipsis-vertical';
	import { toast } from "svelte-sonner";
	import LinkAddPopover from '$lib/components/LinkAddPopover.svelte';
	import TrashIcon from '@lucide/svelte/icons/trash';
	import SquarePlusIcon from '@lucide/svelte/icons/square-plus';
	import ArrowLeftRightIcon from '@lucide/svelte/icons/arrow-left-right';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import GripVerticalIcon from '@lucide/svelte/icons/grip-vertical';

 	const flipDurationMs = 150;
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

 	// Suppress passive event listener warnings for dnd-action
 	// This is a known issue with svelte-dnd-action library
 	if (typeof window !== 'undefined') {
 			// Override console.warn to suppress the specific passive listener warning
 			const originalWarn = console.warn;
 			console.warn = function(...args) {
 				const message = String(args[0] || '');
 				if (message.includes('non-passive event listener') ||
 					message.includes('Added non-passive event listener') ||
 					message.includes('scroll-blocking') ||
 					message.includes('touchstart') ||
 					message.includes('touchmove')) {
 					return; // Suppress these specific warnings
 				}
 				originalWarn.apply(console, args);
 			};
 		}

	let {
		name,
		items,
		color,
		columnId,
		onDrop,
		onCardAction,
		onSidebarAction,
		maxCardsBeforeScroll = 20,
		readOnly = false,
		columnsReadOnly = readOnly
 	}: {
		name: string;
		items: CardItem[];
		color?: string;
		columnId?: string;
		onDrop: ColumnDropHandler;
		onCardAction?: (cardId: string, action: string) => void;
		onSidebarAction?: (cardId: string, action: string) => void;
		maxCardsBeforeScroll?: number;
		readOnly?: boolean;
		/** column rename/color/move/delete (owner-only); card controls follow readOnly */
		columnsReadOnly?: boolean;
	} = $props();

	// Local state for column editing
	let editName = $state(name);
	let selectedColor = $state(color || 'slate');
	let popoverOpen = $state(false);
	let showMoveOptions = $state(false);
	
	// State für Inline-Editing des Column-Titels
	let isEditingTitle = $state(false);
	let titleInputRef: HTMLInputElement | null = $state(null);
	
	// Global popover state management - ensures only one popover is open at a time
	const popoverId = `column-popover-${columnId}`;

	// ============================================================================
	// COLUMN MOVEMENT: Reorder columns in the board
	// ============================================================================
	function addColumnBeside(offset: 0 | 1) {
		const order = boardStore.uiData.map((col) => col.id);
		const index = order.indexOf(columnId ?? "") + offset;
		// Column names must be unique: "Neue Spalte", "Neue Spalte 2", …
		const taken = new Set(boardStore.uiData.map((c) => c.name.trim().toLowerCase()));
		let name = 'Neue Spalte';
		for (let i = 2; taken.has(name.toLowerCase()); i++) name = `Neue Spalte ${i}`;
		popoverOpen = false;
		// At the end the order does not change, so reorderColumns would skip the publish
		if (index === order.length) {
			boardStore.createColumn(name);
			return;
		}
		const newId = boardStore.createColumn(name, undefined, { publish: false });
		if (!newId) return;
		order.splice(index, 0, newId);
		boardStore.reorderColumns(order);
	}

	function moveColumnTo(targetIndex: number) {
		// Get current columns
		const currentColumns = boardStore.uiData;
		
		// Find current column's index
		const currentIndex = currentColumns.findIndex(col => col.id === columnId);
		if (currentIndex === -1) return;
		
		// Create new array with reordered columns
		const reorderedColumns = [...currentColumns];
		const [movedColumn] = reorderedColumns.splice(currentIndex, 1);
		reorderedColumns.splice(targetIndex, 0, movedColumn);
		
		// Sync to store
		boardStore.syncBoardState(reorderedColumns);
		
		// Close popover
		popoverOpen = false;
		
		// Show success feedback
		const targetPosition = targetIndex === 0 ? 'erste Position' : 
			targetIndex === currentColumns.length - 1 ? 'letzte Position' : 
			`Position ${targetIndex + 1}`;
		toast.success(`Spalte verschoben an ${targetPosition}`);
	}

	const colorOptions = [
		{ value: 'slate', label: 'Slate', cssVar: '--color-slate' },
		{ value: 'blue', label: 'Blau', cssVar: '--color-blue' },
		{ value: 'green', label: 'Grün', cssVar: '--color-green' },
		{ value: 'orange', label: 'Orange', cssVar: '--color-orange' },
		{ value: 'red', label: 'Rot', cssVar: '--color-red' },
		{ value: 'purple', label: 'Lila', cssVar: '--color-purple' }
	];

	// ============================================================================
	// POPOVER MANAGEMENT: Ensure only one popover is open at a time
	// ============================================================================
	function handlePopoverOpenChange(open: boolean) {
		if (open) {
			// Close any other open popover (columns and cards)
			const event = new CustomEvent('closeOtherPopovers', {
				detail: { popoverId },
				bubbles: true,
				composed: true
			});
			window.dispatchEvent(event);
			popoverOpen = true;
		} else {
			popoverOpen = false;
		}
	}
	
	// Listen for close events from other popovers
	$effect(() => {
		const handleClose = (event: Event) => {
			const customEvent = event as CustomEvent<{ popoverId: string }>;
			if (customEvent.detail.popoverId !== popoverId && popoverOpen) {
				popoverOpen = false;
			}
		};
		
		window.addEventListener('closeOtherPopovers', handleClose);
		
		return () => {
			window.removeEventListener('closeOtherPopovers', handleClose);
		};
	});

	// WICHTIG: Überwache DnD Status um $effect während Drag zu pausieren
	// Verhindert Race Conditions zwischen svelte-dnd-action und BoardStore Updates
	let isDraggingCards = $state(false);
	let isGlobalCardDragActive = $state(false);
	let isDropTargetHighlighted = $state(false);
	let dragStateResetTimer: number | null = $state(null);

	let showEmptyDropHint = $derived(
		items.length === 0 && (isGlobalCardDragActive || isDropTargetHighlighted)
	);

	const broadcastCardDragState = (isActive: boolean) => broadcastDragState(isActive, columnId);

	$effect(() => {
		const handleCardDragState = (event: Event) => {
			const customEvent = event as CustomEvent<{ isActive?: boolean }>;
			isGlobalCardDragActive = Boolean(customEvent.detail?.isActive);

			if (!isGlobalCardDragActive) {
				isDropTargetHighlighted = false;
			}
		};

		window.addEventListener('kanbanCardDragState', handleCardDragState);

		return () => {
			window.removeEventListener('kanbanCardDragState', handleCardDragState);
		};
	});

	$effect(() => {
		return () => {
			if (dragStateResetTimer !== null) {
				clearTimeout(dragStateResetTimer);
			}
		};
	});

	// WICHTIG: Konsolidierter Effect für ALLE BoardStore Updates (Name, Farbe, Items)
	// Synchronisiert automatisch wenn die Spalte im Store geändert wird
	// Pausiere während DnD um Race Conditions zu verhindern
	$effect(() => {
		// Wenn gerade Drag stattfindet, update NICHT
		if (isDraggingCards) {
			return;
		}
		
		// Zugriff auf boardStore.uiData triggert Reaktivität
		const uiColumns = boardStore.uiData;
		
		// Suche unsere Column in den neuen UI-Daten
		const updatedColumn = uiColumns.find(c => c.id === columnId);
		
		// ⚠️ CRITICAL: Wenn Column nicht gefunden → NICHTS tun!
		// Das verhindert, dass Items gelöscht werden bei Store-Updates
		if (!updatedColumn) {
			console.warn('⚠️ Column.svelte: Column not found in uiData', { columnId });
			return;
		}
		
		// 1. Aktualisiere Name wenn sich geändert hat
		if (updatedColumn.name !== name) {
			console.log('🔄 Column.svelte: Name vom BoardStore aktualisiert', {
				columnId,
				oldName: name,
				newName: updatedColumn.name
			});
			name = updatedColumn.name;
			editName = name; // Auch editName aktualisieren für Consistency
		}
		
		// 2. Aktualisiere Farbe wenn sich geändert hat
		if (updatedColumn.color !== color) {
			console.log('🔄 Column.svelte: Farbe vom BoardStore aktualisiert', {
				columnId,
				oldColor: color,
				newColor: updatedColumn.color
			});
			color = updatedColumn.color;
			selectedColor = color || 'slate'; // Auch selectedColor aktualisieren
		}
		
		// 3. Aktualisiere Items wenn sich geändert haben
		// ⚠️ CRITICAL: Nur wenn wirklich unterschiedlich (verhindert unnötige Re-Renders)
		const itemsChanged = updatedColumn.items.length !== items.length ||
			updatedColumn.items.some((newItem, idx) => {
				const oldItem = items[idx];
				return !oldItem || newItem.id !== oldItem.id || 
					newItem.name !== oldItem.name ||
					newItem.description !== oldItem.description;
			});
		
		if (itemsChanged) {
			console.log('🔄 Column.svelte: Items vom BoardStore aktualisiert', {
				columnId,
				oldCount: items.length,
				newCount: updatedColumn.items.length
			});
			items = updatedColumn.items;
		}
	});

 	function handleDndConsiderCards(e: any) {
 		const { items: newItems } = e.detail;
  	    // console.warn("got consider", name);
  	    isDraggingCards = true;
		isDropTargetHighlighted = true;

		if (dragStateResetTimer !== null) {
			clearTimeout(dragStateResetTimer);
			dragStateResetTimer = null;
		}

		broadcastCardDragState(true);
 		items = newItems;
   }
   
   function handleDndFinalizeCards(e: any) {
     const newItems = e.detail.items;
     // Setze isDraggingCards zurück NACH kurzer Verzögerung
     // um zu erlauben, dass die BoardStore Updates verarbeitet werden
     isDraggingCards = false;
	 isDropTargetHighlighted = false;

	 if (dragStateResetTimer !== null) {
	 	clearTimeout(dragStateResetTimer);
	 }

	 // Small delay keeps the hint stable while finalize propagates across columns.
	 dragStateResetTimer = window.setTimeout(() => {
	 	broadcastCardDragState(false);
	 	dragStateResetTimer = null;
	 }, 120);

     // Für jetzt: einfach an den Parent callback übergeben
     // Die Karten-Bewegung zwischen Spalten wird von Board.svelte gehandhabt
     onDrop(newItems);
   }

   function getCardColor(colorName: string | undefined): string {
   		return safeColor(colorName) ? `var(--color-${colorName})` : 'var(--muted)';
   }

	function handleRenameChange() {
		// 🎯 DIREKT SPEICHERN beim Input ändern (onchange/onblur)
		if (editName !== name && columnId) {
			console.log('📝 Column name changed:', { old: name, new: editName });
			try {
				boardStore.updateColumn(columnId, { name: editName });
			} catch (error) {
				console.error('❌ Fehler beim Umbenennen:', error);
				if (error instanceof Error && error.message === 'Column name already exists') {
					toast.error('Eine Spalte mit diesem Namen gibt es schon.');
				} else {
					showEditorPermissionToast(
						'Du brauchst Editorrechte, um Spalten umzubenennen.'
					);
				}
				// Setze den Namen zurück
				editName = name;
			}
		}
		isEditingTitle = false;
	}
	
	// Funktionen für Inline-Editing des Column-Titels
	function startEditingColumnTitle(e: MouseEvent) {
		if (columnsReadOnly) return;
		e.stopPropagation();
		editName = name;
		isEditingTitle = true;
		setTimeout(() => titleInputRef?.focus(), 10);
	}
	
	function handleColumnTitleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			handleRenameChange();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			editName = name;
			isEditingTitle = false;
		}
	}

	function handleDelete() {
		if (confirm(`Spalte "${name}" und alle ${items.length} Karten wirklich löschen?`)) {
			if (columnId) {
				console.log('🗑️ Deleting column:', { columnId, name, cardsCount: items.length });
				try {
					boardStore.deleteColumnWithCards(columnId);
				} catch (error) {
					console.error('❌ Fehler beim Löschen:', error);
					showEditorPermissionToast(
						'Du brauchst Editorrechte, um Spalten zu löschen.'
					);
				}
			}
		}
		popoverOpen = false;
	}

</script>

<style>
	.column-wrapper {
		height: 100%;
		width: 100%;
		display: flex;
		flex-direction: column;
		max-height: 100%;
		overflow: hidden;
		position: relative; /* Wichtig für position: absolute des fixed Buttons */
	}

	.column-header {
		display: flex;
		flex-direction: column;
		padding-bottom: 0.75rem;
		cursor: pointer;
		transition: opacity 0.2s ease;
		flex-shrink: 0;
	}

	.column-header:hover {
		opacity: 0.8;
	}

	.column-header:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
		border-radius: 4px;
	}

	.column-title {
		font-size: 1.1rem;
		font-weight: 600;
		color: var(--foreground);
		margin-bottom: 0.5rem;
	}

	.color-bar {
		height: 1px;
		width: 100%;
		border-radius: 2px;
	}

	.column-content {
		flex: 1 1 auto;
		overflow-y: auto;
		overflow-x: hidden;
		padding-top: 0.5rem;
		padding-left: 0.5rem;
		padding-right: 0.5rem;
		min-height: 50px;
		border-radius: var(--radius-md);
		padding-bottom: 10px;
		display: flex;
		flex-direction: column;
	}

	.cards-dnd-area {
		flex: 0 0 auto;
		border-radius: var(--radius-md);
		transition: background-color 0.15s ease, outline-color 0.15s ease;
	}

	.cards-dnd-area.drag-active-empty {
		min-height: 4.5rem;
		outline: 2px dashed var(--accent);
		outline-offset: -2px;
		background-color: color-mix(in srgb, var(--accent) 8%, transparent);
	}

	.empty-drop-placeholder {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 4.5rem;
		font-size: 0.8rem;
		font-weight: 500;
		color: transparent;
		border-radius: var(--radius-md);
		border: 1px dashed transparent;
		pointer-events: none;
		transition: color 0.15s ease, border-color 0.15s ease;
	}

	.cards-dnd-area.drag-active-empty .empty-drop-placeholder {
		color: var(--accent);
		border-color: color-mix(in srgb, var(--accent) 55%, transparent);
	}

    .card-wrapper {
		margin-bottom: 0.75rem;
	}

	.card-wrapper:last-child {
		margin-bottom: 0;
	}

	/* Scrollbar styling */
	.column-content::-webkit-scrollbar {
		width: 6px;
	}

	.column-content::-webkit-scrollbar-track {
		background: var(--muted);
		border-radius: 3px;
	}

	.column-content::-webkit-scrollbar-thumb {
		background: var(--muted-foreground);
		opacity: 0.3;
		border-radius: 3px;
	}

	.column-content::-webkit-scrollbar-thumb:hover {
		opacity: 0.5;
	}

	/* Color Circle Picker Styles */
	.color-circle {
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 50%;
		border: 2px solid transparent;
		cursor: pointer;
		transition: all 0.2s ease;
		display: flex;
		align-items: center;
		justify-content: center;
		position: relative;
		flex-shrink: 0;
	}

	.color-circle:hover {
		transform: scale(1.1);
		box-shadow: 0 0 12px rgba(0, 0, 0, 0.2);
	}

	.color-circle.selected {
		border-color: white;
		box-shadow: 0 0 0 3px var(--accent), 0 0 12px rgba(0, 0, 0, 0.3);
	}

	.color-circle .checkmark {
		width: 1.25rem;
		height: 1.25rem;
		filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.3));
	}
</style>

<div 
	class="column-wrapper" 
	data-testid="column"
>
	<div class="column-header">
		<div class="flex items-center justify-between w-full">
			<!-- Drag Handle + Title -->
			<div class="flex items-center gap-2 flex-1">
				{#if !columnsReadOnly}
				<button
					type="button"
					use:dragHandle
					data-dnd-handle
					class="card-drag-handle inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent/40 hover:text-foreground transition-colors flex-shrink-0"
					aria-label="Spalte verschieben"
					title="Spalte ziehen"
					tabindex={-1}
				>
					<GripVerticalIcon class="h-4 w-4" />
				</button>
				{/if}
				{#if isEditingTitle && !columnsReadOnly}
					<input
						bind:this={titleInputRef}
						bind:value={editName}
						onblur={handleRenameChange}
						onkeydown={handleColumnTitleKeydown}
						onpointerdown={(e) => e.stopPropagation()}
						class="column-title bg-transparent border-b-2 border-primary outline-none px-1 min-w-[80px]"
					/>
				{:else}
					<button
						onclick={startEditingColumnTitle}
						onpointerdown={(e) => e.stopPropagation()}
						class="column-title hover:bg-muted/50 px-1 rounded cursor-text transition-colors text-left"
						title={columnsReadOnly ? name : "Klicken zum Bearbeiten"}
						disabled={columnsReadOnly}
					>
						{name}
					</button>
				{/if}
			</div>
			
			<!-- Header Toolbar: Menu (click-only, no drag) -->
			<div 
				class="flex items-center gap-1" 
				role="toolbar" 
				aria-label="Spalten-Aktionen"
				tabindex="-1"
				onpointerdown={(e) => e.stopPropagation()} 
				onmousedown={(e) => e.stopPropagation()}
			>
				{#if !readOnly}
				<!-- Spalten-Aktionen Popover -->
				<Popover.Root bind:open={popoverOpen} onOpenChange={handlePopoverOpenChange}>
					<Popover.Trigger 
						title="Spalten-Optionen (Leertaste zum Öffnen)"
						class="popover-trigger-ignore inline-flex items-center justify-center h-8 w-8 btn transition-all"
						onclick={(e) => {
							console.log('🖱️ Popover trigger clicked');
							e.stopPropagation();
						}}
						onkeydown={(e) => {
							// Toggle popover with space key
							if (e.key === ' ' || e.key === 'Spacebar') {
								e.preventDefault();
								e.stopPropagation();
								popoverOpen = !popoverOpen;
								console.log('⌨️  Popover toggled with space key:', popoverOpen);
							}
						}}
					>
						<EllipsisVerticalIcon class="h-4 w-4 pointer-events-none bg-transparent" />
					</Popover.Trigger>
					<Popover.Content align="end" class="w-64">
						<div class="space-y-4">
							{#if !columnsReadOnly}
							<div class="space-y-2">
								<h4 class="font-medium text-sm">Spalte umbenennen</h4>
								<Input 
									bind:value={editName} 
									placeholder="Spaltenname"
									onchange={handleRenameChange}
									onblur={handleRenameChange}
								/>
							</div>
							
							<Separator />
							
							<div class="space-y-2">
								<h4 class="font-medium text-sm">Farbe wählen</h4>
								<div class="flex flex-wrap gap-3">
									{#each colorOptions as option}
										<button
											class="color-circle"
											class:selected={selectedColor === option.value}
											style="background-color: var({option.cssVar})"
											onclick={(e) => {
												e.preventDefault();
												e.stopPropagation();
												selectedColor = option.value;
												// 🎯 DIREKT SPEICHERN ohne auf Button zu warten!
												if (columnId) {
													boardStore.updateColumn(columnId, { color: option.value });
													popoverOpen = false;
												}
											}}
											title={option.label}
											aria-label={option.label}
										>
											{#if selectedColor === option.value}
												<svg class="checkmark" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3">
													<polyline points="20 6 9 17 4 12"></polyline>
												</svg>
											{/if}
										</button>
									{/each}
								</div>
							</div>
							
						<Separator />
							{/if}
						
						<!-- Link hinzufügen -->
							<LinkAddPopover columnId={columnId || ''} />
							
						{#if !columnsReadOnly}
						<Separator />
						
						<!-- Spalte daneben einfügen -->
						<div class="flex gap-1">
							<Button variant="ghost" size="sm" class="flex-1 justify-start" onclick={() => addColumnBeside(0)}>
								<SquarePlusIcon class="h-4 w-4" />
								Spalte links
							</Button>
							<Button variant="ghost" size="sm" class="flex-1 justify-start" onclick={() => addColumnBeside(1)}>
								<SquarePlusIcon class="h-4 w-4" />
								Spalte rechts
							</Button>
						</div>

						<!-- Spalte verschieben (Collapsible) -->
						<div class="space-y-2">
							<button
								type="button"
								class="flex w-full items-center justify-between py-2 hover:bg-accent hover:text-accent-foreground rounded-sm px-2 transition-colors"
								onclick={() => showMoveOptions = !showMoveOptions}
							>
								<div class="flex items-center gap-2 text-sm font-medium">
									<ArrowLeftRightIcon class="h-4 w-4" />
									Spalte verschieben
								</div>
							<ChevronDownIcon class="h-4 w-4 transition-transform duration-200 {showMoveOptions ? 'rotate-180' : ''}" />
						</button>
						
						{#if showMoveOptions}
							<div class="flex flex-col gap-1 pt-2">
								{#each boardStore.uiData as _, idx}
									{@const allColumns = boardStore.uiData}
									{@const currentIndex = allColumns.findIndex(col => col.id === columnId)}
									
									{#if idx === 0}
									<!-- Move to first position -->
									{#if currentIndex !== 0}
										<Button
											variant="ghost"
											size="sm"
											class="w-full justify-start text-xs"
											onclick={() => moveColumnTo(0)}
										>
											An erste Position (links von "{allColumns[0].name}")
										</Button>
									{/if}
								{/if}
										<!-- Move between columns -->
										{#if idx > 0 && idx <= allColumns.length - 1}
											{@const leftColumn = allColumns[idx - 1]}
											{@const rightColumn = allColumns[idx]}
											{@const isCurrentInBetween = currentIndex === idx - 1 || currentIndex === idx}
											
											{#if !isCurrentInBetween}
												{@const adjustedIdx = idx > currentIndex ? idx - 1 : idx}
												<Button
													variant="ghost"
													size="sm"
													class="w-full justify-start text-xs"
													onclick={() => moveColumnTo(adjustedIdx)}
												>
													Zwischen "{leftColumn.name}" und "{rightColumn.name}"
												</Button>
											{/if}
										{/if}
										
										{#if idx === allColumns.length - 1}
											<!-- Move to last position -->
											{#if currentIndex !== allColumns.length - 1}
												<Button
													variant="ghost"
													size="sm"
													class="w-full justify-start text-xs"
													onclick={() => moveColumnTo(allColumns.length - 1)}
												>
													An letzte Position (rechts von "{allColumns[allColumns.length - 1].name}")
												</Button>
											{/if}
										{/if}
									{/each}
								</div>
							{/if}
						</div>
						
						<Separator />
						
						<Button variant="destructive" size="sm" onclick={handleDelete} class="w-full">
								<TrashIcon class="h-4 w-4"  />
								Spalte löschen
							</Button>
						{/if}
						</div>
					</Popover.Content>
				</Popover.Root>
				{/if}
			</div>
		</div>
		<div class="color-bar" style="background-color: {getCardColor(color)}"></div>
	</div>

	<!-- Scrollable container for cards AND button -->
	<div class="column-content">
		<!-- Cards area with dndzone -->
		<div 
			class="cards-dnd-area"
			class:drag-active-empty={showEmptyDropHint}
			tabindex="-1"
			role="list"
			use:dragHandleZone={{items, flipDurationMs, dropTargetStyle: {outline: '1px solid var(--accent)', 'outline-offset': '-2px'}, dragDisabled: readOnly, delayTouchStart: 300, zoneTabIndex: -1, zoneItemTabIndex: -1, centreDraggedOnCursor: true, autoAriaDisabled: true}}
			onconsider={handleDndConsiderCards}
			onfinalize={handleDndFinalizeCards}
		>
			{#if showEmptyDropHint}
				<div class="empty-drop-placeholder" role="none">
					Karte hier ablegen
				</div>
			{/if}
			{#each items as item (item.id)}
				<div animate:safeFlip={{ duration: flipDurationMs }} class="card-wrapper" role="listitem" tabindex="-1">
					<Card
						card={item}
						{onCardAction}
						{onSidebarAction}
						{readOnly}
					/>
				</div>
			{/each}
		</div>
		
		<!-- Add Card Button: OUTSIDE dndzone, INSIDE scrollable container -->
		{#if !readOnly}
		<Button 
			class="flex items-center gap-2.5 px-4 py-5 rounded-md shadow-lg"
			data-testid="add-card-button"
			onclick={(e) => {
				e.stopPropagation();
				e.preventDefault();
				console.log('🖱️ Add card button clicked');
				if (columnId) {
					const newCardId = boardStore.createCard(columnId, 'Neue Karte', '');
					if (newCardId) {
						// ✨ Neue Karte: Dialog öffnen
						setTimeout(() => {
							const event = new CustomEvent('openCardDialog', {
								detail: { cardId: String(newCardId) },
								bubbles: true,
								composed: true
							});
							window.dispatchEvent(event);
							console.log('✨ Neue Karte erstellt und Dialog-Event gesendet:', newCardId);
						}, 150);
					}
				}
			}}
			onkeydown={(e) => {
				console.log('⌨️  Key pressed on add button:', e.key);
				// Create card with Enter or Space key
				if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
					e.preventDefault();
					e.stopPropagation();
					console.log('⌨️  Creating card via keyboard');
					if (columnId) {
						const newCardId = boardStore.createCard(columnId, 'Neue Karte', '');
						if (newCardId) {
							// ✨ Neue Karte: Dialog öffnen
							setTimeout(() => {
								const event = new CustomEvent('openCardDialog', {
									detail: { cardId: String(newCardId) },
									bubbles: true,
									composed: true
								});
								window.dispatchEvent(event);
								console.log('⌨️  Neue Karte per Tastatur erstellt:', newCardId);
							}, 150);
						}
					}
				}
			}}
		>
			<SquarePlusIcon class="h-4.5 w-4.5" />
			<span>Karte hinzufügen</span>
		</Button>
		{/if}
	</div>
</div>