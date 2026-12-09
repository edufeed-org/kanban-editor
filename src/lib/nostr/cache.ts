import type { Filter, NostrEvent } from 'nostr-tools';
import { NostrIDB } from 'nostr-idb';
import { persistEventsToCache, markFromCache } from 'applesauce-core/helpers';
import { eventStore } from './store';

// Every event the store accepts (from relays or our own publishes) is copied to IndexedDB; nostr-idb prunes the
// least recently used beyond 10 000. Only display reads opt in to it (query `cache`), never "is it on the relay" checks.
let db: NostrIDB | null = null;
try {
	if (typeof indexedDB !== 'undefined') {
		db = new NostrIDB();
		const cache = db;
		persistEventsToCache(eventStore, (events) => Promise.all(events.map((e) => cache.add(e))));
	}
} catch (error) {
	console.warn('[nostr/cache] no IndexedDB event cache:', error);
	db = null;
}

/** Cached events matching the filters, marked so they are not written back; [] without a cache. */
export async function readCache(filters: Filter[]): Promise<NostrEvent[]> {
	if (!db) return [];
	try {
		const events = (await db.query(filters)) as NostrEvent[];
		events.forEach(markFromCache);
		return events;
	} catch (error) {
		console.warn('[nostr/cache] read failed:', error);
		return [];
	}
}
