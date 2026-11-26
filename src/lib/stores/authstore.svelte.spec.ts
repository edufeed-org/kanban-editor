import { describe, it, expect, vi, beforeEach } from 'vitest';


// Mock persisted store to use a plain svelte writable so AuthStore can use get()/set()
const persistedStores = vi.hoisted(() => new Map<string, any>());
vi.mock('svelte-persisted-store', async () => {
	const { writable } = await import('svelte/store');
	return {
		// shared per key, like localStorage, so a second AuthStore sees the saved session
		persisted: (key: string, initial: any) => {
			if (!persistedStores.has(key)) persistedStores.set(key, writable(initial));
			return persistedStores.get(key);
		}
	};
});

const h = vi.hoisted(() => ({
	query: vi.fn(async (): Promise<any[]> => []),
	publish: vi.fn(async () => ({})),
	syncQueue: vi.fn(async () => {}),
	boardStore: { invalidateDemoBoardCache: vi.fn() },
	pool: { subscription: vi.fn(), publish: vi.fn() }
}));
vi.mock('$lib/nostr/pool', () => ({
	pool: h.pool,
	query: h.query,
	publish: h.publish,
	defaultRelays: () => ['wss://relay.one', 'ws://localhost:7777', 'wss://relay.two']
}));
vi.mock('$lib/stores/syncManager.svelte.js', () => ({
	getSyncManager: () => ({ syncQueue: h.syncQueue })
}));
vi.mock('$lib/stores/kanbanStore.svelte.js', () => ({ boardStore: h.boardStore }));

import { NEVER } from 'rxjs';
import { get } from 'svelte/store';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { NostrConnectSigner, Helpers } from 'applesauce-signers';
import { currentSigner, setSigner } from '$lib/nostr/signer.svelte';
import { AuthStore, NIP46_PERMISSIONS } from '$lib/stores/authStore.svelte.js';
import { EVENT_KINDS } from '$lib/utils/nostrEvents';

const kind0 = (pubkey: string, created_at: number, profile: object) => ({
	id: `id-${created_at}`,
	pubkey,
	kind: 0,
	created_at,
	tags: [],
	content: JSON.stringify(profile),
	sig: 'sig'
});

const storedSession = () => get(persistedStores.get('nostr-user-session'));

describe('AuthStore (unit)', () => {
	let store: any;

	beforeEach(() => {
		// reset globals and modules
		vi.resetModules();
		localStorage.clear();
		// ensure window.nostr removed by default
		// @ts-ignore
		delete globalThis.nostr;
		vi.restoreAllMocks();
		persistedStores.clear();
		store = new AuthStore();
		sessionStorage.clear();
		setSigner(null);
		h.query.mockReset().mockResolvedValue([]);
		h.publish.mockClear();
		h.syncQueue.mockClear();
		h.boardStore.invalidateDemoBoardCache.mockClear();
		h.pool.subscription.mockReset().mockReturnValue(NEVER);
		h.pool.publish.mockReset().mockResolvedValue([]);

	});

	it('createDemoSession sets currentUser and session', () => {
		// enable demo via localStorage config
		localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: true } }));

		store.createDemoSession();

		expect(store.currentUser).toBeTruthy();
		expect(store.getUserName()).toBe('Demo User');

		const info = store.getSessionInfo();
		expect(info.session).toBeTruthy();
		expect(info.session.signerType).toBe('demo');
	});

	it('logout clears session and currentUser', async () => {
		localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: true } }));
		store.createDemoSession();

		await store.logout();

		expect(store.currentUser).toBeNull();
		const info = store.getSessionInfo();
		expect(info.session).toBeNull();
	});

	it('loginWithNip46 throws not implemented', async () => {
		await expect(store.loginWithNip46('anything')).rejects.toThrow();
	});

	it('loginWithNsec sets a PrivateKeySigner, keeps the nsec in sessionStorage only and syncs the queue', async () => {
		const sk = generateSecretKey();
		const pk = getPublicKey(sk);
		const nsec = nip19.nsecEncode(sk);
		h.query.mockResolvedValue([kind0(pk, 1, { name: 'Nsec User' })]);

		const result = await store.loginWithNsec(nsec);

		expect(result).toEqual({ pubkey: pk, npub: nip19.npubEncode(pk), profile: { name: 'Nsec User' } });
		expect(await currentSigner()!.getPublicKey()).toBe(pk);
		expect(sessionStorage.getItem('nostr-nsec-temp')).toBe(nsec);
		expect(JSON.stringify({ ...localStorage })).not.toContain(nsec);
		expect(store.getUserName()).toBe('Nsec User');
		expect(h.syncQueue).toHaveBeenCalledTimes(1);
	});

	it('loginWithNip07 uses the extension signer and sets currentUser', async () => {
		const pk = getPublicKey(generateSecretKey());
		// @ts-ignore
		window.nostr = { getPublicKey: async () => pk, signEvent: vi.fn() };
		h.query.mockResolvedValue([kind0(pk, 1, { name: 'Nip07 User' })]);

		const result = await store.loginWithNip07();

		expect(result.pubkey).toBe(pk);
		expect(await currentSigner()!.getPublicKey()).toBe(pk);
		expect(store.getUserName()).toBe('Nip07 User');
		expect(h.syncQueue).toHaveBeenCalledTimes(1);
		// @ts-ignore
		delete window.nostr;
	});

	it('login still succeeds when the SyncManager is not initialised', async () => {
		h.syncQueue.mockImplementationOnce(() => {
			throw new Error('SyncManager not initialized!');
		});
		const result = await store.loginWithNsec(nip19.nsecEncode(generateSecretKey()));
		expect(result.pubkey).toBeTruthy();
	});

	it('restoreSession nsec from sessionStorage sets signer', async () => {
		const sk = generateSecretKey();
		const pk = getPublicKey(sk);
		await store.loginWithNsec(nip19.nsecEncode(sk));
		setSigner(null);
		h.syncQueue.mockClear();

		const restored = new AuthStore();
		await restored.restoreSession();

		expect(await currentSigner()!.getPublicKey()).toBe(pk);
		expect(restored.getPubkey()).toBe(pk);
		expect(h.syncQueue).toHaveBeenCalledTimes(1);
	});

	it('restoreSession drops an nsec session whose nsec is gone from sessionStorage', async () => {
		await store.loginWithNsec(nip19.nsecEncode(generateSecretKey()));
		sessionStorage.clear();
		setSigner(null);

		const restored = new AuthStore();
		await restored.restoreSession();

		expect(restored.currentUser).toBeNull();
		expect(currentSigner()).toBeNull();
	});

	it('restoreSession clears the signer when the NIP-07 pubkey mismatches', async () => {
		const a = getPublicKey(generateSecretKey());
		const b = getPublicKey(generateSecretKey());
		// @ts-ignore
		window.nostr = { getPublicKey: async () => a, signEvent: vi.fn() };
		await store.loginWithNip07();
		setSigner(null);
		// @ts-ignore
		window.nostr = { getPublicKey: async () => b, signEvent: vi.fn() };

		const restored = new AuthStore();
		await restored.restoreSession();

		expect(currentSigner()).toBeNull();
		expect(restored.currentUser).toBeNull();
		expect(storedSession()).toBeNull();
		// @ts-ignore
		delete window.nostr;
	});

	it('restoreSession keeps a NIP-07 session whose extension reports the stored pubkey', async () => {
		const pk = getPublicKey(generateSecretKey());
		// @ts-ignore
		window.nostr = { getPublicKey: async () => pk, signEvent: vi.fn() };
		await store.loginWithNip07();
		setSigner(null);

		const restored = new AuthStore();
		await restored.restoreSession();

		expect(restored.getPubkey()).toBe(pk);
		expect(await currentSigner()!.getPublicKey()).toBe(pk);
		// @ts-ignore
		delete window.nostr;
	});

	it('restoreSession drops an nsec session whose stored pubkey does not match the held nsec', async () => {
		await store.loginWithNsec(nip19.nsecEncode(generateSecretKey()));
		const session = store.getStoredSession();
		persistedStores.get('nostr-user-session').set({ ...session, pubkey: 'f'.repeat(64) });
		setSigner(null);

		const restored = new AuthStore();
		await restored.restoreSession();

		expect(restored.currentUser).toBeNull();
		expect(currentSigner()).toBeNull();
		expect(storedSession()).toBeNull();
		expect(sessionStorage.getItem('nostr-nsec-temp')).toBeNull();
	});

	it('a late NIP-07 extension with another key: nothing is signed and the session is dropped', async () => {
		const pk = getPublicKey(generateSecretKey());
		// @ts-ignore
		window.nostr = { getPublicKey: async () => pk, signEvent: vi.fn() };
		await store.loginWithNip07();
		setSigner(null);
		// @ts-ignore
		delete window.nostr;
		const restored = new AuthStore();
		await restored.restoreSession();
		expect(restored.getPubkey()).toBe(pk); // not blocked on the missing extension

		const signEvent = vi.fn();
		// @ts-ignore
		window.nostr = { getPublicKey: async () => getPublicKey(generateSecretKey()), signEvent };
		await expect(currentSigner()!.signEvent({ kind: 1, created_at: 0, tags: [], content: '' })).rejects.toThrow();

		expect(signEvent).not.toHaveBeenCalled();
		expect(restored.currentUser).toBeNull();
		expect(currentSigner()).toBeNull();
		expect(storedSession()).toBeNull();
		// the board UI clears like after a user logout (LeftSidebarFooter.handleLogout)
		await vi.waitFor(() => expect(h.boardStore.invalidateDemoBoardCache).toHaveBeenCalled());
		// @ts-ignore
		delete window.nostr;
	});

	it('a late NIP-07 extension with the stored key signs normally', async () => {
		const pk = getPublicKey(generateSecretKey());
		// @ts-ignore
		window.nostr = { getPublicKey: async () => pk, signEvent: vi.fn() };
		await store.loginWithNip07();
		setSigner(null);
		// @ts-ignore
		delete window.nostr;
		const restored = new AuthStore();
		await restored.restoreSession();

		// @ts-ignore
		window.nostr = { getPublicKey: async () => pk, signEvent: vi.fn() };
		expect(await currentSigner()!.getPublicKey()).toBe(pk);
		expect(restored.getPubkey()).toBe(pk);
		// @ts-ignore
		delete window.nostr;
	});

	it('restoreSession keeps the NIP-07 signer when the extension injects late', async () => {
		const pk = getPublicKey(generateSecretKey());
		// @ts-ignore
		window.nostr = { getPublicKey: async () => pk, signEvent: vi.fn() };
		await store.loginWithNip07();
		setSigner(null);
		// @ts-ignore
		delete window.nostr;

		const restored = new AuthStore();
		await restored.restoreSession();

		expect(currentSigner()).not.toBeNull();
	});

	// I2: only known signer types are restored; demo only when the config allows it
	describe('restore by signer type', () => {
		const plant = (signerType: string, pubkey: string) =>
			persistedStores.get('nostr-user-session').set({
				pubkey, npub: 'npub-x', profile: { name: 'Planted' }, signerType, lastLogin: Date.now(), expires: Date.now() + 60_000
			});
		const demoConfig = (enabled: boolean) => localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled } }));

		for (const type of ['evil', '', 'NIP07']) {
			it(`unknown signerType ${JSON.stringify(type)}: dropped, logged out, stored session cleared`, async () => {
				plant(type, 'f'.repeat(64));
				const restored = new AuthStore();
				await restored.restoreSession();
				expect(restored.currentUser).toBeNull();
				expect(storedSession()).toBeNull();
			});
		}

		it('demo with demo sessions disabled (or not configured): dropped', async () => {
			for (const configure of [() => demoConfig(false), () => localStorage.removeItem('kanban-config')]) {
				configure();
				plant('demo', 'demo-abc12345');
				const restored = new AuthStore();
				await restored.restoreSession();
				expect(restored.currentUser).toBeNull();
				expect(storedSession()).toBeNull();
			}
		});

		it('demo with demo sessions enabled: restored', async () => {
			demoConfig(true);
			plant('demo', 'demo-abc12345');
			const restored = new AuthStore();
			await restored.restoreSession();
			expect(restored.getPubkey()).toBe('demo-abc12345');
		});

		it('demo with a pubkey that is not a demo id: dropped even when enabled', async () => {
			demoConfig(true);
			plant('demo', 'f'.repeat(64));
			const restored = new AuthStore();
			await restored.restoreSession();
			expect(restored.currentUser).toBeNull();
			expect(storedSession()).toBeNull();
		});
	});

	// I3: applesauce caches the extension pubkey after the first success; the signed event itself is checked
	describe('NIP-07: an event signed by another extension account is refused', () => {
		const tpl = { kind: 1, created_at: 1, tags: [], content: 'x' };
		const extension = (pk: string, signWith: Uint8Array) => ({
			getPublicKey: async () => pk,
			signEvent: vi.fn(async (t: any) => finalizeEvent(t, signWith))
		});

		it('restored session: the account switched after the first check → throws, session ended, board UI cleared', async () => {
			const sk = generateSecretKey();
			const pk = getPublicKey(sk);
			// @ts-ignore
			window.nostr = extension(pk, sk);
			await store.loginWithNip07();
			setSigner(null);
			const restored = new AuthStore();
			await restored.restoreSession(); // pubkey checked and cached here
			h.boardStore.invalidateDemoBoardCache.mockClear();

			// @ts-ignore
			window.nostr.signEvent = vi.fn(async (t: any) => finalizeEvent(t, generateSecretKey())); // user switched accounts
			await expect(currentSigner()!.signEvent(tpl)).rejects.toThrow();

			expect(restored.currentUser).toBeNull();
			expect(currentSigner()).toBeNull();
			expect(storedSession()).toBeNull();
			await vi.waitFor(() => expect(h.boardStore.invalidateDemoBoardCache).toHaveBeenCalled()); // like a normal logout
			// @ts-ignore
			delete window.nostr;
		});

		it('fresh login: the account switched after login → throws, session ended', async () => {
			const sk = generateSecretKey();
			// @ts-ignore
			window.nostr = extension(getPublicKey(sk), sk);
			await store.loginWithNip07();
			expect((await currentSigner()!.signEvent(tpl)).pubkey).toBe(getPublicKey(sk));

			// @ts-ignore
			window.nostr.signEvent = vi.fn(async (t: any) => finalizeEvent(t, generateSecretKey()));
			await expect(currentSigner()!.signEvent(tpl)).rejects.toThrow();
			expect(store.currentUser).toBeNull();
			expect(currentSigner()).toBeNull();
			expect(storedSession()).toBeNull();
			// @ts-ignore
			delete window.nostr;
		});

		it('fresh login: getPublicKey of another account after login → refused before signing', async () => {
			const sk = generateSecretKey();
			const ext = extension(getPublicKey(sk), sk);
			// @ts-ignore
			window.nostr = ext;
			await store.loginWithNip07();
			ext.getPublicKey = async () => getPublicKey(generateSecretKey());
			(currentSigner() as any).pubkey = undefined; // drop applesauce's cache: the extension is asked again
			await expect(currentSigner()!.signEvent(tpl)).rejects.toThrow();
			expect(ext.signEvent).not.toHaveBeenCalled();
			expect(store.currentUser).toBeNull();
			// @ts-ignore
			delete window.nostr;
		});
	});

	it('logout clears the signer and the nsec', async () => {
		await store.loginWithNsec(nip19.nsecEncode(generateSecretKey()));
		await store.logout();
		expect(currentSigner()).toBeNull();
		expect(sessionStorage.getItem('nostr-nsec-temp')).toBeNull();
	});

	it('bunker login uses NostrConnectSigner.fromBunkerURI with pool', async () => {
		const pk = getPublicKey(generateSecretKey());
		const fake = { getPublicKey: vi.fn(async () => pk), signEvent: vi.fn() };
		const spy = vi.spyOn(NostrConnectSigner, 'fromBunkerURI').mockResolvedValue(fake as any);
		const uri = `bunker://${pk}?relay=wss://bunker.example&secret=s3`;

		const result = await store.loginWithNip46(uri);

		expect(spy).toHaveBeenCalledWith(uri, expect.objectContaining({ pool: h.pool }));
		expect(await currentSigner()!.getPublicKey()).toBe(pk);
		expect(result.pubkey).toBe(pk);
		expect(store.getSessionInfo().session.signerType).toBe('nip46');
		expect(h.syncQueue).toHaveBeenCalledTimes(1);
	});

	it('nostrconnect URI carries client pubkey, relays and metadata', async () => {
		const { url } = await store.generateNip46QRCode();
		const parsed = Helpers.parseNostrConnectURI(url);

		expect(parsed.client).toMatch(/^[0-9a-f]{64}$/);
		expect(parsed.relays).toEqual(['wss://relay.one', 'wss://relay.two']);
		expect(parsed.metadata?.name).toBe('Kanban Board');
		expect(parsed.metadata?.url).toBe(window.location.origin);
		expect(parsed.metadata?.permissions).toContain('sign_event:30302');
		// the signer listens on the NIP-46 relays through the shared pool
		expect(h.pool.subscription).toHaveBeenCalledWith(['wss://relay.one', 'wss://relay.two'], expect.anything());
		expect(currentSigner()).toBeNull();
	});

	it('nostrconnect approval sets the signer and the session', async () => {
		const pk = getPublicKey(generateSecretKey());
		vi.spyOn(NostrConnectSigner.prototype, 'waitForSigner').mockResolvedValue();
		vi.spyOn(NostrConnectSigner.prototype, 'getPublicKey').mockResolvedValue(pk);

		const { waitForApproval } = await store.generateNip46QRCode();
		const user = await waitForApproval();

		expect(user.pubkey).toBe(pk);
		expect(currentSigner()).toBeInstanceOf(NostrConnectSigner);
		expect(store.getSessionInfo().session.signerType).toBe('nip46');
		expect(h.syncQueue).toHaveBeenCalledTimes(1);
	});

	it('NIP46_PERMISSIONS covers every EVENT_KINDS value', () => {
		for (const kind of Object.values(EVENT_KINDS)) {
			expect(NIP46_PERMISSIONS).toContain(`sign_event:${kind}`);
		}
	});

	it('NIP46_PERMISSIONS covers every literal kind the app builds an event with', () => {
		const sources = import.meta.glob(['/src/**/*.{ts,svelte}', '!/src/**/*.{spec,test}.ts'], {
			query: '?raw',
			import: 'default',
			eager: true
		}) as Record<string, string>;
		// `kind: <n>` object literals and sharing.ts's `template(<n>, …)` helper; filters use `kinds: [...]`
		const literal = /\bkind:\s*(\d+)|\btemplate\(\s*(\d+)/g;
		const missing: string[] = [];
		for (const [file, src] of Object.entries(sources)) {
			for (const m of src.matchAll(literal)) {
				const kind = m[1] ?? m[2];
				if (!NIP46_PERMISSIONS.includes(`sign_event:${kind}`)) missing.push(`${file}: ${kind}`);
			}
		}
		expect(Object.keys(sources).length).toBeGreaterThan(50);
		expect(missing).toEqual([]);
	});

	it('superseded QR wait resolves null instead of rejecting', async () => {
		const first = await store.generateNip46QRCode();
		const waiting = first.waitForApproval();
		await store.generateNip46QRCode();
		await expect(waiting).resolves.toBeNull();
	});

	it('updateProfile publishes kind 0 for a signed-in user', async () => {
		await store.loginWithNsec(nip19.nsecEncode(generateSecretKey()));
		await store.updateProfile({ name: 'Renamed' });
		expect(h.publish).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 0, tags: [], content: JSON.stringify({ name: 'Renamed' }) })
		);
	});

	it('isDemoSessionAllowed respects config in localStorage', () => {
		localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: true } }));
		expect(store.isDemoSessionAllowed()).toBe(true);
		localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: false } }));
		expect(store.isDemoSessionAllowed()).toBe(false);
	});

	it('updateProfile updates currentUser profile and persisted session', async () => {
		// create demo session first
		localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: true } }));
		store.createDemoSession();

		await store.updateProfile({ name: 'New Name' });

		expect(store.getUserName()).toBe('New Name');
		const info = store.getSessionInfo();
		expect(info.session.profile.name).toBe('New Name');
	});

	it('verifyNip05 returns true when names match', async () => {
		// set current user with pubkey
		store.currentUser = { pubkey: 'test-pubkey' } as any;

		// return a minimal Response-like object (cast to any to satisfy TS)
		globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ names: { alice: 'test-pubkey' } }) } as any));

		const ok = await store.verifyNip05('alice@example.com');
		// our mock uses 'alice' mapping to 'test-pubkey'
		expect(ok).toBe(true);
	});

	it('getPubkey/getNpub/getUserName/getStatus return expected values', () => {
		store.currentUser = { pubkey: 'p1', npub: 'np1', profile: { name: 'Me' } } as any;
		expect(store.getPubkey()).toBe('p1');
		expect(store.getNpub()).toBe('np1');
		expect(store.getUserName()).toBe('Me');
		const status = store.getStatus();
		expect(status.user).toBe(store.currentUser);
	});

	// 🆕 AUTHOR ATTRIBUTION TESTS (Dual-Field Strategy)
	describe('getAuthorAttribution (Dual-Field Strategy)', () => {
		it('returns both pubkey and displayName when user is logged in with profile', () => {
			store.currentUser = { 
				pubkey: 'test-pubkey-123', 
				npub: 'npub-test', 
				profile: { name: 'Alice' } 
			} as any;

			const result = store.getAuthorAttribution();

			expect(result).toEqual({
				pubkey: 'test-pubkey-123',
				displayName: 'Alice'
			});
		});

		it('returns pubkey and null displayName when user has no profile name', () => {
			store.currentUser = { 
				pubkey: 'test-pubkey-456', 
				npub: 'npub-test2',
				profile: {} 
			} as any;

			const result = store.getAuthorAttribution();

			expect(result).toEqual({
				pubkey: 'test-pubkey-456',
				displayName: null
			});
		});

		it('returns pubkey and null displayName when user has no profile object', () => {
			store.currentUser = { 
				pubkey: 'test-pubkey-789', 
				npub: 'npub-test3'
			} as any;

			const result = store.getAuthorAttribution();

			expect(result).toEqual({
				pubkey: 'test-pubkey-789',
				displayName: null
			});
		});

		it('returns null pubkey and displayName when no user is logged in', () => {
			store.currentUser = null;

			const result = store.getAuthorAttribution();

			expect(result).toEqual({
				pubkey: null,
				displayName: null
			});
		});

		it('returns correct attribution for demo user', () => {
			// Setup demo session
			localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: true } }));
			store.createDemoSession();

			const result = store.getAuthorAttribution();

			// Demo user should have pubkey starting with "demo-"
			expect(result.pubkey).toMatch(/^demo-/);
			expect(result.displayName).toBe('Demo User');
		});

		it('works correctly after profile update', async () => {
			// Create demo session
			localStorage.setItem('kanban-config', JSON.stringify({ allow_demo_session: { enabled: true } }));
			store.createDemoSession();

			// Update profile
			await store.updateProfile({ name: 'Updated Name' });

			const result = store.getAuthorAttribution();

			expect(result.displayName).toBe('Updated Name');
			expect(result.pubkey).toMatch(/^demo-/);
		});

		it('maintains consistent pubkey after multiple calls', () => {
			store.currentUser = { 
				pubkey: 'consistent-pubkey', 
				npub: 'npub-consistent',
				profile: { name: 'Bob' } 
			} as any;

			const result1 = store.getAuthorAttribution();
			const result2 = store.getAuthorAttribution();
			const result3 = store.getAuthorAttribution();

			expect(result1.pubkey).toBe(result2.pubkey);
			expect(result2.pubkey).toBe(result3.pubkey);
			expect(result1.displayName).toBe(result2.displayName);
		});
	});
});

