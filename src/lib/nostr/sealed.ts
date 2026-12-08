import type { ISigner } from 'applesauce-signers';
import type { EventTemplate, NostrEvent } from 'nostr-tools';
import { currentSigner } from './signer.svelte';

/**
 * Encrypted boards (publishState 'encrypted'): everything but the tags relays need for lookups
 * moves NIP-44 encrypted to the author's own key into `content`, like NIP-51 private list items.
 * Readers decrypt right after the event store verified the signature, so parsers and the card
 * fold see the usual tags. Only the author can read (owner-only boards, step 1).
 */
const PUBLIC_TAGS: Record<number, string[]> = {
	30301: ['d'], // board
	30302: ['d', 'a'], // card: '#a' loads a board's cards
	30303: ['d', 'a'], // snapshot: '#a' loads a board's snapshots
	1111: ['A'] // comment: '#A' loads a card's comments
};

type Sealed = { tags: string[][]; content: string };

const pubkeys = new WeakMap<ISigner, Promise<string>>();
const me = (signer: ISigner) => {
	let pk = pubkeys.get(signer);
	if (!pk) pubkeys.set(signer, (pk = signer.getPublicKey()));
	return pk;
};

/** True when the current signer can encrypt; the "encrypted" option is offered only then. */
export const canSeal = (): boolean => !!currentSigner()?.nip44;

/** Encrypts a board-data event to its author. Other kinds come back unchanged. Throws rather than return plaintext. */
export async function seal(template: EventTemplate): Promise<EventTemplate> {
	const keep = PUBLIC_TAGS[template.kind];
	if (!keep) return template;
	const signer = currentSigner();
	if (!signer?.nip44) throw new Error('Der Signer kann nicht verschlüsseln (NIP-44)');
	const inner: Sealed = { tags: template.tags.filter((t) => !keep.includes(t[0])), content: template.content };
	return {
		...template,
		tags: template.tags.filter((t) => keep.includes(t[0])),
		content: await signer.nip44.encrypt(await me(signer), JSON.stringify(inner))
	};
}

// NIP-44 v2 payload: base64 whose first byte is the version 0x02 (encodes as "A" + one of g..v)
const SEALED = /^A[g-v][A-Za-z0-9+/]{130,}={0,2}$/;
// one cache per signer: after an account switch nothing decrypted by the previous account comes back
const caches = new WeakMap<ISigner, Map<string, Promise<NostrEvent | null>>>();

/**
 * Plain events come back as they are. A sealed event of the current user comes back decrypted (same id,
 * tags merged); a sealed event nobody here can read comes back null, so it never shows as an empty board.
 */
export function unseal(event: NostrEvent): Promise<NostrEvent | null> {
	if (!PUBLIC_TAGS[event.kind] || !SEALED.test(event.content)) return Promise.resolve(event);
	const signer = currentSigner();
	if (!signer?.nip44) return Promise.resolve(null);
	let cache = caches.get(signer);
	if (!cache) caches.set(signer, (cache = new Map()));
	let open = cache.get(event.id);
	if (!open) {
		open = decrypt(signer, event);
		cache.set(event.id, open);
		// a failure may be a closed extension prompt: allow a later retry
		open.then((e) => e ?? cache.delete(event.id));
	}
	return open;
}

async function decrypt(signer: ISigner, event: NostrEvent): Promise<NostrEvent | null> {
	try {
		const self = await me(signer);
		if (event.pubkey !== self) return null; // step 1: owner-only, encrypted to the author
		const inner = JSON.parse(await signer.nip44!.decrypt(self, event.content)) as Sealed;
		const valid = Array.isArray(inner?.tags) && inner.tags.every((t) => Array.isArray(t) && t.every((v) => typeof v === 'string'));
		if (!valid || typeof inner.content !== 'string') return null;
		const keep = PUBLIC_TAGS[event.kind];
		return { ...event, tags: [...event.tags, ...inner.tags.filter((t) => !keep.includes(t[0]))], content: inner.content };
	} catch (error) {
		console.warn('[sealed] cannot decrypt', event.id, error);
		return null;
	}
}

/** Decrypts a batch and drops what cannot be read. */
export async function unsealAll(events: NostrEvent[]): Promise<NostrEvent[]> {
	return (await Promise.all(events.map(unseal))).filter((e): e is NostrEvent => !!e);
}
