import { describe, it, expect, vi } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { NostrIntegration } from './nostr';

const publishOrQueue = vi.fn();
vi.mock('$lib/stores/syncManager.svelte.js', () => ({ getSyncManager: () => ({ publishOrQueue }) }));

describe('encrypted board: the publish-to-everyone path stays shut', () => {
	it('publishAllCardsToPublicRelays sends nothing for an encrypted board', async () => {
		const board = new Board({ id: 'b-enc', name: 'B', publishState: 'encrypted', columns: [{ id: 'c', name: 'Todo', cards: [{ id: 'k1', heading: 'Geheim' }] }] });
		const nostr = new NostrIntegration();
		nostr.ready = true;
		expect(await nostr.publishAllCardsToPublicRelays(board, ['wss://relay.test'])).toBe(0);
		expect(publishOrQueue).not.toHaveBeenCalled();
	});
});
