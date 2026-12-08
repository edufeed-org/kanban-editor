import { finalizeEvent, generateSecretKey, getEventHash, nip44, verifyEvent, type NostrEvent } from 'nostr-tools';
import { currentSigner } from './signer.svelte';

/** NIP-59 rumor: an unsigned event; the seal around it proves who wrote it. */
export type Rumor = { kind: number; created_at: number; tags: string[][]; content: string; pubkey: string };

// NIP-59: seal and wrap get a random time up to two days back, so relays can't match them to the rumor
const randomPast = () => Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 2 * 24 * 3600);

/**
 * Wraps a rumor for one recipient: seal (kind 13, signed and NIP-44 encrypted by the current signer)
 * inside a gift wrap (kind 1059, signed by a throwaway key). `outerTags` are visible on the wrap.
 */
export async function giftWrap(rumor: Omit<Rumor, 'pubkey'>, recipient: string, outerTags: string[][] = []): Promise<NostrEvent> {
	const signer = currentSigner();
	if (!signer?.nip44) throw new Error('Der Signer kann nicht verschlüsseln (NIP-44)');
	const full = { ...rumor, pubkey: await signer.getPublicKey() };
	const seal = await signer.signEvent({
		kind: 13,
		created_at: randomPast(),
		tags: [],
		content: await signer.nip44.encrypt(recipient, JSON.stringify({ ...full, id: getEventHash(full) }))
	});
	const throwaway = generateSecretKey();
	return finalizeEvent(
		{
			kind: 1059,
			created_at: randomPast(),
			tags: [['p', recipient], ...outerTags],
			content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(throwaway, recipient))
		},
		throwaway
	);
}

/** Opens a gift wrap addressed to the current signer. Returns the rumor only when its seal is validly signed by the rumor's author. */
export async function unwrap(wrap: NostrEvent): Promise<Rumor | null> {
	const signer = currentSigner();
	if (!signer?.nip44 || wrap.kind !== 1059) return null;
	try {
		const seal = JSON.parse(await signer.nip44.decrypt(wrap.pubkey, wrap.content)) as NostrEvent;
		if (seal.kind !== 13 || !verifyEvent(seal)) return null;
		const rumor = JSON.parse(await signer.nip44.decrypt(seal.pubkey, seal.content)) as Rumor;
		if (rumor.pubkey !== seal.pubkey || !Array.isArray(rumor.tags) || typeof rumor.content !== 'string') return null;
		return rumor;
	} catch {
		return null; // not for us, malformed, or the extension declined
	}
}
