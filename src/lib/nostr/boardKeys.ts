import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';

/**
 * Keyring for shared encrypted boards: per board address every board key it has had (history stays
 * readable after a key rotation). Which key new events use is not stored here: writers take the "ek" of
 * the newest board event they can read (Board.keyId), which only the owner publishes. Stored per account,
 * so another account in the same browser can't use it. Keys arrive as NIP-59 gift wraps from the owner.
 */
export type BoardKeys = Record<string, string>; // board key pubkey hex -> secret hex
type Ring = Record<string, BoardKeys>; // board address "30301:<owner>:<d>" -> keys

const storageKey = (self: string) => `board-keys-v1:${self}`;

function load(self: string): Ring {
	if (typeof localStorage === 'undefined') return {};
	try {
		return JSON.parse(localStorage.getItem(storageKey(self)) ?? '{}') as Ring;
	} catch {
		return {};
	}
}

/** A fresh random board key pair (hex). */
export function newBoardKey(): { pk: string; sk: string } {
	const sk = generateSecretKey();
	return { pk: getPublicKey(sk), sk: bytesToHex(sk) };
}

/** Adds keys for a board; returns how many were new. Keys whose pubkey does not match their secret are skipped. */
export function addBoardKeys(self: string, address: string, keys: Record<string, string>): number {
	const ring = load(self);
	const entry = { ...ring[address] };
	let added = 0;
	for (const [pk, sk] of Object.entries(keys)) {
		if (entry[pk] || typeof sk !== 'string' || !/^[0-9a-f]{64}$/.test(sk) || getPublicKey(hexToBytes(sk)) !== pk) continue;
		entry[pk] = sk;
		added++;
	}
	if (!added) return 0;
	ring[address] = entry;
	localStorage.setItem(storageKey(self), JSON.stringify(ring));
	return added;
}

export function boardKeys(self: string, address: string): BoardKeys | undefined {
	return load(self)[address];
}

/** Secret of a board key by its pubkey, from any board in this account's keyring. */
export function secretFor(self: string, pk: string): string | undefined {
	for (const entry of Object.values(load(self))) if (entry[pk]) return entry[pk];
	return undefined;
}

/** Addresses of boards owned by someone else that this account holds keys for (shared with it). */
export function foreignBoardAddresses(self: string): string[] {
	return Object.keys(load(self)).filter((a) => a.split(':')[1] !== self);
}
