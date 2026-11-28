import { presenceStore as defaultStore } from './presenceStore.svelte.js';

export interface PresenceTarget {
	boardId: string;
	author: string;
	ready: boolean;
}

/**
 * Start/stop presence tracking for the shown board. Call during component init.
 * The effect reads primitive deriveds only, so board edits and incoming events
 * (which change the board object, not id/author/ready) never restart tracking.
 */
export function trackPresence(
	target: () => PresenceTarget,
	relays: () => string[],
	store: Pick<typeof defaultStore, 'initialized' | 'initialize' | 'startTracking' | 'stopTracking'> = defaultStore
): void {
	const boardId = $derived(target().boardId);
	const author = $derived(target().author);
	const ready = $derived(target().ready);

	$effect(() => {
		const id = boardId;
		if (!id) {
			store.stopTracking(true); // no board loaded: clear users
			return;
		}
		const a = author;
		if (ready && a) {
			(async () => {
				if (!store.initialized) await store.initialize(relays());
				await store.startTracking(id, a);
			})();
		}
		// stopTracking(false) keeps users; startTracking clears them on a board switch
		return () => store.stopTracking(false);
	});
}
