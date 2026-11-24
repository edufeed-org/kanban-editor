import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of } from 'rxjs';
import { PrivateKeySigner } from 'applesauce-signers';
import { finalizeEvent, verifyEvent, generateSecretKey } from 'nostr-tools';
import { pool, publish, query, setDefaultRelays } from './pool';
import { setSigner, sign } from './signer.svelte';

const signer = PrivateKeySigner.fromKey(generateSecretKey());
const tpl = { kind: 1, created_at: 100, tags: [], content: 'x' };

beforeEach(() => {
	vi.restoreAllMocks();
	setSigner(null);
	setDefaultRelays(['wss://a', 'wss://b']);
});

describe('publish', () => {
	it('resolves with accepting relays', async () => {
		setSigner(signer);
		vi.spyOn(pool, 'publish').mockResolvedValue([
			{ from: 'wss://a', ok: true },
			{ from: 'wss://b', ok: false }
		]);
		expect((await publish(tpl)).acceptedBy).toEqual(['wss://a']);
	});

	it('rejects when no relay accepts', async () => {
		setSigner(signer);
		vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: false, message: 'nope' }]);
		await expect(publish(tpl)).rejects.toThrow(/nope/);
	});

	it('signs a template with the current signer', async () => {
		setSigner(signer);
		vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: true }]);
		const { event } = await publish(tpl);
		expect(verifyEvent(event)).toBe(true);
		expect(event.pubkey).toBe(await signer.getPublicKey());
	});

	it('authenticates with the signer set after pool creation', async () => {
		const spy = vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: true }]);
		setSigner(signer);
		await publish(tpl);
		const opts = spy.mock.calls[0][2] as any;
		const relay = { authenticate: vi.fn().mockResolvedValue({ ok: true }) };
		await opts.onAuthRequired({ relay });
		expect(relay.authenticate).toHaveBeenCalledWith(signer);
	});
});

describe('query', () => {
	const sk = generateSecretKey();
	const rep = (created_at: number) =>
		finalizeEvent({ kind: 30301, created_at, tags: [['d', 'b1']], content: '' }, sk);

	it('keeps newest replaceable version', async () => {
		vi.spyOn(pool, 'request').mockReturnValue(of(rep(100), rep(200)) as any);
		const res = await query({ kinds: [30301] });
		expect(res).toHaveLength(1);
		expect(res[0].created_at).toBe(200);
	});

	it('drops events with bad signatures', async () => {
		const bad = JSON.parse(JSON.stringify(finalizeEvent({ ...tpl, created_at: 300 }, sk)));
		bad.content = 'tampered';
		vi.spyOn(pool, 'request').mockReturnValue(of(bad) as any);
		expect(await query({ kinds: [1] })).toEqual([]);
	});
});

describe('sign', () => {
	it('throws without signer', async () => {
		await expect(sign(tpl)).rejects.toThrow('Nicht angemeldet');
	});
});
