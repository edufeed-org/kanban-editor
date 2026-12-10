<script lang="ts">
	import type { NostrEvent } from 'nostr-tools';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button, buttonVariants } from '$lib/components/ui/button/index.js';
	import MarkdownRenderer from '$lib/components/ui/markdown-renderer/MarkdownRenderer.svelte';
	import { authStore } from '$lib/stores/authStore.svelte.js';
	import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
	import { commentFilters } from '$lib/stores/boardstore/nostr/comments.js';
	import { hintRelays, query } from '$lib/nostr/pool';
	import { GIT_FALLBACK_RELAY, ISSUE, issueParticipants, issueUrl, statusLabel, type Issue, type Repo } from '$lib/nostr/gitIssues';
	import UserAvatar from '$lib/components/UserAvatar.svelte';
	import ColumnsIcon from '@lucide/svelte/icons/columns-3';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';

	interface Props {
		issue: Issue | null;
		repo?: Repo;
		open: boolean;
		onPlace: (columnId: string) => void;
	}
	let { issue, repo, open = $bindable(), onPlace }: Props = $props();

	let comments = $state<NostrEvent[]>([]);
	let loading = $state(false);
	let participants = $derived(issue ? issueParticipants(issue.pubkey, comments.map((c) => c.pubkey)) : []);
	let url = $derived(issue ? issueUrl(issue) : '');
	const name = (pubkey: string) => authStore.getDisplayNameForPubkey(pubkey);
	const date = (s: number) =>
		new Date(s * 1000).toLocaleDateString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

	// read-only: the issue's comments straight from the git relays, nothing is stored on the board
	$effect(() => {
		const id = open ? issue?.id : undefined;
		comments = [];
		if (!id) return;
		let stale = false;
		loading = true;
		query(commentFilters([], id), { relays: hintRelays([...(repo?.relays ?? []), GIT_FALLBACK_RELAY]) })
			.then((events) => {
				if (!stale) comments = [...new Map(events.map((e) => [e.id, e])).values()].sort((a, b) => a.created_at - b.created_at);
			})
			.catch(() => {})
			.finally(() => {
				if (!stale) loading = false;
			});
		return () => {
			stale = true;
		};
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden sm:max-w-3xl">
		{#if issue}
			<Dialog.Header>
				<div class="flex items-center gap-3 pr-8">
					<UserAvatar pubkey={issue.pubkey} class="h-8 w-8" />
					<Dialog.Title class="text-xl">{issue.subject}</Dialog.Title>
				</div>
				<Dialog.Description>
					{repo?.name ?? ''} · eröffnet von {name(issue.pubkey)} am {date(issue.createdAt)} · {statusLabel(issue.status, issue.kind)}
				</Dialog.Description>
			</Dialog.Header>
			<div class="flex-1 space-y-4 overflow-y-auto pr-1">
				{#if issue.labels.length}
					<div class="flex flex-wrap gap-1.5">
						{#each issue.labels as label (label)}
							<Badge variant="secondary">{label}</Badge>
						{/each}
					</div>
				{/if}
				{#if issue.body}
					<div class="rounded-md border p-3">
						<MarkdownRenderer content={issue.body} />
					</div>
				{/if}
				{#if participants.length}
					<div class="flex items-center gap-3">
						<div class="flex -space-x-2">
							{#each participants as pk (pk)}
								<UserAvatar pubkey={pk} class="h-7 w-7" />
							{/each}
						</div>
						<span class="text-xs text-muted-foreground">{participants.length} {participants.length === 1 ? 'Person' : 'Personen'} beteiligt</span>
					</div>
				{/if}
				<section class="space-y-3">
					<h3 class="text-sm font-semibold">Kommentare ({comments.length})</h3>
					{#if loading}
						<p class="text-sm text-muted-foreground">Lade Kommentare …</p>
					{:else if !comments.length}
						<p class="text-sm text-muted-foreground">Keine Kommentare vorhanden</p>
					{/if}
					{#each comments as comment (comment.id)}
						<div class="rounded-md border p-3">
							<div class="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span class="flex items-center gap-2 font-medium text-foreground">
									<UserAvatar pubkey={comment.pubkey} class="h-5 w-5 border-0" />
									{name(comment.pubkey)}
								</span>
								<span>{date(comment.created_at)}</span>
							</div>
							<MarkdownRenderer content={comment.content} />
						</div>
					{/each}
				</section>
			</div>
			<Dialog.Footer class="gap-2">
				{#if url}
					<Button variant="ghost" href={url} target="_blank" rel="noopener noreferrer">
						<ExternalLinkIcon class="mr-2 h-4 w-4" />
						{issue.kind === ISSUE ? 'Issue' : 'PR'} öffnen
					</Button>
				{/if}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger class={buttonVariants({ variant: 'default' })}>
						<ColumnsIcon class="mr-2 h-4 w-4" />
						In Spalte legen
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="end">
						{#each boardStore.uiData as col (col.id)}
							<DropdownMenu.Item onclick={() => { onPlace(col.id); open = false; }}>{col.name}</DropdownMenu.Item>
						{/each}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
