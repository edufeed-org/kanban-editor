import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PrivateKeySigner } from 'applesauce-signers';
import { generateSecretKey, getPublicKey, type NostrEvent } from 'nostr-tools';
import { setSigner } from '$lib/nostr/signer.svelte';
import { addBoardKeys, boardKeys, newBoardKey } from '$lib/nostr/boardKeys';
import { giftWrap } from '$lib/nostr/giftWrap';
import { settingsStore } from '../settingsStore.svelte.js';
import { shareBoardKeys, syncBoardKeys, BOARD_KEYS_RUMOR } from './boardKeySync';

const relay: NostrEvent[] = [];
vi.mock('$lib/nostr/pool', () => ({
	publish: vi.fn(async (e: NostrEvent) => {
		relay.push(e);
		return { event: e, acceptedBy: ['wss://r'] };
	}),
	query: vi.fn(async (f: { '#p': string[] }) => relay.filter((e) => e.tags.some((t) => t[0] === 'p' && f['#p'].includes(t[1]))))
}));

const owner = generateSecretKey();
const editor = generateSecretKey();
const OWNER = getPublicKey(owner);
const EDITOR = getPublicKey(editor);
const ADDRESS = `30301:${OWNER}:board-1`;

describe('board key delivery (NIP-59)', () => {
	beforeEach(() => {
		relay.length = 0;
		const data: Record<string, string> = {};
		vi.stubGlobal('localStorage', { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) });
		settingsStore.settings.relaysPublic = ['wss://r'];
	});
	afterEach(() => {
		setSigner(null);
		vi.unstubAllGlobals();
	});

	it('the owner sends all keys of a board; the editor receives them', async () => {
		const k1 = newBoardKey();
		const k2 = newBoardKey();
		setSigner(new PrivateKeySigner(owner));
		addBoardKeys(OWNER, ADDRESS, { [k1.pk]: k1.sk, [k2.pk]: k2.sk });
		expect(await shareBoardKeys(OWNER, ADDRESS, [EDITOR])).toEqual([]);

		setSigner(new PrivateKeySigner(editor));
		expect(await syncBoardKeys(EDITOR)).toBe(2);
		expect(boardKeys(EDITOR, ADDRESS)).toEqual({ [k1.pk]: k1.sk, [k2.pk]: k2.sk });
	});

	it('keys for a board are accepted only from that board’s owner', async () => {
		const stranger = generateSecretKey();
		const k = newBoardKey();
		setSigner(new PrivateKeySigner(stranger));
		relay.push(await giftWrap({ kind: BOARD_KEYS_RUMOR, created_at: 1, tags: [['a', ADDRESS]], content: JSON.stringify({ keys: { [k.pk]: k.sk } }) }, EDITOR, [['kanban-board-key']]));

		setSigner(new PrivateKeySigner(editor));
		expect(await syncBoardKeys(EDITOR)).toBe(0);
		expect(boardKeys(EDITOR, ADDRESS)).toBeUndefined();
	});

	it('other gift wraps (e.g. NIP-17 messages) are not opened', async () => {
		setSigner(new PrivateKeySigner(owner));
		relay.push(await giftWrap({ kind: 14, created_at: 1, tags: [], content: 'hallo' }, EDITOR));
		const signer = new PrivateKeySigner(editor);
		const decrypt = vi.spyOn(signer.nip44, 'decrypt');
		setSigner(signer);
		await syncBoardKeys(EDITOR);
		expect(decrypt).not.toHaveBeenCalled();
	});
});
