import type { ISigner } from 'applesauce-signers';
import { nip44, type EventTemplate, type NostrEvent } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';
import { currentSigner } from './signer.svelte';
import { boardKeys } from './boardKeys';

/**
 * Encrypted boards (publishState 'encrypted'): everything but the tags relays need for lookups
 * moves NIP-44 encrypted to the author's own key into `content`, like NIP-51 private list items.
 * Readers decrypt right after the event store verified the signature, so parsers and the card
 * fold see the usual tags.
 *
 * Shared boards (step 2): an event with a public ["ek", <board key pubkey>, <board address>] tag is encrypted
 * with that board key (NIP-44 conversation of the key with itself, done locally), so every member holding the
 * key reads it, whoever signed it. The key is looked up only in that board's keyring entry, and the address must
 * be the event's own board, so a key someone handed out for their board never encrypts another board's data.
 * Without "ek" the event is encrypted to its author (owner-only boards from step 1).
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

const ekTag = (tags: string[][]) => tags.find((t) => t[0] === 'ek');

/** The board an event belongs to, from its own tags (comments point at a card, so only the ek names their board). */
function ownBoard(kind: number, tags: string[][], signer: string): string | undefined {
	if (kind === 30301) return `30301:${signer}:${tags.find((t) => t[0] === 'd')?.[1] ?? ''}`;
	if (kind === 30302 || kind === 30303) return tags.find((t) => t[0] === 'a')?.[1];
	return undefined;
}

/** Secret of the event's board key, or undefined when the ek is malformed, names another board, or the key is unknown here. */
function boardSecret(self: string, kind: number, tags: string[][], signer: string): string | undefined {
	const [, pk, address] = ekTag(tags) ?? [];
	if (!pk || !address?.startsWith('30301:')) return undefined;
	const own = ownBoard(kind, tags, signer);
	if (own !== undefined && own !== address) return undefined;
	return boardKeys(self, address)?.[pk];
}
// a board key encrypts to itself: anyone holding the secret derives the same conversation key
const conversation = (sk: string, pk: string) => nip44.getConversationKey(hexToBytes(sk), pk);

/** Encrypts a board-data event (to its board key, or else to its author). Other kinds come back unchanged. Throws rather than return plaintext. */
export async function seal(template: EventTemplate): Promise<EventTemplate> {
	const base = PUBLIC_TAGS[template.kind];
	if (!base) return template;
	const signer = currentSigner();
	if (!signer?.nip44) throw new Error('Der Signer kann nicht verschlüsseln (NIP-44)');
	const ek = ekTag(template.tags)?.[1];
	const keep = ek ? [...base, 'ek'] : base;
	const plaintext = JSON.stringify({ tags: template.tags.filter((t) => !keep.includes(t[0])), content: template.content } satisfies Sealed);
	let content: string;
	if (ek) {
		const self = await me(signer);
		const sk = boardSecret(self, template.kind, template.tags, self);
		if (!sk) throw new Error('Board-Schlüssel für dieses Board fehlt in diesem Browser');
		content = nip44.encrypt(plaintext, conversation(sk, ek));
	} else {
		content = await signer.nip44.encrypt(await me(signer), plaintext);
	}
	return { ...template, tags: template.tags.filter((t) => keep.includes(t[0])), content };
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
		const ek = ekTag(event.tags)?.[1];
		let plaintext: string;
		if (ek) {
			const sk = boardSecret(self, event.kind, event.tags, event.pubkey);
			if (!sk) return null; // not a member, the key has not arrived yet, or the ek names another board
			plaintext = nip44.decrypt(event.content, conversation(sk, ek));
		} else {
			if (event.pubkey !== self) return null; // owner-only board, encrypted to its author
			plaintext = await signer.nip44!.decrypt(self, event.content);
		}
		const inner = JSON.parse(plaintext) as Sealed;
		const valid = Array.isArray(inner?.tags) && inner.tags.every((t) => Array.isArray(t) && t.every((v) => typeof v === 'string'));
		if (!valid || typeof inner.content !== 'string') return null;
		const keep = [...PUBLIC_TAGS[event.kind], 'ek'];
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
