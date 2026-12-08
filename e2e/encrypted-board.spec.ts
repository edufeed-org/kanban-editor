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
	openBoardFromSidebar,
	openEditorsDialog,
	addEditor,
	acceptInvitation,
	card
} from './test-helpers';

const LOCAL_RELAY = 'ws://localhost:7000';
const SECRETS = ['Geheimplan Alpha', 'Streng geheime Karte', 'Vertraulicher Kommentar', 'Material', 'encrypted'];

/** Raw events of `pubkey` on the local relay, as stored there (no decryption). */
async function rawEvents(pubkey: string, filter: Record<string, unknown> = { authors: [pubkey], kinds: [30301, 30302, 1111] }): Promise<NostrEvent[]> {
	const relay = await Relay.connect(LOCAL_RELAY);
	try {
		return await new Promise((resolve) => {
			const found: NostrEvent[] = [];
			const sub = relay.subscribe([filter], {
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
	await dialog.getByLabel('Verschlüsselt (nur ich und meine Editoren können es lesen)').check();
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
	// "ek" names the board key (a public key id, no content)
	expect(publicTags(30301).sort()).toEqual(['d', 'ek']);
	expect(publicTags(30302).sort()).toEqual(['a', 'd', 'ek']);
	expect(publicTags(1111).sort()).toEqual(['A', 'ek']);

	// second device: fresh browser, same key, nothing local
	const p2 = await openInNewSession(browser, owner, 'Geheimplan Alpha');
	await expect(card(p2, 'Streng geheime Karte')).toBeVisible({ timeout: 20_000 });
	await openCard(p2, 'Streng geheime Karte');
	await expect(p2.getByRole('dialog').getByText('Vertraulicher Kommentar')).toBeVisible({ timeout: 20_000 });
});

test('shared encrypted board: the editor reads and edits; after removal new changes use a key they never got', async ({ browser }) => {
	test.setTimeout(150_000);
	const SYNC = { timeout: 20_000 };
	const NAME = 'Geteiltes Geheimnis';
	const ownerId = newIdentity();
	const editorId = newIdentity();

	const owner = await (await browser.newContext()).newPage();
	await loginAs(owner, ownerId);
	await openNewBoardDialog(owner);
	const dialog = owner.getByTestId('new-board-dialog');
	await dialog.getByLabel('Titel').fill(NAME);
	await dialog.getByLabel('Verschlüsselt (nur ich und meine Editoren können es lesen)').check();
	await dialog.getByRole('button', { name: 'Board erstellen' }).click();
	await expect(boardTitle(owner)).toHaveText(NAME);
	await addCard(owner, 'Material', 'Karte vom Owner');
	await addEditor(owner, editorId);

	// the board key arrives as a gift wrap: that is the invitation
	const editor = await (await browser.newContext()).newPage();
	await loginAs(editor, editorId);
	await acceptInvitation(editor, NAME);
	await openBoardFromSidebar(editor, NAME);
	await expect(card(editor, 'Karte vom Owner')).toBeVisible(SYNC);
	await addCard(editor, 'Einstieg', 'Karte vom Editor');
	await expect(card(owner, 'Karte vom Editor')).toBeVisible(SYNC);

	// on the relay: nothing readable, neither in board data nor in the key wraps
	const wraps = await rawEvents(editorId.pubkey, { kinds: [1059], '#p': [editorId.pubkey] });
	expect(wraps.length).toBeGreaterThan(0);
	expect(wraps.every((w) => w.pubkey !== ownerId.pubkey)).toBe(true);
	const raw = JSON.stringify([...(await rawEvents(ownerId.pubkey)), ...(await rawEvents(editorId.pubkey)), ...wraps]);
	for (const secret of [NAME, 'Karte vom Owner', 'Karte vom Editor']) expect(raw, `"${secret}" readable on the relay`).not.toContain(secret);

	// owner removes the editor, then adds a card
	const share = await openEditorsDialog(owner);
	owner.once('dialog', (d) => d.accept());
	await share.getByRole('button', { name: 'Zugriff entfernen' }).click();
	await expect(owner.getByText('Editor entfernt').first()).toBeVisible();
	await share.getByRole('button', { name: 'Schließen' }).click();
	await addCard(owner, 'Material', 'Nach dem Entfernen');

	// the new card is sealed with a key the removed editor does not hold
	const editorKeys = await editor.evaluate((pk) => JSON.parse(localStorage.getItem(`board-keys-v1:${pk}`) ?? '{}'), editorId.pubkey);
	const held = new Set(Object.values(editorKeys as Record<string, Record<string, string>>).flatMap((k) => Object.keys(k)));
	let newKey = '';
	await expect
		.poll(async () => {
			const cards = (await rawEvents(ownerId.pubkey)).filter((e) => e.kind === 30302).sort((a, b) => b.created_at - a.created_at);
			newKey = cards[0]?.tags.find((t) => t[0] === 'ek')?.[1] ?? '';
			return newKey !== '' && !held.has(newKey);
		}, SYNC)
		.toBe(true);

	// and after a reload the editor does not see it
	await editor.reload();
	await editor.waitForTimeout(5_000);
	await expect(card(editor, 'Nach dem Entfernen')).toHaveCount(0);
});
