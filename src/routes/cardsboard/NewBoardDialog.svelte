<script lang="ts">
    import { Button } from '$lib/components/ui/button/index.js';
    import { Input } from '$lib/components/ui/input/index.js';
    import { Label } from '$lib/components/ui/label/index.js';
    import { Checkbox } from '$lib/components/ui/checkbox/index.js';
    import * as Dialog from '$lib/components/ui/dialog/index.js';
    import * as RadioGroup from '$lib/components/ui/radio-group/index.js';
    import LoaderIcon from '@lucide/svelte/icons/loader';
    import { authStore } from '$lib/stores/authStore.svelte.js';
    import { loadUserRepos, parseRepoRef, type RepoChoice } from '$lib/nostr/gitIssues';
    import type { RepoLink } from '$lib/classes/BoardModel';
    import { canSeal } from '$lib/nostr/sealed';

    let {
        open = $bindable(false),
        onCreate
    }: {
        open?: boolean;
        onCreate: (result: { name: string; kind: 'learning' | 'issues'; repos: RepoLink[]; encrypted: boolean }) => void;
    } = $props();

    let name = $state('Neues Board');
    let kind = $state<'learning' | 'issues'>('learning');
    let encrypted = $state(false);
    let sealable = $state(false);
    let own = $state<RepoChoice[]>([]);
    let followed = $state<RepoChoice[]>([]);
    let pasted = $state<RepoChoice[]>([]);
    let selected = $state<string[]>([]);
    let loading = $state(false);
    let loaded = $state(false);
    let loadError = $state(false);
    let repoInput = $state('');
    let repoError = $state('');
    // a lookup that finishes after the dialog was closed or reopened must not land in the new state
    let generation = 0;

    $effect(() => {
        generation++;
        if (!open) return;
        name = 'Neues Board';
        kind = 'learning';
        encrypted = false;
        sealable = canSeal(); // the signer can change between openings
        own = followed = pasted = [];
        selected = [];
        loading = loadError = false;
        loaded = false;
        repoInput = repoError = '';
    });

    async function loadRepos() {
        const pubkey = authStore.getPubkey();
        if (loaded || !pubkey) return;
        loaded = true;
        const mine = generation;
        loading = true;
        try {
            const result = await loadUserRepos(pubkey);
            if (mine !== generation) return;
            ({ own, followed } = result);
        } catch {
            if (mine === generation) {
                loadError = true;
                loaded = false; // pick "Issue-Board" again to retry
            }
        } finally {
            if (mine === generation) loading = false;
        }
    }

    function pickKind(value: string) {
        kind = value === 'issues' ? 'issues' : 'learning';
        if (kind === 'issues') void loadRepos();
    }

    function addRepo() {
        const link = parseRepoRef(repoInput);
        if (!link) {
            repoError = 'Kein gültiger Repo-Link';
            return;
        }
        repoError = '';
        repoInput = '';
        if (![...own, ...followed, ...pasted].some((r) => r.coord === link.coord))
            pasted = [...pasted, { ...link, name: link.coord.split(':').slice(2).join(':') }];
        if (!selected.includes(link.coord)) selected = [...selected, link.coord];
    }

    function toggle(coord: string, checked: boolean) {
        selected = checked ? [...selected, coord] : selected.filter((c) => c !== coord);
    }

    function create() {
        const repos = [...new Map([...own, ...followed, ...pasted].map((r) => [r.coord, r])).values()]
            .filter((r) => selected.includes(r.coord))
            .map(({ coord, relay }): RepoLink => ({ coord, ...(relay ? { relay } : {}) }));
        onCreate({ name: name.trim() || 'Neues Board', kind, repos: kind === 'issues' ? repos : [], encrypted: encrypted && sealable });
        open = false;
    }
</script>

{#snippet group(title: string, repos: RepoChoice[], id: string)}
    {#if repos.length}
        <div class="space-y-1" role="group" aria-labelledby={`${id}-title`}>
            <p id={`${id}-title`} class="text-sm font-medium">{title}</p>
            {#each repos as repo (repo.coord)}
                <div class="flex items-center gap-2 text-sm">
                    <Checkbox
                        id={`${id}-${repo.coord}`}
                        checked={selected.includes(repo.coord)}
                        onCheckedChange={(v) => toggle(repo.coord, v === true)}
                    />
                    <Label for={`${id}-${repo.coord}`} class="font-normal truncate">{repo.name}</Label>
                </div>
            {/each}
        </div>
    {/if}
{/snippet}

<Dialog.Root bind:open>
    <Dialog.Content class="w-[95vw] sm:w-auto sm:max-w-lg max-h-[85vh] overflow-y-auto" data-testid="new-board-dialog">
        <Dialog.Header>
            <Dialog.Title>Neues Board</Dialog.Title>
            <Dialog.Description class="sr-only">Name und Art des Boards wählen</Dialog.Description>
        </Dialog.Header>
        <div class="space-y-4 py-4">
            <div class="space-y-2">
                <Label for="new-board-name">Titel</Label>
                <Input
                    id="new-board-name"
                    bind:value={name}
                    onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); create(); } }}
                />
            </div>

            <div class="space-y-2">
                <Label id="new-board-kind">Art des Boards</Label>
                <RadioGroup.Root value={kind} onValueChange={pickKind} aria-labelledby="new-board-kind">
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="learning" id="kind-learning" />
                        <Label for="kind-learning" class="font-normal">Lern-Board</Label>
                    </div>
                    <div class="flex items-center space-x-2">
                        <RadioGroup.Item value="issues" id="kind-issues" />
                        <Label for="kind-issues" class="font-normal">Issue-Board</Label>
                    </div>
                </RadioGroup.Root>
            </div>

            <div class="space-y-2">
                <div class="flex items-center gap-2">
                    <Checkbox
                        id="new-board-encrypted"
                        checked={encrypted}
                        disabled={!sealable}
                        aria-describedby="new-board-encrypted-help"
                        onCheckedChange={(v) => { encrypted = v === true; }}
                    />
                    <Label for="new-board-encrypted" class="font-normal">Verschlüsselt (nur ich und meine Editoren können es lesen)</Label>
                </div>
                <p id="new-board-encrypted-help" class="text-sm text-muted-foreground">
                    {#if sealable}
                        Titel, Spalten, Karten und Kommentare gehen nur verschlüsselt an die Relays. Lesen können nur du und die Editoren, denen du Schreibrechte gibst; entfernst du jemanden, bekommt er neue Änderungen nicht mehr zu sehen. Sichtbar bleiben dort Zeitpunkte, die Schlüssel der Schreibenden und wie viele Karten und Änderungen es gibt. Kurzlinks, Beobachter-Links und Veröffentlichen sind für dieses Board aus, und es lässt sich später nicht mehr umstellen. Was du an die KI schickst, verlässt den Browser unverschlüsselt.
                    {:else}
                        Dein Signer kann nicht verschlüsseln (NIP-44). Melde dich mit einer Erweiterung, einem Bunker oder einem nsec an, der NIP-44 unterstützt.
                    {/if}
                </p>
            </div>

            {#if kind === 'issues'}
                <div class="space-y-3">
                    <div role="status">
                        {#if loading}
                            <p class="flex items-center gap-2 text-sm text-muted-foreground">
                                <LoaderIcon class="h-4 w-4 animate-spin" /> Repos werden geladen…
                            </p>
                        {:else if loadError}
                            <p class="text-sm text-destructive">Repos konnten nicht geladen werden</p>
                        {/if}
                    </div>
                    {#if !loading && !loadError && loaded && !own.length && !followed.length && !pasted.length}
                        <p class="text-sm text-muted-foreground">Keine Repos gefunden</p>
                    {/if}
                    {@render group('Meine Repos', own, 'own')}
                    {@render group('Gefolgt', followed, 'followed')}
                    {@render group('Verknüpft', pasted.filter((p) => ![...own, ...followed].some((r) => r.coord === p.coord)), 'pasted')}

                    <div class="space-y-2">
                        <Label for="new-board-repo">Repo verknüpfen</Label>
                        <div class="flex gap-2">
                            <Input
                                id="new-board-repo"
                                bind:value={repoInput}
                                placeholder="naddr1…, nostr://… oder gitworkshop.dev-Link"
                                aria-invalid={repoError ? 'true' : undefined}
                                aria-describedby={repoError ? 'new-board-repo-error' : undefined}
                                onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); addRepo(); } }}
                            />
                            <Button variant="outline" onclick={addRepo}>Repo hinzufügen</Button>
                        </div>
                        {#if repoError}
                            <p id="new-board-repo-error" class="text-sm text-destructive">{repoError}</p>
                        {/if}
                    </div>
                </div>
            {/if}
        </div>
        <Dialog.Footer>
            <Button variant="outline" onclick={() => { open = false; }}>Abbrechen</Button>
            <Button onclick={create}>Board erstellen</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
