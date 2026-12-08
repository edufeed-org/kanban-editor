import type { EventTemplate } from 'nostr-tools';
import type { Board } from '$lib/classes/BoardModel.js';
import { addBoardKeys, boardKeys } from '$lib/nostr/boardKeys';
import { giftWrap, unwrap } from '$lib/nostr/giftWrap';
import { publish, query } from '$lib/nostr/pool';
import { settingsStore } from '../settingsStore.svelte.js';

/** Rumor kind inside the gift wrap that carries a board's keys; never published unwrapped. */
export const BOARD_KEYS_RUMOR = 30305;
/**
 * Visible marker on the wrap, so a client opens only board-key wraps and not the user's NIP-17 messages
 * (each open costs two signer decryptions, prompts with some extensions). Multi-letter: relays don't index
 * it, so nobody can query who received board keys; a relay holding the wrap sees that it is one.
 */
const MARKER = 'kanban-board-key';

const doneKey = (self: string) => `board-key-wraps-v1:${self}`;

/** Sends every key of a board to each recipient as a gift wrap. Returns the recipients it failed for. */
export async function shareBoardKeys(self: string, address: string, recipients: string[]): Promise<string[]> {
	const keys = boardKeys(self, address);
	if (!keys) throw new Error('Keine Board-Schlüssel für dieses Board in diesem Browser');
	const failed: string[] = [];
	for (const recipient of new Set(recipients)) {
		try {
			const rumor = { kind: BOARD_KEYS_RUMOR, created_at: Math.floor(Date.now() / 1000), tags: [['a', address]], content: JSON.stringify({ keys }) };
			await publish(await giftWrap(rumor, recipient, [[MARKER]]), settingsStore.settings.relaysPublic);
		} catch (error) {
			console.warn('[boardKeys] key delivery failed for', recipient, error);
			failed.push(recipient);
		}
	}
	return failed;
}

/** Collects board keys sent to this account. Returns how many keys were new. */
export async function syncBoardKeys(self: string): Promise<number> {
	let done: Set<string>;
	try {
		done = new Set(JSON.parse(localStorage.getItem(doneKey(self)) ?? '[]'));
	} catch {
		done = new Set();
	}
	// shortcut: fetches every board-key wrap each time (relays cap replies); page with `until` once accounts hold hundreds
	const wraps = await query({ kinds: [1059], '#p': [self] });
	let added = 0;
	for (const wrap of wraps) {
		if (done.has(wrap.id) || !wrap.tags.some((t) => t[0] === MARKER)) continue;
		const rumor = await unwrap(wrap);
		if (!rumor) continue; // maybe a declined extension prompt: try again next time
		done.add(wrap.id);
		const address = rumor.tags.find((t) => t[0] === 'a')?.[1] ?? '';
		// only the board's owner hands out its keys
		if (rumor.kind !== BOARD_KEYS_RUMOR || address.split(':')[1] !== rumor.pubkey) continue;
		try {
			const { keys } = JSON.parse(rumor.content) as { keys: Record<string, string> };
			if (keys && typeof keys === 'object') added += addBoardKeys(self, address, keys);
		} catch {
			/* malformed: skip */
		}
	}
	localStorage.setItem(doneKey(self), JSON.stringify([...done]));
	return added;
}

/** Marks an event of a shared encrypted board with the board's current key; seal() then encrypts with it. */
export function withBoardKey<T extends EventTemplate>(event: T, board: Pick<Board, 'publishState' | 'keyId' | 'author' | 'id'>): T {
	if (board.publishState !== 'encrypted' || !board.keyId) return event;
	return { ...event, tags: [...event.tags.filter((t) => t[0] !== 'ek'), ['ek', board.keyId, `30301:${board.author}:${board.id}`]] };
}
