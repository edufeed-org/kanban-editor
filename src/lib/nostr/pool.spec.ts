import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of, concat, throwError } from 'rxjs';
import { PrivateKeySigner } from 'applesauce-signers';
import { finalizeEvent, verifyEvent, generateSecretKey } from 'nostr-tools';
import { authOpts, hintRelays, pool, publish, query, setDefaultRelays } from './pool';
import { setSigner, sign } from './signer.svelte';
import { seal } from './sealed';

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
		const relay = { url: 'wss://a', authenticate: vi.fn().mockResolvedValue({ ok: true }) };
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

	it('keeps events received before a timeout', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(pool, 'request').mockReturnValue(
			concat(of(rep(400)), throwError(() => new Error('TimeoutError'))) as any
		);
		const res = await query({ kinds: [30301] });
		expect(res.map((e) => e.created_at)).toEqual([400]);
		expect(warn).toHaveBeenCalled();
	});

	it('resolves [] and warns when all relays fail', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(pool, 'request').mockReturnValue(throwError(() => new Error('all failed')) as any);
		expect(await query({ kinds: [1] })).toEqual([]);
		expect(warn).toHaveBeenCalled();
	});

	it('requireRelay: a request that fails without any event throws (unknown is not empty)', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(pool, 'request').mockReturnValue(throwError(() => new Error('all failed')) as any);
		await expect(query({ kinds: [1] }, { requireRelay: true })).rejects.toThrow('all failed');
		setDefaultRelays([]);
		await expect(query({ kinds: [1] }, { requireRelay: true })).rejects.toThrow();
	});

	it('requireRelay: a request that completes empty resolves []', async () => {
		vi.spyOn(pool, 'request').mockReturnValue(of() as any);
		expect(await query({ kinds: [1] }, { requireRelay: true })).toEqual([]);
	});

	it('returns kind-5 deletion events', async () => {
		const del = finalizeEvent({ kind: 5, created_at: 500, tags: [['e', 'x'.repeat(64)]], content: '' }, sk);
		vi.spyOn(pool, 'request').mockReturnValue(of(del, del) as any);
		const res = await query({ kinds: [5] });
		expect(res.map((e) => e.id)).toEqual([del.id]);
	});

	it("query drops events that don't match the filter", async () => {
		const other = generateSecretKey();
		const mine = finalizeEvent({ ...tpl, created_at: 600 }, sk);
		const foreign = finalizeEvent({ ...tpl, created_at: 601 }, other);
		vi.spyOn(pool, 'request').mockReturnValue(of(mine, foreign) as any);
		const res = await query({ kinds: [1], authors: [mine.pubkey] });
		expect(res.map((e) => e.id)).toEqual([mine.id]);
	});

	it('encrypted board: returns a decrypted copy, drops what nobody here can read', async () => {
		const key = generateSecretKey();
		setSigner(new PrivateKeySigner(key));
		const tplBoard = { kind: 30301, created_at: 100, content: '', tags: [['d', 'enc-1'], ['title', 'Geheim']] };
		const mine = finalizeEvent(await seal(tplBoard), key);
		const other = generateSecretKey();
		setSigner(new PrivateKeySigner(other));
		const foreign = finalizeEvent(await seal({ ...tplBoard, tags: [['d', 'enc-2'], ['title', 'X']] }), other);
		setSigner(new PrivateKeySigner(key));
		vi.spyOn(pool, 'request').mockReturnValue(of(mine, foreign) as any);
		const got = await query({ kinds: [30301] });
		expect(got).toHaveLength(1);
		expect(got[0].id).toBe(mine.id);
		expect(got[0].tags).toContainEqual(['title', 'Geheim']);
	});

	it('drops events with bad signatures', async () => {
		const bad = JSON.parse(JSON.stringify(finalizeEvent({ ...tpl, created_at: 300 }, sk)));
		bad.content = 'tampered';
		vi.spyOn(pool, 'request').mockReturnValue(of(bad) as any);
		expect(await query({ kinds: [1] })).toEqual([]);
	});
});

describe('authOpts', () => {
	it('authOpts declines AUTH for a relay outside defaultRelays', async () => {
		setSigner(signer);
		const relay = { url: 'wss://evil.example', authenticate: vi.fn() };
		await expect(authOpts().onAuthRequired({ relay } as any)).rejects.toThrow(/wss:\/\/evil\.example/);
		expect(relay.authenticate).not.toHaveBeenCalled();
	});

	it('authOpts authenticates a configured relay', async () => {
		setSigner(signer);
		setDefaultRelays(['wss://relay.example.org']);
		const relay = { url: 'wss://Relay.example.org/', authenticate: vi.fn().mockResolvedValue({ ok: true }) };
		await authOpts().onAuthRequired({ relay } as any);
		expect(relay.authenticate).toHaveBeenCalledWith(signer);
	});
});

describe('hintRelays', () => {
	it('keeps only wss:// (and ws://localhost) hints, deduped and capped at 5, after the defaults', () => {
		const hints = [
			'ws://evil.example',
			'https://x.example',
			'not a url',
			'wss://a',
			'wss://h1.example/',
			'wss://h1.example',
			'ws://localhost:7000',
			'wss://h2.example',
			'wss://h3.example',
			'wss://h4.example',
			'wss://h5.example'
		];
		expect(hintRelays(hints)).toEqual([
			'wss://a',
			'wss://b',
			'wss://h1.example/',
			'ws://localhost:7000/',
			'wss://h2.example/',
			'wss://h3.example/',
			'wss://h4.example/'
		]);
	});
});

describe('sign', () => {
	it('throws without signer', async () => {
		await expect(sign(tpl)).rejects.toThrow('Nicht angemeldet');
	});
});
