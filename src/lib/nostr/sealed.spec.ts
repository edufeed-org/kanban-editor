import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PrivateKeySigner } from 'applesauce-signers';
import { finalizeEvent, generateSecretKey, type EventTemplate } from 'nostr-tools';
import { setSigner } from './signer.svelte';
import { seal, unseal, canSeal } from './sealed';
import { addBoardKeys, newBoardKey } from './boardKeys';
import { getPublicKey } from 'nostr-tools';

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
	tags: [['d', 'card-1'], ['a', '30301:owner:board-abc'], ['title', 'Geheime Karte'], ['s', 'Todo'], ['ts', '1800000000000'], ['archived', '1']]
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

	describe('board key (shared encrypted boards)', () => {
		const address = '30301:owner:board-abc';
		const withKey = (tpl: EventTemplate, pk: string, at = address): EventTemplate => ({ ...tpl, tags: [...tpl.tags, ['ek', pk, at]] });

		beforeEach(() => {
			const data: Record<string, string> = {};
			vi.stubGlobal('localStorage', { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), clear: () => {} });
		});
		afterEach(() => vi.unstubAllGlobals());

		it('only lookup tags and the key id stay public; another member with the key reads it', async () => {
			const bk = newBoardKey();
			addBoardKeys(getPublicKey(key), address, { [bk.pk]: bk.sk });
			const sealed = await seal(withKey(card, bk.pk));
			expect(sealed.tags.map((t) => t[0]).sort()).toEqual(['a', 'd', 'ek']);
			expect(JSON.stringify(sealed)).not.toContain('Geheim');
			const event = finalizeEvent(sealed, key);

			const member = generateSecretKey();
			setSigner(new PrivateKeySigner(member));
			addBoardKeys(getPublicKey(member), address, { [bk.pk]: bk.sk });
			const open = await unseal(event);
			expect(open?.tags).toContainEqual(['title', 'Geheime Karte']);
			expect(open?.pubkey).toBe(getPublicKey(key)); // still signed by its writer
		});

		it('someone without the board key gets nothing', async () => {
			const bk = newBoardKey();
			const own = `30301:${getPublicKey(key)}:board-abc`;
			addBoardKeys(getPublicKey(key), own, { [bk.pk]: bk.sk });
			const event = finalizeEvent(await seal(withKey(board, bk.pk, own)), key);
			setSigner(new PrivateKeySigner(generateSecretKey()));
			expect(await unseal(event)).toBeNull();
		});

		it('a board key missing from the keyring fails instead of publishing plaintext', async () => {
			await expect(seal(withKey(board, newBoardKey().pk))).rejects.toThrow();
		});

		it("keyrings are per account: another account in the same browser can't use them", async () => {
			const bk = newBoardKey();
			const own = `30301:${getPublicKey(key)}:board-abc`;
			addBoardKeys(getPublicKey(key), own, { [bk.pk]: bk.sk });
			const event = finalizeEvent(await seal(withKey(board, bk.pk, own)), key);
			setSigner(new PrivateKeySigner(generateSecretKey()));
			expect(await unseal(event)).toBeNull();
		});

		it("a key held for one board can't encrypt or decrypt another board's events", async () => {
			const bk = newBoardKey();
			const other = '30301:owner:board-other';
			addBoardKeys(getPublicKey(key), address, { [bk.pk]: bk.sk });
			const otherCard = { ...card, tags: card.tags.map((t) => (t[0] === 'a' ? ['a', other] : t)) };
			await expect(seal(withKey(otherCard, bk.pk, other))).rejects.toThrow();
			const event = finalizeEvent(await seal(withKey(card, bk.pk)), key);
			const relabeled = { ...event, tags: event.tags.map((t) => (t[0] === 'ek' ? ['ek', bk.pk, other] : t)) };
			addBoardKeys(getPublicKey(key), other, {}); // nothing for `other`
			expect(await unseal(relabeled)).toBeNull();
		});

		it('an ek naming another board than the event itself is refused', async () => {
			const bk = newBoardKey();
			const other = '30301:owner:board-other';
			addBoardKeys(getPublicKey(key), other, { [bk.pk]: bk.sk });
			await expect(seal(withKey(card, bk.pk, other))).rejects.toThrow(); // card's a-tag says board-abc
		});
	});
});
