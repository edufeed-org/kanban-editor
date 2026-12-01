import { test, expect } from './test-helpers';
import type { Browser, Page } from '@playwright/test';
import {
    newIdentity,
    loginAs,
    createBoard,
    openNewBoardDialog,
    openEditorsDialog,
    openInNewSession,
    deleteCard,
    column,
    card,
    seedRepo,
    linkRepo,
    inbox,
    placeFromInbox,
    type Identity,
} from './test-helpers';

// Issues and published cards travel over the local relay; publishes may be deferred by up to ~1 s.
const SYNC = { timeout: 20_000 };

async function userPage(browser: Browser, id: Identity): Promise<Page> {
    const page = await (await browser.newContext()).newPage();
    await loginAs(page, id);
    return page;
}

function uniqueName(prefix: string) {
    return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A repo with two open issues and one closed issue; `tag` keeps subjects unique per test. */
async function seed(tag: string) {
    return seedRepo(newIdentity(), `repo-${tag}`.replace(/\s+/g, '-'), [
        { subject: `Offen eins ${tag}`, content: 'Erstes offenes Issue' },
        { subject: `Offen zwei ${tag}`, content: 'Zweites offenes Issue' },
        { subject: `Geschlossen ${tag}`, content: 'Erledigt', closed: true },
    ]);
}

test.describe('Issue tracker cards', () => {
    test.describe.configure({ timeout: 90_000 });

    test('Owner verknüpft ein Repo, legt ein Issue aus der Inbox in eine Spalte; Besucher sehen die Karte, aber keine Inbox', async ({ browser }) => {
        const tag = uniqueName('Inbox');
        const { naddr } = await seed(tag);
        const ownerId = newIdentity();
        const owner = await userPage(browser, ownerId);
        const url = await createBoard(owner, tag);
        // the logged-out visitor loads the board from the relay: publish it
        await openEditorsDialog(owner);
        await owner.getByTestId('share-dialog').getByRole('button', { name: 'Schließen' }).click();

        await linkRepo(owner, 'kein link');
        await expect(owner.getByRole('dialog').getByText('Kein gültiger Repo-Link')).toBeVisible();
        await owner.getByRole('dialog').getByLabel('Repo verknüpfen').fill(naddr);
        await owner.getByRole('dialog').getByRole('button', { name: 'Repo hinzufügen' }).click();
        await expect(owner.getByRole('dialog').getByRole('button', { name: /^Repo .* entfernen$/ })).toBeVisible();
        await owner.keyboard.press('Escape');

        await expect(inbox(owner).getByText('Inbox (2)')).toBeVisible(SYNC);
        await expect(inbox(owner).getByText(`Offen eins ${tag}`)).toBeVisible();
        await expect(inbox(owner).getByText(`Offen zwei ${tag}`)).toBeVisible();
        await expect(inbox(owner).getByText(`Geschlossen ${tag}`)).toHaveCount(0);

        await placeFromInbox(owner, `Offen eins ${tag}`, 'Material');
        const placed = card(column(owner, 'Material'), `Offen eins ${tag}`);
        await expect(placed).toBeVisible();
        await expect(placed.getByText('offen', { exact: true })).toBeVisible();
        await expect(inbox(owner).getByText('Inbox (1)')).toBeVisible();
        await expect(inbox(owner).getByText(`Offen eins ${tag}`)).toHaveCount(0);

        await owner.reload();
        await expect(card(column(owner, 'Material'), `Offen eins ${tag}`)).toBeVisible(SYNC);
        await expect(inbox(owner).getByText('Inbox (1)')).toBeVisible(SYNC);

        const visitor = await (await browser.newContext()).newPage();
        // config.json only loads from /cardsboard (a deep link gets a 404 and the default relays)
        await visitor.goto('/cardsboard');
        await expect.poll(() => visitor.evaluate(() => localStorage.getItem('kanban-config'))).not.toBeNull();
        await visitor.goto(url);
        await expect(card(column(visitor, 'Material'), `Offen eins ${tag}`)).toBeVisible(SYNC);
        await expect(inbox(visitor)).toHaveCount(0);
    });

    test('Ein Issue-Board aus dem Neues-Board-Dialog hat vier Spalten, das verknüpfte Repo und die Inbox', async ({ browser }) => {
        const tag = uniqueName('Kind');
        const { naddr } = await seed(tag);
        const owner = await userPage(browser, newIdentity());
        await openNewBoardDialog(owner);
        const dialog = owner.getByTestId('new-board-dialog');
        await dialog.getByLabel('Issue-Board').click();
        await dialog.getByLabel('Repo verknüpfen').fill(naddr);
        await dialog.getByRole('button', { name: 'Repo hinzufügen' }).click();
        await expect(dialog.getByRole('checkbox', { name: `repo-${tag}`.replace(/\s+/g, '-') })).toBeChecked();
        await dialog.getByRole('button', { name: 'Board erstellen' }).click();

        await expect(owner).toHaveURL(/\/cardsboard\/naddr1/);
        for (const name of ['To Do', 'In Progress', 'Review', 'Done']) await expect(column(owner, name)).toBeVisible();
        await expect(column(owner, 'Material')).toHaveCount(0);
        await expect(inbox(owner).getByText(`Offen eins ${tag}`)).toBeVisible(SYNC);
    });

    test('Ein gelöschtes und erneut gelegtes Issue bleibt nach Reload in der Spalte', async ({ browser }) => {
        const tag = uniqueName('Replace');
        const { naddr } = await seed(tag);
        const ownerId = newIdentity();
        const owner = await userPage(browser, ownerId);
        await createBoard(owner, tag);
        await linkRepo(owner, naddr);
        await owner.keyboard.press('Escape');
        const subject = `Offen eins ${tag}`;

        await expect(inbox(owner).getByText(subject)).toBeVisible(SYNC);
        await placeFromInbox(owner, subject, 'Material');
        await expect(card(column(owner, 'Material'), subject)).toBeVisible();

        await deleteCard(owner, subject);
        await expect(inbox(owner).getByText(subject)).toBeVisible();

        await placeFromInbox(owner, subject, 'Material');
        await expect(card(column(owner, 'Material'), subject)).toBeVisible();

        await owner.reload();
        await expect(card(column(owner, 'Material'), subject)).toBeVisible(SYNC);
        // a fresh session reads the relay only: the re-placed card must win over the tombstone
        const fresh = await openInNewSession(browser, ownerId, tag);
        await expect(card(column(fresh, 'Material'), subject)).toBeVisible(SYNC);
        await expect(inbox(fresh).getByText('Inbox (1)')).toBeVisible(SYNC);
    });
});
