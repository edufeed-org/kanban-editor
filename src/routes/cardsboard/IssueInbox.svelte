<script lang="ts">
	import { dndzone } from 'svelte-dnd-action';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { buttonVariants } from '$lib/components/ui/button/index.js';
	import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
	import { activeRepoFilter, issueInbox, unplaced, type InboxTab } from '$lib/stores/issueInbox.svelte.js';
	import * as Tabs from '$lib/components/ui/tabs/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { issueUrl, statusLabel, ISSUE, type Issue, type Repo } from '$lib/nostr/gitIssues';
	import GitStatusIcon from './GitStatusIcon.svelte';
	import { trackerCardId } from '$lib/utils/nostrEvents.js';
	import { broadcastCardDragState } from '$lib/utils/cardDragState.js';
	import type { CardItem } from './types.js';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import ColumnsIcon from '@lucide/svelte/icons/columns-3';
	import IssuePreviewDialog from './IssuePreviewDialog.svelte';

	type InboxItem = CardItem & { issue: Issue; repo?: Repo };

	let repoFilter = $state('');
	let tab = $state<InboxTab>('issues');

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
		unplaced(issueInbox.issues, placedIds, tab).filter((i) => !filter || i.repo === filter)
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

	let preview = $state<InboxItem | null>(null);
	let previewOpen = $state(false);
	let lastDragEnd = 0;
	function openPreview(item: InboxItem, e: Event) {
		// the click that ends a drag, or one on the item's own buttons, does not open it
		if (Date.now() - lastDragEnd < 300 || (e.target as HTMLElement).closest('button, a')) return;
		preview = item;
		previewOpen = true;
	}

	function place(issue: Issue, columnId: string) {
		boardStore.placeIssue(issue, columnId, issueInbox.repos.find((r) => r.coord === issue.repo));
	}
</script>

<section
	class="flex h-full w-72 shrink-0 flex-col gap-2 border-r bg-muted/30 p-2"
	aria-label="Inbox"
>
	<h2 class="px-1 text-sm font-semibold">Inbox ({entries.length})</h2>
	<Tabs.Root bind:value={tab}>
		<Tabs.List class="w-full">
			<Tabs.Trigger value="issues">Issues</Tabs.Trigger>
			<Tabs.Trigger value="prs">PRs</Tabs.Trigger>
		</Tabs.List>
	</Tabs.Root>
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
		<p class="px-1 text-xs text-muted-foreground">Lade …</p>
	{/if}
	<ul
		class="flex min-h-10 flex-1 flex-col gap-2 overflow-y-auto"
		use:dndzone={{ items, flipDurationMs: 0, dropFromOthersDisabled: true, delayTouchStart: 300, centreDraggedOnCursor: true, autoAriaDisabled: true, zoneTabIndex: -1, zoneItemTabIndex: -1 }}
		onconsider={(e) => { dragging = true; clearTimeout(dragEndTimer); broadcastCardDragState(true, 'inbox'); items = e.detail.items as InboxItem[]; }}
		onfinalize={() => {
			dragging = false;
			lastDragEnd = Date.now();
			items = entries.map(toItem);
			// same delay as Column keeps the hint stable while finalize propagates
			dragEndTimer = setTimeout(() => broadcastCardDragState(false, 'inbox'), 120);
		}}
	>
		{#each items as item (item.id)}
			{@const url = issueUrl(item.issue)}
			<li class="flex cursor-grab items-start gap-1 rounded-md border bg-card p-2 text-sm shadow-sm">
				<div class="min-w-0 flex-1">
					<div
						role="button"
						tabindex="0"
						class="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						aria-label="Ansehen: {item.issue.subject}"
						onclick={(e) => openPreview(item, e)}
						onkeydown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); openPreview(item, e); } }}
					>
						<p class="break-words font-medium">
							{item.issue.subject}
							{#if item.issue.status === 'draft'}<Badge variant="outline" class="ml-1 px-1.5 py-0 text-xs">Entwurf</Badge>{/if}
						</p>
						<p class="truncate text-xs text-muted-foreground">{repoName(item.issue.repo)}</p>
						{#if item.issue.links?.length}
							<div class="mt-1 flex flex-wrap gap-1">
								{#each item.issue.links as pr (pr.id)}
									<Badge variant="outline" class="gap-1 px-1.5 py-0 text-xs max-w-full" title={pr.subject}>
										<GitStatusIcon status={pr.status} kind={pr.kind} />
										<span class="sr-only">{pr.kind === ISSUE ? 'Verknüpftes Issue:' : 'Verknüpfter PR:'}</span>
										<span class="truncate">{pr.subject}</span>
										<span class="sr-only">({statusLabel(pr.status, pr.kind)})</span>
									</Badge>
								{/each}
							</div>
						{/if}
					</div>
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
								aria-label="Auf gitworkshop öffnen"
								title="Auf gitworkshop öffnen"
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

<IssuePreviewDialog
	bind:open={previewOpen}
	issue={preview?.issue ?? null}
	repo={preview?.repo}
	onPlace={(columnId) => preview && place(preview.issue, columnId)}
/>
