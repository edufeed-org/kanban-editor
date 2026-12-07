import { test, expect } from './test-helpers';
import type { Browser, Page } from '@playwright/test';
import {
    newIdentity,
    loginAs,
    createBoard,
    addEditor,
    openEditorsDialog,
    openBoardFromSidebar,
    openInNewSession,
    acceptInvitation,
    addCard,
    openCard,
    closeCardDialog,
    addComment,
    deleteCard,
    moveCard,
    column,
    card,
    boardTitle,
    type Identity,
} from './test-helpers';

// Data from another user arrives over the local relay; a publish may also be deferred by up to ~1 s
// (one publish per address per second), so cross-user assertions get a longer timeout.
const SYNC = { timeout: 20_000 };

async function userPage(browser: Browser, id: Identity): Promise<Page> {
    const page = await (await browser.newContext()).newPage();
    await loginAs(page, id);
    return page;
}

/** Owner creates a board named `name` with editor(s) added; each editor opens it from their sidebar. */
async function sharedBoard(browser: Browser, name: string, editorCount = 1) {
    const ownerId = newIdentity();
    const editorIds = Array.from({ length: editorCount }, () => newIdentity());
    const owner = await userPage(browser, ownerId);
    await createBoard(owner, name);
    for (const e of editorIds) await addEditor(owner, e);
    const editors: Page[] = [];
    for (const e of editorIds) {
        const page = await userPage(browser, e);
        await acceptInvitation(page, name);
        await openBoardFromSidebar(page, name);
        editors.push(page);
    }
    return { owner, editors, ownerId, editorIds };
}

function uniqueName(prefix: string) {
    return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

test.describe('Board Sharing - Permission System', () => {
    test.describe.configure({ timeout: 90_000 });

    test('Owner lädt Editor ein; Editor erstellt und bearbeitet Karten, darf das Board nicht löschen', async ({ browser }) => {
        const name = uniqueName('Shared');
        const { owner, editors: [editor] } = await sharedBoard(browser, name);

        await addCard(editor, 'Material', 'Editor Karte');
        await openCard(editor, 'Editor Karte');
        const title = editor.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await title.fill('Editor Karte bearbeitet');
        await title.press('Enter');
        await closeCardDialog(editor);
        await expect(card(column(editor, 'Material'), 'Editor Karte bearbeitet')).toBeVisible();

        // The owner sees the editor's card
        await expect(card(column(owner, 'Material'), 'Editor Karte bearbeitet')).toBeVisible(SYNC);

        // The editor can only leave the shared board, not delete it
        const entry = editor.getByTestId('board-list-item').filter({ hasText: name });
        await expect(entry.getByRole('button', { name: 'Board verlassen' })).toBeVisible();
        await expect(entry.getByRole('button', { name: 'Board löschen' })).toHaveCount(0);
    });

    test('Editor sieht keine Spalten-Steuerung und kann keine Spalte anlegen; Owner schon', async ({ browser }) => {
        const { owner, editors: [editor] } = await sharedBoard(browser, uniqueName('Columns'));

        await expect(owner.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first()).toBeVisible();
        await expect(column(owner, 'Material').getByRole('button', { name: 'Spalte verschieben' })).toBeVisible();

        await expect(column(editor, 'Material')).toBeVisible();
        await expect(editor.getByRole('button', { name: 'Neue Spalte hinzufügen' })).toHaveCount(0);
        await expect(editor.getByRole('button', { name: 'Spalte verschieben' })).toHaveCount(0);
        const nameButton = (page: Page) => column(page, 'Material').getByRole('button', { name: 'Material', exact: true });
        await expect(nameButton(editor)).toBeDisabled();
        await expect(nameButton(owner)).toBeEnabled();
        await expect(nameButton(owner)).toHaveAttribute('title', 'Klicken zum Bearbeiten');
        // the list zones own only list items: other children (add-column buttons) are role="none"
        const strayChildren = await owner.locator('[role="list"]').evaluateAll((lists) =>
            lists.flatMap((l) => [...l.children].filter((c) => !['listitem', 'none'].includes(c.getAttribute('role') ?? '')).map((c) => c.className)));
        expect(strayChildren).toEqual([]);
        await column(editor, 'Material').getByRole('button', { name: /Spalten-Optionen/ }).click();
        await expect(editor.getByText('Link hinzufügen')).toBeVisible();
        await expect(editor.getByText('Spalte umbenennen')).toHaveCount(0);
        await expect(editor.getByRole('button', { name: 'Spalte löschen' })).toHaveCount(0);

        // The owner can add one
        await owner.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first().click();
        await expect(column(owner, 'Neue Spalte')).toBeVisible();
    });

    test('Viewer kann NUR lesen, nicht bearbeiten', async ({ browser }) => {
        const owner = await userPage(browser, newIdentity());
        const url = await createBoard(owner, uniqueName('View-Only'));
        await addCard(owner, 'Material', 'Nur lesen');
        // Viewers load the board from the relay: it must be published
        await openEditorsDialog(owner);
        await owner.getByTestId('share-dialog').getByRole('button', { name: 'Schließen' }).click();

        const viewer = await userPage(browser, newIdentity());
        await viewer.goto(url);
        await expect(card(column(viewer, 'Material'), 'Nur lesen')).toBeVisible(SYNC);

        await expect(viewer.getByTestId('add-card-button')).toHaveCount(0);
        await expect(viewer.getByRole('button', { name: 'Neue Spalte hinzufügen' })).toHaveCount(0);
        await expect(viewer.getByRole('button', { name: 'Karte ziehen' })).toHaveCount(0);
        await expect(viewer.locator('header').getByTitle('Klicken zum Bearbeiten')).toHaveCount(0);

        await card(viewer, 'Nur lesen').click();
        const dialog = viewer.getByRole('dialog');
        await expect(dialog.getByPlaceholder('Kartentitel eingeben...')).toBeDisabled();
        await expect(dialog.getByRole('button', { name: 'Karte löschen' })).toHaveCount(0);
    });

    test('Geteiltes Board erscheint als Einladung; Annehmen übersteht Reload und gilt auf einem zweiten Gerät', async ({ browser }) => {
        const name = uniqueName('Invite');
        const owner = await userPage(browser, newIdentity());
        await createBoard(owner, name);
        const editorId = newIdentity();
        await addEditor(owner, editorId);

        const editor = await userPage(browser, editorId);
        const list = editor.getByRole('complementary');
        await expect(editor.getByTestId('board-invitation').filter({ hasText: name })).toBeVisible(SYNC);
        // Not in the board list until accepted
        await expect(editor.getByTestId('board-list-item').filter({ hasText: name })).toHaveCount(0);

        await acceptInvitation(editor, name);
        await editor.reload();
        await expect(list.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible(SYNC);
        await expect(editor.getByTestId('board-invitation').filter({ hasText: name })).toHaveCount(0);

        // Second device (empty localStorage): the accepted-boards list on the relay skips the invitation
        const other = await openInNewSession(browser, editorId, name);
        await expect(other.getByTestId('board-invitation').filter({ hasText: name })).toHaveCount(0);
    });

    test('Abgelehnte Einladung bleibt nach Reload weg', async ({ browser }) => {
        const name = uniqueName('Decline');
        const owner = await userPage(browser, newIdentity());
        await createBoard(owner, name);
        const editorId = newIdentity();
        await addEditor(owner, editorId);

        const editor = await userPage(browser, editorId);
        const invite = editor.getByTestId('board-invitation').filter({ hasText: name });
        await expect(invite).toBeVisible(SYNC);
        await invite.getByRole('button', { name: `Einladung zu ${name} ablehnen` }).click();
        await expect(invite).toHaveCount(0);

        await editor.reload();
        await expect(editor.getByRole('complementary').getByRole('button', { name: /^Neues Board/ })).toBeVisible();
        // give the relay time to deliver the share again
        await editor.waitForTimeout(5_000);
        await expect(invite).toHaveCount(0);
        await expect(editor.getByTestId('board-list-item').filter({ hasText: name })).toHaveCount(0);
    });

    test('Demo-Board erlaubt alle Operationen für anonyme Benutzer', async ({ page }) => {
        await page.goto('/cardsboard');
        await expect(page.getByTestId('login-button').first()).toBeVisible();
        await expect(boardTitle(page)).toHaveText('🎯 Demo-Board - Testen Sie die App!');

        await addCard(page, '📋 Zu erledigen', 'Anonyme Karte');
        await openCard(page, 'Anonyme Karte');
        const title = page.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await title.fill('Anonyme Karte bearbeitet');
        await title.press('Enter');
        await closeCardDialog(page);
        await expect(card(page, 'Anonyme Karte bearbeitet')).toBeVisible();
    });
});

test.describe('Board Sharing - Multi-User Collaboration', () => {
    test.describe.configure({ timeout: 90_000 });

    test('Concurrent Editing: Zwei Editoren bearbeiten gleichzeitig', async ({ browser }) => {
        const { owner, editors: [e1, e2] } = await sharedBoard(browser, uniqueName('Collab'), 2);

        // Both create a card at the same moment, each in its own column. Titles stay at the default
        // "Neue Karte"; typing while a remote change arrives is covered by the open-dialog test below.
        await Promise.all([
            column(e1, 'Material').getByTestId('add-card-button').click(),
            column(e2, 'Einstieg').getByTestId('add-card-button').click(),
        ]);
        await Promise.all([closeCardDialog(e1), closeCardDialog(e2)]);

        for (const page of [e1, e2, owner]) {
            await expect(card(column(page, 'Material'), 'Neue Karte')).toBeVisible(SYNC);
            await expect(card(column(page, 'Einstieg'), 'Neue Karte')).toBeVisible(SYNC);
        }
    });

    test('Offener Karten-Dialog behält ungespeicherten Titel, wenn eine fremde Änderung eintrifft', async ({ browser }) => {
        const { owner, editors: [editor] } = await sharedBoard(browser, uniqueName('Typing'));
        await addCard(owner, 'Material', 'Alt');
        await expect(card(editor, 'Alt')).toBeVisible(SYNC);

        await openCard(owner, 'Alt');
        const input = owner.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await input.fill('Ungespeichert');
        await addCard(editor, 'Einstieg', 'Von Editor');
        await expect(card(owner, 'Von Editor')).toBeAttached(SYNC);
        await expect(input).toHaveValue('Ungespeichert');
        await input.press('Enter');
        await expect(card(editor, 'Ungespeichert')).toBeVisible(SYNC);

        // A field the owner has not changed since (saved) still follows a remote edit while the dialog stays open
        await openCard(editor, 'Ungespeichert');
        const editorTitle = editor.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await editorTitle.fill('Vom Editor umbenannt');
        await editorTitle.press('Enter');
        await expect(input).toHaveValue('Vom Editor umbenannt', SYNC);
    });

    test('Editor bearbeitet/verschiebt Karte, Owner sieht es; Owner bearbeitet sie, Editor sieht Owner-Version', async ({ browser }) => {
        const { owner, editors: [editor] } = await sharedBoard(browser, uniqueName('Edit'));
        await addCard(owner, 'Material', 'Gemeinsam');
        await expect(card(column(editor, 'Material'), 'Gemeinsam')).toBeVisible(SYNC);

        await openCard(editor, 'Gemeinsam');
        const editorTitle = editor.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await editorTitle.fill('Gemeinsam (Editor)');
        await editorTitle.press('Enter');
        await closeCardDialog(editor);
        await moveCard(editor, 'Gemeinsam (Editor)', 'ArrowRight');
        await expect(card(column(editor, 'Einstieg'), 'Gemeinsam (Editor)')).toBeVisible();

        await expect(card(column(owner, 'Einstieg'), 'Gemeinsam (Editor)')).toBeVisible(SYNC);

        await openCard(owner, 'Gemeinsam (Editor)');
        const ownerTitle = owner.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await ownerTitle.fill('Gemeinsam (Owner)');
        await ownerTitle.press('Enter');
        await closeCardDialog(owner);

        await expect(card(column(editor, 'Einstieg'), 'Gemeinsam (Owner)')).toBeVisible(SYNC);
        await expect(card(editor, 'Gemeinsam (Editor)')).toHaveCount(0);
    });

    test('Owner benennt Spalte um: Karten liegen nach Reload und beim Editor in der umbenannten Spalte', async ({ browser }) => {
        const { owner, editors: [editor] } = await sharedBoard(browser, uniqueName('Rename'));
        await addCard(owner, 'Einstieg', 'Wandert mit');
        await expect(card(column(editor, 'Einstieg'), 'Wandert mit')).toBeVisible(SYNC);

        await column(owner, 'Einstieg').getByRole('button', { name: 'Einstieg', exact: true }).click();
        const input = owner.getByTestId('column').locator('input');
        await input.fill('Motivation');
        await input.press('Enter');
        await expect(card(column(owner, 'Motivation'), 'Wandert mit')).toBeVisible();

        await expect(card(column(editor, 'Motivation'), 'Wandert mit')).toBeVisible(SYNC);
        await expect(column(editor, 'Einstieg')).toHaveCount(0);

        await owner.reload();
        await expect(card(column(owner, 'Motivation'), 'Wandert mit')).toBeVisible(SYNC);
        await editor.reload();
        await expect(card(column(editor, 'Motivation'), 'Wandert mit')).toBeVisible(SYNC);
    });

    test('Gelöschte Karte bleibt nach Reload gelöscht und verschwindet beim anderen Nutzer', async ({ browser }) => {
        const name = uniqueName('Delete');
        const { owner, editors: [editor], ownerId, editorIds } = await sharedBoard(browser, name);
        await addCard(owner, 'Material', 'Weg damit');
        await addCard(owner, 'Material', 'Bleibt');
        await expect(card(editor, 'Weg damit')).toBeVisible(SYNC);

        await deleteCard(editor, 'Weg damit');

        await expect(card(owner, 'Weg damit')).toHaveCount(0, SYNC);
        await expect(card(owner, 'Bleibt')).toBeVisible();

        // Fresh sessions (empty localStorage) read the relay: the tombstone must be there
        for (const id of [ownerId, editorIds[0]]) {
            const fresh = await openInNewSession(browser, id, name);
            await expect(card(fresh, 'Bleibt')).toBeVisible(SYNC);
            await expect(card(fresh, 'Weg damit')).toHaveCount(0);
        }
    });

    test('Owner entfernt Editor: dessen letzte Kartenversionen bleiben (auch in frischer Session)', async ({ browser }) => {
        const name = uniqueName('Remove');
        const { owner, editors: [editor], ownerId } = await sharedBoard(browser, name);
        await addCard(owner, 'Material', 'Vom Owner');
        await expect(card(editor, 'Vom Owner')).toBeVisible(SYNC);

        // the editor renames the owner's card and adds one of their own
        await openCard(editor, 'Vom Owner');
        const title = editor.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
        await title.fill('Vom Editor umbenannt');
        await title.press('Enter');
        await closeCardDialog(editor);
        await addCard(editor, 'Einstieg', 'Vom Editor');
        await expect(card(owner, 'Vom Editor umbenannt')).toBeVisible(SYNC);
        await expect(card(owner, 'Vom Editor')).toBeVisible(SYNC);

        const dialog = await openEditorsDialog(owner);
        owner.once('dialog', (d) => d.accept());
        await dialog.getByRole('button', { name: 'Zugriff entfernen' }).click();
        await expect(owner.getByText('Editor entfernt').first()).toBeVisible();
        await dialog.getByRole('button', { name: 'Schließen' }).click();

        // A fresh session no longer counts the editor's copies: it sees the owner's adopted versions
        // (removeEditor awaits the republish before the toast above)
        const fresh = await openInNewSession(browser, ownerId, name);
        await expect(card(fresh, 'Vom Editor umbenannt')).toBeVisible(SYNC);
        await expect(card(fresh, 'Vom Editor')).toBeVisible(SYNC);
        await expect(card(fresh, 'Vom Owner')).toHaveCount(0);
    });

    test('Kommentar ist für den anderen Nutzer sichtbar und übersteht einen Reload', async ({ browser }) => {
        const name = uniqueName('Comment');
        const { owner, editors: [editor], ownerId } = await sharedBoard(browser, name);
        await addCard(owner, 'Material', 'Diskussion');
        await expect(card(editor, 'Diskussion')).toBeVisible(SYNC);

        await openCard(editor, 'Diskussion');
        await addComment(editor, 'Kommentar vom Editor');
        await closeCardDialog(editor);

        await openCard(owner, 'Diskussion');
        await expect(owner.getByRole('dialog').getByText('Kommentar vom Editor')).toBeVisible(SYNC);
        await closeCardDialog(owner);

        const fresh = await openInNewSession(browser, ownerId, name);
        await openCard(fresh, 'Diskussion');
        await expect(fresh.getByRole('dialog').getByText('Kommentar vom Editor')).toBeVisible(SYNC);
    });
});

test.describe('Board Sharing - Error Handling', () => {
    test('Ungültiger Public Key wird abgewiesen', async ({ page }) => {
        await loginAs(page, newIdentity());
        await createBoard(page, uniqueName('Invalid'));
        const dialog = await openEditorsDialog(page);

        await dialog.getByPlaceholder('npub1... oder 64-Zeichen Hex').fill('invalidpubkey000');
        await expect(dialog.getByText('Ungültiges Format – npub, nprofile oder 64-Zeichen Hex erwartet')).toBeVisible();
        await expect(dialog.getByTestId('add-editor-button')).toBeDisabled();
    });

    test('Doppelte Einladung wird verhindert', async ({ page }) => {
        const editor = newIdentity();
        await loginAs(page, newIdentity());
        await createBoard(page, uniqueName('Duplicate'));
        await addEditor(page, editor);

        const dialog = await openEditorsDialog(page);
        await dialog.getByPlaceholder('npub1... oder 64-Zeichen Hex').fill(editor.npub);
        await dialog.getByTestId('add-editor-button').click();
        await expect(page.getByText('Nutzer ist bereits Editor').first()).toBeVisible();
    });
});
