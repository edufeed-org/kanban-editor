<script lang="ts">
	import * as Popover from "$lib/components/ui/popover";
	import { Card } from "$lib/components/ui/card";
	import WifiIcon from "@lucide/svelte/icons/wifi";
	import WifiOffIcon from "@lucide/svelte/icons/wifi-off";
	import CheckCircleIcon from "@lucide/svelte/icons/check-circle";
	import XCircleIcon from "@lucide/svelte/icons/x-circle";
	import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
	import { onMount, onDestroy } from "svelte";
	import type { Subscription } from "rxjs";
	import { normalizeRelayUrl } from "applesauce-core/helpers";
	import { pool, defaultRelays, query } from "$lib/nostr/pool";

	// The pool is lazy: a configured relay without a socket is idle (fine), not broken.
	type RelayRow = { url: string; connected: boolean; error?: string };

	let showPopover = $state(false);
	let relayDetails = $state<RelayRow[]>([]);
	let connectedCount = $derived(relayDetails.filter((r) => r.connected).length);
	let totalCount = $derived(relayDetails.length);
	let isReconnecting = $state(false);
	let statusSub: Subscription | undefined;
	let pollIntervalId: number | undefined;
	let lastStatus: Record<string, { connected: boolean }> = {};

	const norm = (url: string) => {
		try {
			return normalizeRelayUrl(url);
		} catch {
			return url;
		}
	};

	function updateRelayDetails() {
		relayDetails = defaultRelays().map((url) => {
			const key = norm(url);
			// error$ is set only when applesauce reports a failed connection, and cleared on the next open
			const err = pool.relays.get(key)?.error$.value;
			return {
				url,
				connected: !!lastStatus[key]?.connected,
				error: err ? err.message || "Connection failed" : undefined
			};
		});
	}

	onMount(() => {
		statusSub = pool.status$.subscribe((status) => {
			lastStatus = status;
			updateRelayDetails();
		});
		// status$ does not emit on error changes
		pollIntervalId = window.setInterval(updateRelayDetails, 5000);
		updateRelayDetails();
	});

	onDestroy(() => {
		statusSub?.unsubscribe();
		if (pollIntervalId) clearInterval(pollIntervalId);
	});

	/** Opens a connection per relay that is not connected by sending a cheap request. */
	async function handleReconnect() {
		isReconnecting = true;
		try {
			await Promise.all(
				relayDetails
					.filter((r) => !r.connected)
					.map((r) => query({ kinds: [0], limit: 1 }, { relays: [r.url], timeoutMs: 5000 }))
			);
		} finally {
			updateRelayDetails();
			isReconnecting = false;
		}
	}
</script>

<Popover.Root bind:open={showPopover}>
	<Popover.Trigger>
		<button
			type="button"
			class="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-accent focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 transition-colors"
			aria-label="Server status: {connectedCount} of {totalCount} servers connected"
		>
			{#if connectedCount > 0}
				<WifiIcon class="h-4 w-4 text-green-500" aria-hidden="true" />
			{:else if relayDetails.some((r) => r.error)}
				<WifiOffIcon class="h-4 w-4 text-red-500" aria-hidden="true" />
			{:else}
				<WifiIcon class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
			{/if}
			<span class="text-xs" aria-hidden="true">
				{connectedCount}/{totalCount}
			</span>
		</button>
	</Popover.Trigger>
	
	<Popover.Content class="w-80" align="end" role="dialog" aria-labelledby="relay-status-heading">
		<div class="space-y-2">
			<div class="flex items-center justify-between">
				<h4 class="font-semibold" id="relay-status-heading">Relay Status</h4>
				<button
					type="button"
					class="text-xs px-2 py-1 rounded hover:bg-accent focus:outline-none focus:ring-2 focus:ring-ring transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
					onclick={handleReconnect}
					disabled={isReconnecting}
					aria-label={isReconnecting ? 'Reconnecting to relays...' : 'Reconnect to all relays'}
				>
					<RefreshCwIcon class="h-3 w-3 inline mr-1 {isReconnecting ? 'animate-spin' : ''}" aria-hidden="true" />
					Reconnect
				</button>
			</div>
			
			<div class="text-sm text-muted-foreground" role="status" aria-live="polite" aria-atomic="true">
				{connectedCount} of {totalCount} servers connected
			</div>
			
			{#if relayDetails.length === 0}
				<div class="text-sm text-muted-foreground py-4 text-center" role="status">
					Keine Relays konfiguriert
				</div>
			{:else}
				<ul class="space-y-2" role="list" aria-label="Relay connections">
					{#each relayDetails as relay, index}
						<li>
							<Card class="p-3">
								<div class="flex items-start gap-2">
									<div class="mt-0.5" aria-hidden="true">
										{#if relay.error}
											<XCircleIcon class="h-4 w-4 text-red-500" />
										{:else}
											<CheckCircleIcon class="h-4 w-4 {relay.connected ? 'text-green-500' : 'text-muted-foreground'}" />
										{/if}
									</div>
									<div class="flex-1 min-w-0">
									<div class="text-sm font-medium truncate" title={relay.url}>
											{relay.url}
										</div>
										<div class="sr-only">
											Relay {index + 1} of {relayDetails.length}: {relay.connected ? 'Connected' : relay.error ? 'Error' : 'Idle'}
										</div>
										{#if relay.error}
											<div class="text-xs text-muted-foreground" role="alert">
												{relay.error}
											</div>
										{/if}
									</div>
								</div>
							</Card>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</Popover.Content>
</Popover.Root>

