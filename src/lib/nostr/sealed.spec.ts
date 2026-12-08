import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PrivateKeySigner } from 'applesauce-signers';
import { finalizeEvent, generateSecretKey, type EventTemplate } from 'nostr-tools';
import { setSigner } from './signer.svelte';
import { seal, unseal, canSeal } from './sealed';

const board: EventTemplate = {
	kind: 30301,
	created_at: 1_800_000_000,
	content: '',
	tags: [
		['d', 'board-abc'],
		['title', 'Geheimes Board'],
		['alt', 'Kanban board: Geheimes Board'],
		['state', 'encrypted'],
		['col', 'col-1', 'Todo', '0', '']
	]
};
const card: EventTemplate = {
	kind: 30302,
	created_at: 1_800_000_000,
	content: '',
	tags: [['d', 'card-1'], ['a', '30301:x:board-abc'], ['title', 'Geheime Karte'], ['s', 'Todo'], ['ts', '1800000000000'], ['archived', '1']]
};
const comment: EventTemplate = {
	kind: 1111,
	created_at: 1_800_000_000,
	content: 'geheimer Kommentar',
	tags: [['A', '30302:x:card-1'], ['K', '30302'], ['P', 'x'], ['a', '30302:x:card-1'], ['e', 'f'.repeat(64)], ['k', '30302'], ['p', 'x']]
};

describe('sealed events (NIP-44 to self)', () => {
	let key: Uint8Array;

	beforeEach(() => {
		key = generateSecretKey();
		setSigner(new PrivateKeySigner(key));
	});
	afterEach(() => setSigner(null));

	it.each([
		['board', board, ['d']],
		['card', card, ['d', 'a']],
		['comment', comment, ['A']]
	])('%s: only the lookup tags stay public, nothing readable in the event', async (_, tpl, publicNames) => {
		const sealed = await seal(tpl);
		expect(sealed.tags.map((t) => t[0])).toEqual(publicNames);
		const raw = JSON.stringify(sealed);
		for (const secret of ['Geheim', 'geheim', 'Todo', 'encrypted', 'archived']) expect(raw).not.toContain(secret);
	});

	it('round trip: unseal restores tags and content of my own event', async () => {
		for (const tpl of [board, card, comment]) {
			const event = finalizeEvent(await seal(tpl), key);
			const open = await unseal(event);
			expect(open).not.toBeNull();
			expect([...open!.tags].sort()).toEqual([...tpl.tags].sort());
			expect(open!.content).toBe(tpl.content);
			expect(open!.id).toBe(event.id);
		}
	});

	it('kinds that are not board data stay unchanged', async () => {
		const deletion: EventTemplate = { kind: 5, created_at: 1, content: '', tags: [['a', '30302:x:card-1']] };
		expect(await seal(deletion)).toEqual(deletion);
	});

	it('plain events pass through unseal untouched', async () => {
		const plain = finalizeEvent(board, key);
		expect(await unseal(plain)).toBe(plain);
	});

	it("someone else's sealed event is dropped, not shown as an empty board", async () => {
		const other = generateSecretKey();
		setSigner(new PrivateKeySigner(other));
		const foreign = finalizeEvent(await seal(board), other);
		setSigner(new PrivateKeySigner(key));
		expect(await unseal(foreign)).toBeNull();
	});

	it('after an account switch a decrypted event does not come back from the cache', async () => {
		const event = finalizeEvent(await seal(board), key);
		expect(await unseal(event)).not.toBeNull();
		setSigner(new PrivateKeySigner(generateSecretKey()));
		expect(await unseal(event)).toBeNull();
	});

	it('without NIP-44 support sealing fails instead of publishing plaintext', async () => {
		setSigner({ getPublicKey: async () => 'x', signEvent: async () => ({}) as any });
		expect(canSeal()).toBe(false);
		await expect(seal(board)).rejects.toThrow();
	});
});
