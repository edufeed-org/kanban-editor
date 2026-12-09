<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as RadioGroup from '$lib/components/ui/radio-group/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import LoaderIcon from '@lucide/svelte/icons/loader';
	import { boardStore } from '$lib/stores/kanbanStore.svelte.js';
	import { issueInbox } from '$lib/stores/issueInbox.svelte.js';
	import { publishIssue } from '$lib/nostr/gitIssues';

	/** On a board with linked repos: a normal card (`onCard`) or a new git issue placed as a tracker card in `columnId`. */
	let { open = $bindable(false), columnId, onCard }: { open?: boolean; columnId: string; onCard: () => void } = $props();

	let kind = $state<'card' | 'issue'>('card');
	let repoCoord = $state('');
	let subject = $state('');
	let body = $state('');
	let busy = $state(false);

	let repos = $derived(issueInbox.repos);
	let repo = $derived(repos.find((r) => r.coord === repoCoord) ?? repos[0]);

	async function create() {
		if (kind === 'card') {
			open = false;
			onCard();
			return;
		}
		if (!repo || !subject.trim()) return;
		busy = true;
		try {
			const issue = await publishIssue(repo, subject.trim(), body.trim());
			boardStore.placeIssue(issue, columnId, repo);
			subject = body = '';
			open = false;
		} catch (error) {
			toast.error(`Issue konnte nicht angelegt werden: ${error instanceof Error ? error.message : error}`);
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg" data-testid="new-card-dialog">
		<Dialog.Header>
			<Dialog.Title>Neue Karte</Dialog.Title>
			<Dialog.Description>Eine normale Karte oder ein neues Issue im Repo, das als Karte in diese Spalte kommt.</Dialog.Description>
		</Dialog.Header>
		<div class="space-y-4 py-2">
			<RadioGroup.Root value={kind} onValueChange={(v) => (kind = v as 'card' | 'issue')} aria-label="Art der Karte">
				<div class="flex items-center space-x-2">
					<RadioGroup.Item value="card" id="new-card-kind-card" />
					<Label for="new-card-kind-card" class="font-normal">Normale Karte</Label>
				</div>
				<div class="flex items-center space-x-2">
					<RadioGroup.Item value="issue" id="new-card-kind-issue" disabled={!repos.length} />
					<Label for="new-card-kind-issue" class="font-normal">Neues Issue{repos.length ? '' : ' (Repos werden geladen …)'}</Label>
				</div>
			</RadioGroup.Root>

			{#if kind === 'issue'}
				{#if repos.length > 1}
					<div class="space-y-2">
						<Label for="new-card-repo">Repo</Label>
						<select
							id="new-card-repo"
							value={repo?.coord}
							onchange={(e) => (repoCoord = e.currentTarget.value)}
							class="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							{#each repos as r (r.coord)}
								<option value={r.coord}>{r.name}</option>
							{/each}
						</select>
					</div>
				{:else if repo}
					<p class="text-sm text-muted-foreground">Repo: {repo.name}</p>
				{/if}
				<div class="space-y-2">
					<Label for="new-card-subject">Titel</Label>
					<Input id="new-card-subject" bind:value={subject} />
				</div>
				<div class="space-y-2">
					<Label for="new-card-body">Beschreibung</Label>
					<Textarea id="new-card-body" bind:value={body} rows={5} placeholder="Markdown möglich" />
				</div>
				<p class="text-xs text-muted-foreground">Das Issue ist öffentlich und wird mit deinem Schlüssel signiert.</p>
			{/if}
		</div>
		<Dialog.Footer>
			<Button variant="ghost" onclick={() => (open = false)}>Abbrechen</Button>
			<Button onclick={create} disabled={busy || (kind === 'issue' && (!repo || !subject.trim()))}>
				{#if busy}<LoaderIcon class="mr-2 h-4 w-4 animate-spin" />{/if}
				{kind === 'issue' ? 'Issue anlegen' : 'Karte anlegen'}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
