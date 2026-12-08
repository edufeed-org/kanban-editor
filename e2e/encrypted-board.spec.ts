import { Relay, nip19, type NostrEvent } from 'nostr-tools';
import {
	test,
	expect,
	newIdentity,
	loginAs,
	openNewBoardDialog,
	boardTitle,
	addCard,
	openCard,
	addComment,
	closeCardDialog,
	openInNewSession,
	card
} from './test-helpers';

const LOCAL_RELAY = 'ws://localhost:7000';
const SECRETS = ['Geheimplan Alpha', 'Streng geheime Karte', 'Vertraulicher Kommentar', 'Material', 'encrypted'];

/** Raw events of `pubkey` on the local relay, as stored there (no decryption). */
async function rawEvents(pubkey: string): Promise<NostrEvent[]> {
	const relay = await Relay.connect(LOCAL_RELAY);
	try {
		return await new Promise((resolve) => {
			const found: NostrEvent[] = [];
			const sub = relay.subscribe([{ authors: [pubkey], kinds: [30301, 30302, 1111] }], {
				onevent: (e) => found.push(e),
				oneose: () => {
					sub.close();
					resolve(found);
				}
			});
		});
	} finally {
		relay.close();
	}
}

test('encrypted board: the relay sees no content, a second device of the owner reads it', async ({ page, browser }) => {
	const owner = newIdentity();
	await loginAs(page, owner);

	await openNewBoardDialog(page);
	const dialog = page.getByTestId('new-board-dialog');
	await dialog.getByLabel('Titel').fill('Geheimplan Alpha');
	await dialog.getByLabel('Verschlüsselt (nur ich kann es lesen)').check();
	await dialog.getByRole('button', { name: 'Board erstellen' }).click();
	await expect(boardTitle(page)).toHaveText('Geheimplan Alpha');
	const naddr = page.url().match(/naddr1[a-z0-9]+/)![0];
	const boardId = (nip19.decode(naddr).data as { identifier: string }).identifier;

	await addCard(page, 'Material', 'Streng geheime Karte');
	await openCard(page, 'Streng geheime Karte');
	await addComment(page, 'Vertraulicher Kommentar');
	await closeCardDialog(page);

	// only this board's events: a new account also gets an ordinary starter board ("Mein erstes Board")
	const ours = async () =>
		(await rawEvents(owner.pubkey)).filter(
			(e) => e.kind === 1111 || e.tags.some((t) => (t[0] === 'd' && t[1] === boardId) || (t[0] === 'a' && t[1].endsWith(`:${boardId}`)))
		);
	// wait until board, card and comment are on the relay
	await expect.poll(async () => new Set((await ours()).map((e) => e.kind)).size, { timeout: 20_000 }).toBe(3);

	const events = await ours();
	const raw = JSON.stringify(events);
	for (const secret of SECRETS) expect(raw, `"${secret}" readable on the relay`).not.toContain(secret);
	const publicTags = (kind: number) => [...new Set(events.filter((e) => e.kind === kind).flatMap((e) => e.tags.map((t) => t[0])))];
	expect(publicTags(30301)).toEqual(['d']);
	expect(publicTags(30302).sort()).toEqual(['a', 'd']);
	expect(publicTags(1111)).toEqual(['A']);

	// second device: fresh browser, same key, nothing local
	const p2 = await openInNewSession(browser, owner, 'Geheimplan Alpha');
	await expect(card(p2, 'Streng geheime Karte')).toBeVisible({ timeout: 20_000 });
	await openCard(p2, 'Streng geheime Karte');
	await expect(p2.getByRole('dialog').getByText('Vertraulicher Kommentar')).toBeVisible({ timeout: 20_000 });
});
