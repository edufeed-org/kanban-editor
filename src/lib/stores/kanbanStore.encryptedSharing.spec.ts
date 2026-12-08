// Shared encrypted boards: board keys on create, key delivery on add, key rotation on remove.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PrivateKeySigner } from 'applesauce-signers';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { setSigner } from '$lib/nostr/signer.svelte';
import { boardKeys } from '$lib/nostr/boardKeys';
import { boardToNostrEvent } from '$lib/utils/nostrEvents';
import { BoardStore } from './kanbanStore.svelte';
import { NostrIntegration } from './boardstore/nostr';
import { BoardSharingOperations } from './boardstore/sharing';
import { authStore } from './authStore.svelte';
import { publish } from '$lib/nostr/pool';

const shared = vi.hoisted(() => ({ calls: [] as Array<{ address: string; recipients: string[] }> }));
vi.mock('./boardstore/boardKeySync.js', async (orig) => ({
	...(await orig<any>()),
	shareBoardKeys: vi.fn(async (_self: string, address: string, recipients: string[]) => {
		shared.calls.push({ address, recipients });
		return [];
	})
}));
vi.mock('$lib/nostr/pool', async (orig) => ({ ...(await orig<any>()), query: vi.fn(async () => []), publish: vi.fn() }));

function storage(): Storage {
	const t: Record<string, string> = {};
	const m: any = { getItem: (k: string) => (k in t ? t[k] : null), setItem: (k: string, v: string) => void (t[k] = String(v)), removeItem: (k: string) => void delete t[k], clear: () => {} };
	return new Proxy(t, { get: (o, p: string) => (p in m ? m[p] : p === 'length' ? Object.keys(o).length : o[p]) }) as unknown as Storage;
}

const ownerKey = generateSecretKey();
const OWNER = getPublicKey(ownerKey);
const ED1 = getPublicKey(generateSecretKey());
const ED2 = getPublicKey(generateSecretKey());

describe('shared encrypted boards (store)', () => {
	let store: BoardStore;

	beforeEach(() => {
		const s = storage();
		vi.stubGlobal('window', { localStorage: s });
		vi.stubGlobal('localStorage', s);
		shared.calls.length = 0;
		setSigner(new PrivateKeySigner(ownerKey));
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(OWNER);
		vi.spyOn(authStore, 'getPubkeySafe').mockReturnValue(OWNER);
		vi.spyOn(authStore, 'getAuthorAttribution').mockReturnValue({ pubkey: OWNER, displayName: null } as any);
		vi.spyOn(BoardSharingOperations as any, 'publishBoardUpdate').mockResolvedValue(undefined);
		store = new BoardStore();
		const nostr = new NostrIntegration();
		nostr.ready = true;
		vi.spyOn(nostr, 'adoptCardVersions').mockResolvedValue(0);
		(store as any).nostrIntegration = nostr;
	});
	afterEach(() => {
		setSigner(null);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	const board = () => (store as any).board;
	const address = () => `30301:${OWNER}:${board().id}`;

	it('a new encrypted board gets its own key, sent to my other devices; the board event names it', () => {
		store.createBoard('Geheim', undefined, { encrypted: true });
		const keyId = board().keyId;
		expect(keyId).toMatch(/^[0-9a-f]{64}$/);
		expect(Object.keys(boardKeys(OWNER, address())!)).toEqual([keyId]);
		expect(boardToNostrEvent(board()).tags).toContainEqual(['ek', keyId, address()]);
		expect(shared.calls).toEqual([{ address: address(), recipients: [OWNER] }]);
	});

	it('adding an editor sends them the board keys', async () => {
		store.createBoard('Geheim', undefined, { encrypted: true });
		shared.calls.length = 0;
		await store.addEditor(ED1);
		expect(shared.calls).toEqual([{ address: address(), recipients: [ED1] }]);
	});

	it('removing an editor switches to a new key for the rest; the old key stays readable', async () => {
		store.createBoard('Geheim', undefined, { encrypted: true });
		await store.addEditor(ED1);
		await store.addEditor(ED2);
		const oldKey = board().keyId;
		shared.calls.length = 0;

		await store.removeEditor(ED1);

		expect(board().keyId).not.toBe(oldKey);
		expect(Object.keys(boardKeys(OWNER, address())!).sort()).toEqual([oldKey, board().keyId].sort());
		expect(shared.calls).toEqual([{ address: address(), recipients: [OWNER, ED2] }]);
	});

	it('the board update sent when adding an editor is sealed: only d and ek readable', async () => {
		store.createBoard('Geheim', undefined, { encrypted: true });
		(BoardSharingOperations as any).publishBoardUpdate.mockRestore();
		vi.mocked(publish).mockImplementation(async (e: any) => ({ event: e, acceptedBy: ['wss://r'] }));
		await store.addEditor(ED1);
		const sent = vi.mocked(publish).mock.calls.map((c) => c[0] as any).find((e) => e.kind === 30301);
		expect(sent.tags.map((t: string[]) => t[0]).sort()).toEqual(['d', 'ek']);
		expect(JSON.stringify(sent)).not.toContain('Geheim');
		expect(JSON.stringify(sent)).not.toContain(ED1);
	});

	it('an older encrypted board without a board key cannot be shared', async () => {
		store.createBoard('Geheim', undefined, { encrypted: true });
		board().keyId = undefined;
		await expect(store.addEditor(ED1)).rejects.toThrow(/älter/);
		expect(shared.calls.slice(1)).toEqual([]);
	});

	it('only the owner shares an encrypted board', async () => {
		store.createBoard('Geheim', undefined, { encrypted: true });
		board().maintainers = [ED1];
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(ED1);
		await expect(store.addEditor(ED2)).rejects.toThrow(/Owner/);
	});
});
