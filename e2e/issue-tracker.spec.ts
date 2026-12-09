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
    seedIssueComment,
    seedProfile,
    issueComments,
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
async function seed(tag: string, repoOwner = newIdentity()) {
    return seedRepo(repoOwner, `repo-${tag}`.replace(/\s+/g, '-'), [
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

    test('Die Inbox kommt nach Reload aus dem Event-Cache, auch ohne Relay', async ({ browser }) => {
        const tag = uniqueName('Cache');
        const { naddr } = await seed(tag);
        const owner = await userPage(browser, newIdentity());
        await createBoard(owner, tag);
        await linkRepo(owner, naddr);
        await owner.keyboard.press('Escape');
        await expect(inbox(owner).getByText('Inbox (2)')).toBeVisible(SYNC);
        await owner.waitForTimeout(6_000); // the cache writes in 5 s batches

        // relay gone: every websocket closes at once
        await owner.routeWebSocket(/.*/, (ws) => ws.close());
        await owner.reload();
        await expect(inbox(owner).getByText(`Offen eins ${tag}`)).toBeVisible(SYNC);
        await expect(inbox(owner).getByText(`Offen zwei ${tag}`)).toBeVisible();
        await expect(inbox(owner).getByText(`Geschlossen ${tag}`)).toHaveCount(0);
    });

    test('Inbox-Issue lässt sich vor dem Legen ansehen; die Karte zeigt Opener und Issue-Kommentare, neue Kommentare landen am Issue; Karten ziehen am ganzen Körper', async ({ browser }) => {
        const tag = uniqueName('Preview');
        const opener = newIdentity();
        const { naddr, issueIds } = await seed(tag, opener);
        await seedIssueComment(newIdentity(), issueIds[0], opener.pubkey, `Kommentar am Issue ${tag}`);
        await seedProfile(opener, { name: `Opener ${tag}` });
        const owner = await userPage(browser, newIdentity());
        await createBoard(owner, tag);
        await linkRepo(owner, naddr);
        await owner.keyboard.press('Escape');
        const subject = `Offen eins ${tag}`;

        await inbox(owner).getByRole('button', { name: `Issue ansehen: ${subject}` }).click(SYNC);
        const preview = owner.getByRole('dialog');
        await expect(preview.getByRole('heading', { name: subject })).toBeVisible();
        await expect(preview.getByText(/eröffnet von/)).toContainText(`Opener ${tag}`, SYNC); // kind 0 loaded, not the short key
        await expect(preview.getByText('Erstes offenes Issue')).toBeVisible();
        await expect(preview.getByText(`Kommentar am Issue ${tag}`)).toBeVisible(SYNC);
        await preview.getByRole('button', { name: 'In Spalte legen' }).click();
        await owner.getByRole('menuitem', { name: 'Material', exact: true }).click();
        const placed = card(column(owner, 'Material'), subject);
        await expect(placed).toBeVisible();
        await expect(placed.getByText(/repo-Preview/)).toContainText('·');

        await placed.click();
        const details = owner.getByRole('dialog');
        await expect(details.getByText(`Kommentar am Issue ${tag}`)).toBeVisible(SYNC);
        await expect(details.getByText(/eröffnet von/)).toBeVisible();
        await details.getByPlaceholder('Schreibe einen Kommentar...').fill(`Antwort vom Board ${tag}`);
        await details.getByRole('button', { name: 'Kommentar absenden' }).click();
        await expect.poll(() => issueComments(issueIds[0]), SYNC).toContain(`Antwort vom Board ${tag}`);
        await owner.keyboard.press('Escape');
        await expect(details).toBeHidden();
        await expect(placed.getByLabel('Beteiligte: 3')).toBeVisible(SYNC); // opener, commenter, owner

        // drag the card by its body (no handle) into another column
        const names = await owner.getByTestId('column').locator('.column-title').allTextContents();
        const targetName = names[names.findIndex((n) => n.trim() === 'Material') + 1].trim();
        const target = column(owner, targetName);
        await target.scrollIntoViewIfNeeded();
        const from = (await placed.boundingBox())!;
        const x0 = from.x + from.width / 2, y0 = from.y + from.height / 2;
        await owner.mouse.move(x0, y0);
        await owner.mouse.down();
        await owner.mouse.move(x0 + 10, y0 + 10, { steps: 3 }); // past the 3 px threshold: the drag starts
        // only now measure: an empty column shows its drop hint during a drag, which moves the zone
        const zone = target.locator('.cards-dnd-area');
        await expect(zone).toHaveClass(/drag-active-empty/);
        const to = (await zone.boundingBox())!;
        // the lower part of the column: the zone fills it, so a drop there lands too
        await owner.mouse.move(to.x + to.width / 2, to.y + to.height * 0.8, { steps: 15 });
        await owner.waitForTimeout(200);
        await owner.mouse.up();
        await expect(card(column(owner, targetName), subject)).toBeVisible();
        await expect(owner.getByRole('dialog')).toHaveCount(0);
    });

    test('Karte hinzufügen auf einem Issue-Board fragt nach normaler Karte oder neuem Issue; das Issue landet im Repo und als Karte in der Spalte', async ({ browser }) => {
        const tag = uniqueName('NewIssue');
        const { naddr } = await seed(tag);
        const owner = await userPage(browser, newIdentity());
        await createBoard(owner, tag);
        await linkRepo(owner, naddr);
        await owner.keyboard.press('Escape');
        await expect(inbox(owner).getByText('Inbox (2)')).toBeVisible(SYNC);

        await column(owner, 'Material').getByTestId('add-card-button').click();
        const dialog = owner.getByTestId('new-card-dialog');
        await dialog.getByLabel('Neues Issue').click();
        await dialog.getByLabel('Titel').fill(`Vom Board ${tag}`);
        await dialog.getByLabel('Beschreibung').fill('Angelegt im Board');
        await dialog.getByRole('button', { name: 'Issue anlegen' }).click();
        await expect(dialog).toBeHidden(SYNC);
        const placed = card(column(owner, 'Material'), `Vom Board ${tag}`);
        await expect(placed).toBeVisible();
        await expect(placed.getByText('offen', { exact: true })).toBeVisible();
        // on the relay as a real issue: after a reload it is still a tracker card, not in the inbox
        await owner.reload();
        await expect(card(column(owner, 'Material'), `Vom Board ${tag}`)).toBeVisible(SYNC);
        await expect(inbox(owner).getByText('Inbox (2)')).toBeVisible(SYNC);

        // a normal card still works from the same button
        await column(owner, 'Material').getByTestId('add-card-button').click();
        await owner.getByTestId('new-card-dialog').getByRole('button', { name: 'Karte anlegen' }).click();
        await expect(card(column(owner, 'Material'), 'Neue Karte')).toBeVisible();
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
