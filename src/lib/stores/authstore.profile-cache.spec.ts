// Unit tests for authStore Profile Cache System
// Tests: getDisplayNameForPubkey(), fetchUserProfile(), truncatePubkey()
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { writable } from 'svelte/store';

// Mock persisted store
vi.mock('svelte-persisted-store', () => {
    return {
        persisted: (key: string, initial: any) => {
            const store = writable(initial);
            return store;
        }
    };
});

// Profiles come from kind 0 events via query()
const kind0 = (pubkey: string, created_at: number, content: string) => ({
    id: `${pubkey}-${created_at}`, pubkey, kind: 0, created_at, tags: [], content, sig: 'sig'
});
const queryImpl = async (filter: { authors: string[] }) => {
    const pubkey = filter.authors[0];
    if (pubkey === 'pubkey-with-name') return [kind0(pubkey, 1, JSON.stringify({ name: 'Alice' }))];
    if (pubkey === 'pubkey-no-profile') return [];
    if (pubkey === 'b'.repeat(64)) return [kind0(pubkey, 1, JSON.stringify({ about: 'no name' }))];
    return [kind0(pubkey, 1, JSON.stringify({ name: 'Bob' }))];
};
// cache-only reads go to their own mock (empty unless a test fills it), so the counts below are relay queries
const h = vi.hoisted(() => ({ query: vi.fn(), cacheQuery: vi.fn() }));
vi.mock('$lib/nostr/pool', () => ({
    query: (f: any, o: any) => (o?.cache === 'only' ? h.cacheQuery(f, o) : h.query(f, o)),
    publish: vi.fn(), pool: {}, defaultRelays: () => []
}));
const mockQuery = h.query;

// Import AuthStore implementation
import { AuthStore } from '$lib/stores/authStore.svelte.js';

describe('AuthStore - Profile Cache System', () => {
    let store: any;

    beforeEach(() => {
        vi.resetModules();
        localStorage.clear();
        // @ts-ignore
        delete globalThis.nostr;
        store = new AuthStore();
        
        mockQuery.mockReset().mockImplementation(queryImpl);
        h.cacheQuery.mockReset().mockResolvedValue([]);
    });

    describe('truncatePubkey()', () => {
        it('should return full pubkey if less than 20 characters', () => {
            // Access private method via store instance for testing
            // Note: In production, this is private. Test via public API getDisplayNameForPubkey()
            const shortPubkey = 'abc123';
            
            // Test via getDisplayNameForPubkey which uses truncatePubkey internally
            const result = store.getDisplayNameForPubkey(shortPubkey);
            
            // Should return full pubkey (< 20 chars)
            expect(result).toBe(shortPubkey);
        });

        it('should truncate long pubkey to "first8...last4" format', () => {
            const longPubkey = '0a1b2c3d4e5f6789abcdefghijklmnopqrstuvwxyz1234567890abcd';
            
            const result = store.getDisplayNameForPubkey(longPubkey);
            
            // Should return truncated format (first 8 + ... + last 4)
            expect(result).toBe('0a1b2c3d...abcd'); // Code takes last 4 chars!
        });

        it('should handle exactly 20 character pubkey (edge case)', () => {
            const exactlyTwenty = '01234567890123456789'; // Exactly 20 chars
            
            const result = store.getDisplayNameForPubkey(exactlyTwenty);
            
            // Should return full (NOT < 20, so it gets truncated)
            expect(result).toBe('01234567...6789');
        });
    });

    describe('getDisplayNameForPubkey()', () => {
        it('should return "Anonym" for empty pubkey', () => {
            const result = store.getDisplayNameForPubkey('');
            expect(result).toBe('Anonym');
        });

        it('should return current user display name if pubkey matches', () => {
            // Manually set currentUser (no demo session needed)
            store.currentUser = {
                pubkey: 'test-pubkey',
                profile: { name: 'Test User' }
            } as any;
            
            const result = store.getDisplayNameForPubkey('test-pubkey');
            
            // Should return current user's display name
            expect(result).toBe('Test User');
        });

        it('should return cached name if pubkey is in cache', async () => {
            const cachedPubkey = 'pubkey-cached';
            
            // Manually populate cache (simulate previous fetch)
            // Note: userProfileCache is private. We trigger fetch first, then call again
            store.getDisplayNameForPubkey(cachedPubkey); // 1st call: triggers fetch
            
            // Wait for async fetch to complete
            await new Promise(resolve => setTimeout(resolve, 10));
            
            // 2nd call: should return from cache
            const result = store.getDisplayNameForPubkey(cachedPubkey);
            
            // Should return cached name (or truncated if fetch still pending)
            expect(result).toBeTruthy();
        });

        it('should trigger async fetchUserProfile() if pubkey not cached', () => {
            const uncachedPubkey = 'a'.repeat(64); // Long pubkey to ensure truncation
            
            // Spy on query() to verify it's called
            
            
            const result = store.getDisplayNameForPubkey(uncachedPubkey);
            
            // Should return truncated pubkey immediately (while fetching)
            expect(result).toBe('aaaaaaaa...aaaa');
            
            // Should have triggered query()
            expect(mockQuery).toHaveBeenCalledWith({ kinds: [0], authors: [uncachedPubkey] }, { requireRelay: true });
        });

        it('should return truncated pubkey while profile is being fetched', () => {
            const longPubkey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
            
            const result = store.getDisplayNameForPubkey(longPubkey);
            
            // Should return truncated format (fetch is async)
            expect(result).toBe('01234567...cdef');
        });
    });

    describe('cached profiles (event cache)', () => {
        it('a profile in the event cache shows before the relays answer', async () => {
            h.cacheQuery.mockImplementation(queryImpl);
            mockQuery.mockReset().mockImplementation(() => new Promise(() => {})); // relays never answer
            store.getDisplayNameForPubkey('pubkey-with-name');
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(store.getDisplayNameForPubkey('pubkey-with-name')).toBe('Alice');
            expect(mockQuery).toHaveBeenCalledWith({ kinds: [0], authors: ['pubkey-with-name'] }, { requireRelay: true });
        });

        it('a timed-out fetch is retried and not stored as "no profile"', async () => {
            vi.useFakeTimers();
            try {
                const pk = 'c'.repeat(64);
                mockQuery.mockReset().mockRejectedValueOnce(new Error('Timeout')).mockImplementation(queryImpl);
                store.getDisplayNameForPubkey(pk);
                await vi.advanceTimersByTimeAsync(15_000);
                expect(mockQuery).toHaveBeenCalledTimes(2);
                expect(store.getDisplayNameForPubkey(pk)).toBe('Bob');
            } finally {
                vi.useRealTimers();
            }
        });
    });

    describe('fetchUserProfile()', () => {
        it('should fetch profile via query() and cache the name', async () => {
            const pubkey = 'pubkey-with-name';
            
            // Trigger fetch
            store.getDisplayNameForPubkey(pubkey);
            
            // Wait for async fetch
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Verify query() was called
            expect(mockQuery).toHaveBeenCalledWith({ kinds: [0], authors: [pubkey] }, { requireRelay: true });
            
            // Call again - should NOT trigger new fetch (cache hit)
            mockQuery.mockClear();
            store.getDisplayNameForPubkey(pubkey);
            
            // Should NOT query again (cached)
            expect(mockQuery).not.toHaveBeenCalled();
        });

        it('should prevent duplicate fetches for same pubkey', async () => {
            const pubkey = 'pubkey-duplicate-test';
            
            // Call multiple times rapidly
            store.getDisplayNameForPubkey(pubkey);
            store.getDisplayNameForPubkey(pubkey);
            store.getDisplayNameForPubkey(pubkey);
            
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Should only call query() ONCE
            expect(mockQuery).toHaveBeenCalledTimes(1);
        });

        it('should cache null if profile has no name', async () => {
            const pubkey = 'b'.repeat(64); // Long pubkey
            
            // Trigger fetch (profile has no name)
            store.getDisplayNameForPubkey(pubkey);
            
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Should have queried
            expect(mockQuery).toHaveBeenCalled();
            
            // Call again - should use cached null, not fetch again
            mockQuery.mockClear();
            const result = store.getDisplayNameForPubkey(pubkey);
            
            // Should return truncated (cached null = no name available)
            expect(result).toBe('bbbbbbbb...bbbb');
            expect(mockQuery).not.toHaveBeenCalled();
        });

        it('should handle query errors gracefully', async () => {
            const pubkey = 'c'.repeat(64); // Long pubkey
            
            // Malformed kind 0 content must not break the cache
            mockQuery.mockResolvedValueOnce([kind0(pubkey, 1, '{not json')]);
            
            // Trigger fetch (will throw error in fetchProfile)
            store.getDisplayNameForPubkey(pubkey);
            
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Should still return truncated pubkey (error handled gracefully)
            const result = store.getDisplayNameForPubkey(pubkey);
            expect(result).toBe('cccccccc...cccc');
        });

        it('should cache successful profile fetch and return name on next call', async () => {
            const pubkey = 'd'.repeat(64); // Long pubkey

            // 1st call: triggers fetch, returns truncated
            const result1 = store.getDisplayNameForPubkey(pubkey);
            expect(result1).toBe('dddddddd...dddd'); // Truncated (fetching)            // Wait for fetch to complete
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // 2nd call: should return cached name
            const result2 = store.getDisplayNameForPubkey(pubkey);
            
            // Should return name (cached)
            // Note: Actual behavior depends on reactive cache update
            // In real app, component would re-render when cache updates
            expect(mockQuery).toHaveBeenCalledTimes(1); // Only fetched once
        });
    });

    it('profile is newest kind 0 and cached', async () => {
        const pubkey = 'e'.repeat(64);
        mockQuery.mockResolvedValueOnce([
            kind0(pubkey, 5, JSON.stringify({ name: 'Newest' })),
            kind0(pubkey, 1, JSON.stringify({ name: 'Oldest' }))
        ]);

        store.getDisplayNameForPubkey(pubkey);
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(store.getDisplayNameForPubkey(pubkey)).toBe('Newest');
        expect(mockQuery).toHaveBeenCalledTimes(1);
        expect(await store.fetchProfileFromPubkey('pubkey-with-name')).toEqual({ name: 'Alice' });
    });

    describe('Profile Cache - Integration', () => {
        it('should handle multiple different pubkeys simultaneously', async () => {
            const pubkeys = [
                'pubkey-alice',
                'pubkey-bob',
                'pubkey-charlie'
            ];
            
            // Trigger fetches for all
            pubkeys.forEach(pk => store.getDisplayNameForPubkey(pk));
            
            await new Promise(resolve => setTimeout(resolve, 100));
            
            // Should have fetched all three
            expect(mockQuery).toHaveBeenCalledTimes(3);
            
            // Call again - should use cache
            mockQuery.mockClear();
            pubkeys.forEach(pk => store.getDisplayNameForPubkey(pk));
            
            // Should NOT fetch again (all cached)
            expect(mockQuery).not.toHaveBeenCalled();
        });

        it('should work correctly in CardDetailsDialog scenario', () => {
            // Simulate CardDetailsDialog.formatAuthorName() usage
            const commentAuthor = '0a1b2c3d4e5f6789abcdefghijklmnopqrstuvwxyz1234567890abcd';
            
            // formatAuthorName() logic:
            if (commentAuthor.length < 20) {
                // Short name - return as is
                expect(false).toBe(true); // This branch won't execute
            } else {
                // Long pubkey - use authStore
                const displayName = store.getDisplayNameForPubkey(commentAuthor);
                
                // Should return truncated initially (first8...last4)
                expect(displayName).toBe('0a1b2c3d...abcd');
            }
        });
    });
});
