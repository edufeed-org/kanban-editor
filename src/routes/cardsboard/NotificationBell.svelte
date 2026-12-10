<script lang="ts">
	import * as Popover from '$lib/components/ui/popover/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import BellIcon from '@lucide/svelte/icons/bell';
	import CheckCheckIcon from '@lucide/svelte/icons/check-check';
	import { notificationStore } from '$lib/stores/notificationStore.svelte';
	import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
	import { ISSUE, issueUrl } from '$lib/nostr/gitIssues';
	import type { Entry, Reason } from '$lib/nostr/notifications';

	let open = $state(false);

	const REASON: Record<Reason, string> = {
		comment: 'neuer Kommentar',
		new: 'neu',
		commits: 'neue Commits',
		assigned: 'zugewiesen',
		review: 'Review angefragt',
		merged: 'gemergt',
		closed: 'geschlossen',
		reopened: 'wieder geöffnet',
		draft: 'Entwurf'
	};
	const reasonLabel = (e: Entry) => {
		const isIssue = e.rootKind === ISSUE;
		if (e.reason === 'new') return isIssue ? 'neues Issue' : 'neuer PR';
		if (e.reason === 'merged' && isIssue) return 'gelöst';
		return REASON[e.reason];
	};
	const ago = (at: number) => {
		const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
		if (s < 3600) return `vor ${Math.max(1, Math.floor(s / 60))} Min.`;
		if (s < 86400) return `vor ${Math.floor(s / 3600)} Std.`;
		return new Date(at * 1000).toLocaleDateString('de-DE');
	};

	function show(entry: Entry) {
		notificationStore.open(entry);
		open = false;
		const card = (boardStore.data?.columns ?? []).flatMap((c) => c.cards).find((k) => k.tracked?.eventId === entry.rootId);
		if (card) {
			window.dispatchEvent(new CustomEvent('openCardDialog', { detail: { cardId: card.id } }));
			return;
		}
		const url = issueUrl({ id: entry.rootId, repo: entry.repo, kind: entry.rootKind });
		if (url) window.open(url, '_blank', 'noopener,noreferrer');
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="ghost" size="icon" class="relative h-8 w-8" title="Benachrichtigungen">
				<BellIcon class="h-4 w-4" />
				{#if notificationStore.unread > 0}
					<span class="absolute -top-1 -right-1 min-w-4 h-4 rounded-full bg-destructive text-destructive-foreground text-[10px] leading-4 text-center px-1">
						{notificationStore.unread > 99 ? '99+' : notificationStore.unread}
					</span>
				{/if}
				<span class="sr-only">Benachrichtigungen ({notificationStore.unread} ungelesen)</span>
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content align="end" class="w-80 p-0">
		<div class="flex items-center justify-between border-b px-3 py-2">
			<span class="text-sm font-semibold">Benachrichtigungen</span>
			<Button variant="ghost" size="sm" class="h-7 px-2 text-xs" disabled={!notificationStore.unread} onclick={() => notificationStore.markAllRead()}>
				<CheckCheckIcon class="mr-1 h-3.5 w-3.5" />
				Alle gelesen
			</Button>
		</div>
		<ul class="max-h-96 overflow-y-auto">
			{#each notificationStore.entries as entry (entry.rootId)}
				{@const unread = notificationStore.isUnread(entry)}
				<li>
					<button type="button" class="w-full px-3 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none" onclick={() => show(entry)}>
						<p class="truncate text-sm {unread ? 'font-semibold' : ''}">{entry.subject || '(ohne Titel)'}</p>
						<p class="truncate text-xs text-muted-foreground">
							{reasonLabel(entry)} · {entry.repoName || 'Repo'} · {ago(entry.at)}
						</p>
					</button>
				</li>
			{:else}
				<li class="px-3 py-6 text-center text-sm text-muted-foreground">Keine Benachrichtigungen</li>
			{/each}
		</ul>
	</Popover.Content>
</Popover.Root>
