<script lang="ts">
	import { dragHandleZone, dragHandle } from 'svelte-dnd-action';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { buttonVariants } from '$lib/components/ui/button/index.js';
	import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
	import { activeRepoFilter, issueInbox, unplaced } from '$lib/stores/issueInbox.svelte.js';
	import { issueUrl, type Issue, type Repo } from '$lib/nostr/gitIssues';
	import { trackerCardId } from '$lib/utils/nostrEvents.js';
	import { broadcastCardDragState } from '$lib/utils/cardDragState.js';
	import type { CardItem } from './types.js';
	import GripVerticalIcon from '@lucide/svelte/icons/grip-vertical';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import ColumnsIcon from '@lucide/svelte/icons/columns-3';

	type InboxItem = CardItem & { issue: Issue; repo?: Repo };

	let repoFilter = $state('');

	let placedIds = $derived(
		new Set(
			(boardStore.data?.columns ?? []).flatMap((c) =>
				c.cards.map((k) => k.tracked?.eventId).filter((id): id is string => !!id)
			)
		)
	);
	let filter = $derived(activeRepoFilter(repoFilter, issueInbox.repos));
	// reset a stale selection (board switch); guarded, so it writes only when the value changes
	$effect(() => {
		if (repoFilter !== filter) repoFilter = filter;
	});
	let entries = $derived(
		unplaced(issueInbox.issues, placedIds).filter((i) => !filter || i.repo === filter)
	);
	let repoName = (coord: string) =>
		issueInbox.repos.find((r) => r.coord === coord)?.name ?? coord.split(':').slice(2).join(':');
	let toItem = (issue: Issue): InboxItem => ({
		id: trackerCardId(boardStore.data?.id ?? '', issue.id),
		name: issue.subject,
		issue,
		repo: issueInbox.repos.find((r) => r.coord === issue.repo)
	});

	// svelte-dnd-action owns `items` while a drag runs; otherwise they follow the store
	let items = $state<InboxItem[]>([]);
	let dragging = false;
	let dragEndTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => () => {
		if (dragging || dragEndTimer) broadcastCardDragState(false, 'inbox'); // destroyed mid-drag: do not leave the drop hint on
		clearTimeout(dragEndTimer);
	});
	$effect(() => {
		const next = entries.map(toItem);
		if (!dragging) items = next;
	});

	function place(issue: Issue, columnId: string) {
		boardStore.placeIssue(issue, columnId, issueInbox.repos.find((r) => r.coord === issue.repo));
	}
</script>

<section
	class="flex h-full w-72 shrink-0 flex-col gap-2 border-r bg-muted/30 p-2"
	aria-label="Inbox"
>
	<h2 class="px-1 text-sm font-semibold">Inbox ({entries.length})</h2>
	{#if issueInbox.repos.length > 1}
		<select
			bind:value={repoFilter}
			aria-label="Repo filtern"
			class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
		>
			<option value="">Alle Repos</option>
			{#each issueInbox.repos as repo (repo.coord)}
				<option value={repo.coord}>{repo.name}</option>
			{/each}
		</select>
	{/if}
	{#if issueInbox.loading}
		<p class="px-1 text-xs text-muted-foreground">Lade Issues …</p>
	{/if}
	<ul
		class="flex min-h-10 flex-1 flex-col gap-2 overflow-y-auto"
		use:dragHandleZone={{ items, flipDurationMs: 0, dropFromOthersDisabled: true, delayTouchStart: 300, centreDraggedOnCursor: true, autoAriaDisabled: true, zoneTabIndex: -1, zoneItemTabIndex: -1 }}
		onconsider={(e) => { dragging = true; clearTimeout(dragEndTimer); broadcastCardDragState(true, 'inbox'); items = e.detail.items as InboxItem[]; }}
		onfinalize={() => {
			dragging = false;
			items = entries.map(toItem);
			// same delay as Column keeps the hint stable while finalize propagates
			dragEndTimer = setTimeout(() => broadcastCardDragState(false, 'inbox'), 120);
		}}
	>
		{#each items as item (item.id)}
			{@const url = issueUrl(item.issue)}
			<li class="flex items-start gap-1 rounded-md border bg-card p-2 text-sm shadow-sm">
				<div
					use:dragHandle
					class="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent/40"
					aria-label="Issue in eine Spalte ziehen"
					title="Issue in eine Spalte ziehen"
				>
					<GripVerticalIcon class="h-4 w-4" />
				</div>
				<div class="min-w-0 flex-1">
					<p class="break-words font-medium">{item.issue.subject}</p>
					<p class="truncate text-xs text-muted-foreground">{repoName(item.issue.repo)}</p>
					<div class="mt-1 flex items-center gap-1">
						<DropdownMenu.Root>
							<DropdownMenu.Trigger class={buttonVariants({ variant: 'outline', size: 'sm' }) + ' h-7 gap-1 px-2 text-xs'}>
								<ColumnsIcon class="h-3.5 w-3.5" />
								In Spalte legen
							</DropdownMenu.Trigger>
							<DropdownMenu.Content align="start">
								{#each boardStore.uiData as col (col.id)}
									<DropdownMenu.Item onclick={() => place(item.issue, col.id)}>{col.name}</DropdownMenu.Item>
								{/each}
							</DropdownMenu.Content>
						</DropdownMenu.Root>
						{#if url}
							<a
								href={url}
								target="_blank"
								rel="noopener noreferrer"
								class={buttonVariants({ variant: 'ghost', size: 'icon' }) + ' h-7 w-7'}
								aria-label="Issue öffnen"
								title="Issue öffnen"
							>
								<ExternalLinkIcon class="h-3.5 w-3.5" />
							</a>
						{/if}
					</div>
				</div>
			</li>
		{/each}
	</ul>
</section>
