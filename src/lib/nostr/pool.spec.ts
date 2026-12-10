import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of, concat, throwError } from 'rxjs';
import { PrivateKeySigner } from 'applesauce-signers';
import { finalizeEvent, verifyEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { authOpts, hintRelays, outboxRelays, pool, publish, query, relayList, resetRelayLists, setDefaultRelays } from './pool';
import { setSigner, sign } from './signer.svelte';
import { seal } from './sealed';

const cacheMock = vi.hoisted(() => ({ readCache: vi.fn(async (_f: any): Promise<any[]> => []) }));
vi.mock('./cache', () => cacheMock);

const signer = PrivateKeySigner.fromKey(generateSecretKey());
const tpl = { kind: 1, created_at: 100, tags: [], content: 'x' };

beforeEach(() => {
	vi.restoreAllMocks();
	setSigner(null);
	setDefaultRelays(['wss://a', 'wss://b']);
	resetRelayLists();
	vi.spyOn(pool, 'request').mockReturnValue(of() as any); // relay list lookups find nothing unless a test says so
});

const listSk = generateSecretKey();
const listPk = getPublicKey(listSk);
const relayListEvent = (sk = listSk) =>
	finalizeEvent(
		{
			kind: 10002,
			created_at: 1000,
			content: '',
			tags: [
				['r', 'wss://w1.org', 'write'],
				['r', 'wss://r1.org', 'read'],
				['r', 'wss://both.org'],
				['r', 'http://bad'],
				['r', 'ws://evil.com'],
				['r', 'wss://192.168.1.2'],
				['r', 'wss://localhost'],
				['r', 'wss://localhost.'],
				['r', 'wss://nas.local'],
				['r', 'wss://10.0.0.1.nip.io']
			]
		},
		sk
	);
/** pool.request mock: kind 10002 lookups get `lists`, everything else `other` */
const mockRequest = (lists: any[], other: any[] = []) =>
	vi
		.spyOn(pool, 'request')
		.mockImplementation((_urls: any, filters: any) =>
			(([] as any[]).concat(filters).some((f) => f.kinds?.includes(10002)) ? of(...lists) : of(...other)) as any
		);

describe('outbox', () => {
	it('relayList: read/write relays, normalized, unsafe urls dropped', async () => {
		mockRequest([relayListEvent()]);
		expect(await relayList(listPk)).toEqual({
			read: ['wss://r1.org/', 'wss://both.org/'],
			write: ['wss://w1.org/', 'wss://both.org/']
		});
	});

	it('relayList: concurrent callers share one lookup', async () => {
		const spy = mockRequest([relayListEvent()]);
		await Promise.all([relayList(listPk), relayList(listPk)]);
		expect(spy).toHaveBeenCalledTimes(1);
	});

	it('relayList: a failed lookup resolves empty lists', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(pool, 'request').mockReturnValue(throwError(() => new Error('down')) as any);
		expect(await relayList(listPk)).toEqual({ read: [], write: [] });
	});

	it('relayList: a failed lookup is not cached, the next call asks again', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(pool, 'request').mockReturnValueOnce(throwError(() => new Error('offline')) as any);
		expect(await relayList(listPk)).toEqual({ read: [], write: [] });
		mockRequest([relayListEvent()]);
		expect((await relayList(listPk)).write).toContain('wss://w1.org/');
	});

	it('gift wrap: no lookup for the one-time signing key', async () => {
		const spy = mockRequest([relayListEvent()]);
		const wrap = finalizeEvent({ kind: 1059, created_at: 1, content: 'x', tags: [['p', listPk]] }, generateSecretKey());
		expect(await outboxRelays(wrap)).toContain('wss://r1.org/');
		expect((spy.mock.calls[0][1] as any).authors).toEqual([listPk]);
	});

	it('publish fails when only an outbox relay accepts', async () => {
		setSigner(signer);
		mockRequest([relayListEvent()]);
		vi.spyOn(pool, 'publish').mockResolvedValue([
			{ from: 'wss://a', ok: false, message: 'down' },
			{ from: 'wss://r1.org/', ok: true }
		]);
		await expect(publish({ ...tpl, tags: [['p', listPk]] })).rejects.toThrow(/down/);
	});

	it('filter authors → defaults plus their write relays', async () => {
		mockRequest([relayListEvent()]);
		expect(await outboxRelays({ authors: [listPk] })).toEqual(['wss://a', 'wss://b', 'wss://w1.org/', 'wss://both.org/']);
	});

	it('filter #a address → read relays of the address owner', async () => {
		mockRequest([relayListEvent()]);
		expect(await outboxRelays({ '#a': [`30301:${listPk}:d1`] })).toEqual(['wss://a', 'wss://b', 'wss://r1.org/', 'wss://both.org/']);
	});

	it('event p tag → read relays of the tagged user', async () => {
		mockRequest([relayListEvent()]);
		const ev = finalizeEvent({ ...tpl, tags: [['p', listPk]] }, generateSecretKey());
		expect(await outboxRelays(ev)).toContain('wss://r1.org/');
	});

	it('looks up at most 10 pubkeys per call', async () => {
		const spy = mockRequest([]);
		const authors = Array.from({ length: 30 }, () => getPublicKey(generateSecretKey()));
		await outboxRelays({ authors });
		const filter = spy.mock.calls[0][1] as any;
		expect(filter.authors.length).toBeLessThanOrEqual(10);
	});

	it('adds at most 10 outbox relays to the defaults', async () => {
		const keys = Array.from({ length: 6 }, () => generateSecretKey());
		const lists = keys.map((k, i) =>
			finalizeEvent({ kind: 10002, created_at: 1, content: '', tags: [0, 1, 2].map((j) => ['r', `wss://u${i}r${j}.org`]) }, k)
		);
		mockRequest(lists);
		const urls = await outboxRelays({ authors: keys.map((k) => getPublicKey(k)) });
		expect(urls).toHaveLength(2 + 10);
	});

	it('query asks the authors write relays too', async () => {
		const spy = mockRequest([relayListEvent()]);
		await query({ kinds: [1], authors: [listPk] });
		expect(spy.mock.calls.at(-1)![0]).toContain('wss://w1.org/');
	});

	it('query with no relays sends nothing', async () => {
		const spy = mockRequest([relayListEvent()]);
		expect(await query({ kinds: [1], authors: [listPk] }, { relays: [] })).toEqual([]);
		expect(spy).not.toHaveBeenCalled();
	});

	it('publish sends to the read relays of a tagged user', async () => {
		setSigner(signer);
		mockRequest([relayListEvent()]);
		const pub = vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: true }]);
		await publish({ ...tpl, tags: [['p', listPk]] });
		expect(pub.mock.calls[0][0]).toContain('wss://r1.org/');
	});

	it('publish with no relays stays local', async () => {
		setSigner(signer);
		const spy = mockRequest([relayListEvent()]);
		vi.spyOn(pool, 'publish').mockResolvedValue([]);
		await expect(publish({ ...tpl, tags: [['p', listPk]] }, [])).rejects.toThrow();
		expect(spy).not.toHaveBeenCalled();
	});

	it("publish spreads the author's own relay list to the accepting relays, once", async () => {
		setSigner(new PrivateKeySigner(listSk));
		mockRequest([relayListEvent()]);
		const pub = vi.spyOn(pool, 'publish').mockResolvedValue([{ from: 'wss://a', ok: true }]);
		await publish({ ...tpl });
		await publish({ ...tpl, created_at: 101 });
		const spreads = pub.mock.calls.filter(([, ev]) => (ev as any).kind === 10002);
		expect(spreads).toHaveLength(1);
		expect(spreads[0][0]).toEqual(['wss://a']);
	});

	it('AUTH: own NIP-65 relay yes, someone elses no', async () => {
		const own = PrivateKeySigner.fromKey(generateSecretKey());
		const ownPk = await own.getPublicKey();
		const ownList = finalizeEvent({ kind: 10002, created_at: 1, content: '', tags: [['r', 'wss://mine.org']] }, own.key);
		mockRequest([ownList, relayListEvent()]);
		setSigner(own);
		await relayList(listPk);
		await relayList(ownPk);
		const mine = { url: 'wss://mine.org/', authenticate: vi.fn().mockResolvedValue({ ok: true }) };
		await authOpts().onAuthRequired({ relay: mine } as any);
		expect(mine.authenticate).toHaveBeenCalledWith(own);
		const theirs = { url: 'wss://r1.org/', authenticate: vi.fn() };
		await expect(authOpts().onAuthRequired({ relay: theirs } as any)).rejects.toThrow(/AUTH abgelehnt/);
		expect(theirs.authenticate).not.toHaveBeenCalled();
	});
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

	it('paginate: asks each relay for older pages until one brings nothing new', async () => {
		const evs = [500, 400, 400, 300, 200].map((t, i) => finalizeEvent({ kind: 1, created_at: t, tags: [['i', String(i)]], content: '' }, sk));
		// a relay that answers at most 3 events, newest first
		const request = vi.spyOn(pool, 'request').mockImplementation((_u: any, f: any) =>
			of(...evs.filter((e) => e.created_at <= ([f].flat()[0].until ?? Infinity)).slice(0, 3)) as any
		);
		const res = await query({ kinds: [1] }, { relays: ['wss://a'], outbox: false, paginate: true });
		expect(res.map((e) => e.created_at).sort()).toEqual([200, 300, 400, 400, 500]);
		expect(request.mock.calls.map(([, f]: any) => f[0].until)).toEqual([undefined, 400, 300, 200]);
		request.mockClear();
		expect(await query({ kinds: [1] }, { relays: ['wss://a'], outbox: false })).toHaveLength(3); // without: capped
	});

	it('keeps events received before a timeout', async () => {
		const warn = vi.spyOn(console, 'debug').mockImplementation(() => {});
		vi.spyOn(pool, 'request').mockReturnValue(
			concat(of(rep(400)), throwError(() => new Error('TimeoutError'))) as any
		);
		const res = await query({ kinds: [30301] });
		expect(res.map((e) => e.created_at)).toEqual([400]);
		expect(warn).toHaveBeenCalled();
	});

	it('resolves [] and logs (debug) when all relays fail', async () => {
		const warn = vi.spyOn(console, 'debug').mockImplementation(() => {});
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

	it("cache 'only': cached events, no relay asked; no cache option: the cache is not read", async () => {
		const request = vi.spyOn(pool, 'request').mockReturnValue(of() as any);
		cacheMock.readCache.mockResolvedValueOnce([rep(500)]);
		expect((await query({ kinds: [30301] }, { cache: 'only' })).map((e) => e.created_at)).toEqual([500]);
		expect(request).not.toHaveBeenCalled();
		await query({ kinds: [30301] });
		expect(cacheMock.readCache).toHaveBeenCalledTimes(1);
	});

	it("cache 'also': cached events count when the relays fail, a newer relay version wins", async () => {
		vi.spyOn(console, 'debug').mockImplementation(() => {});
		const csk = generateSecretKey();
		const ev = (created_at: number) => finalizeEvent({ kind: 30301, created_at, tags: [['d', 'c1']], content: '' }, csk);
		cacheMock.readCache.mockResolvedValue([ev(10)]);
		vi.spyOn(pool, 'request').mockReturnValue(throwError(() => new Error('all failed')) as any);
		expect((await query({ kinds: [30301] }, { cache: 'also', requireRelay: true })).map((e) => e.created_at)).toEqual([10]);
		vi.spyOn(pool, 'request').mockReturnValue(of(ev(20)) as any);
		expect((await query({ kinds: [30301] }, { cache: 'also' })).map((e) => e.created_at)).toEqual([20]);
		cacheMock.readCache.mockResolvedValue([]);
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
		vi.spyOn(pool, 'request').mockReturnValue(of() as any);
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
