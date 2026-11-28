import { describe, it, expect, vi } from 'vitest';
import { flushSync as sync } from 'svelte';

// effects start tracking in an async IIFE: let its microtasks run
const flushSync = async () => {
	sync();
	await new Promise((r) => setTimeout(r, 0));
};
import { trackPresence } from './presenceTracking.svelte';

async function setup() {
	const t = $state({ boardId: 'b1', author: 'a', ready: true, content: 0 });
	const store = {
		initialized: true,
		initialize: vi.fn(async () => {}),
		startTracking: vi.fn(async () => {}),
		stopTracking: vi.fn()
	};
	const cleanup = $effect.root(() => {
		// content is read like boardStore.data: changes whenever the board changes
		trackPresence(() => (t.content, { boardId: t.boardId, author: t.author, ready: t.ready }), () => [], store as any);
	});
	await flushSync();
	return { t, store, cleanup };
}

describe('trackPresence', () => {
	it('does not restart on board content changes', async () => {
		const { t, store, cleanup } = await setup();
		expect(store.startTracking).toHaveBeenCalledTimes(1);
		t.content++;
		await flushSync();
		expect(store.startTracking).toHaveBeenCalledTimes(1);
		expect(store.stopTracking).not.toHaveBeenCalled();
		cleanup();
	});

	it('restarts on board switch and waits for nostr/author', async () => {
		const { t, store, cleanup } = await setup();
		t.boardId = 'b2';
		await flushSync();
		expect(store.startTracking).toHaveBeenLastCalledWith('b2', 'a');
		expect(store.startTracking).toHaveBeenCalledTimes(2);
		t.ready = false;
		await flushSync();
		t.ready = true;
		await flushSync();
		expect(store.startTracking).toHaveBeenCalledTimes(3);
		t.boardId = '';
		await flushSync();
		expect(store.stopTracking).toHaveBeenLastCalledWith(true);
		cleanup();
	});
});
