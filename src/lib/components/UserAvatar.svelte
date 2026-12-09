<script lang="ts">
	import * as Avatar from '$lib/components/ui/avatar/index.js';
	import { authStore } from '$lib/stores/authStore.svelte.js';
	import { cn } from '$lib/utils.js';

	/** Profile picture of a Nostr pubkey, initials of its name while loading or without one. */
	let { pubkey, class: className = 'h-6 w-6' }: { pubkey: string; class?: string } = $props();

	let name = $derived(authStore.getDisplayNameForPubkey(pubkey));
	let picture = $derived(authStore.getPictureForPubkey(pubkey));
</script>

<Avatar.Root class={cn('border-2 border-background', className)} title={name}>
	{#if picture}
		<Avatar.Image src={picture} alt={name} class="object-cover" />
	{/if}
	<Avatar.Fallback class="{Avatar.getAvatarColor(pubkey)} text-[0.6rem] font-semibold text-white">
		{Avatar.getInitials(name)}
	</Avatar.Fallback>
</Avatar.Root>
