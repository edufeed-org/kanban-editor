// publish errors in sharing: only "no relay accepted" becomes the German hint, everything else passes through
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Board } from '../../classes/BoardModel.js';
import { pool, setDefaultRelays } from '$lib/nostr/pool';
import { setSigner } from '$lib/nostr/signer.svelte';
import { BoardSharingOperations } from './sharing';

const board = () => new Board({ id: 'b1', name: 'B', author: 'owner-hex', maintainers: [], columns: [] });

beforeEach(() => {
	vi.restoreAllMocks();
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	setDefaultRelays(['wss://r']);
	setSigner(null);
});

describe('BoardSharingOperations publish errors', () => {
	it('a signer error passes through', async () => {
		const ops = BoardSharingOperations as any;
		await expect(ops.publishBoardUpdate(board())).rejects.toThrow('Nicht angemeldet');
		await expect(ops.updateBoardFollowers(board())).rejects.toThrow('Nicht angemeldet');
	});

	it('maps "no relay accepted" to the German hint and keeps the cause', async () => {
		const { PrivateKeySigner } = await import('applesauce-signers');
		setSigner(new PrivateKeySigner());
		vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://r', ok: false, message: 'blocked: no' }] as any);
		const err = await (BoardSharingOperations as any).publishBoardUpdate(board()).catch((e: Error) => e);
		expect(err.message).toMatch(/Keine Relays haben geantwortet/);
		expect(String(err.cause)).toMatch(/blocked: no/);
	});
});
