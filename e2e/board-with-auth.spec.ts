import { test, expect } from './test-helpers';
import type { Browser, Page } from '@playwright/test';
import {
  loginWithNip07,
  newIdentity,
  loginAs,
  createBoard,
  openBoardFromSidebar,
  addCard,
  openCard,
  closeCardDialog,
  addComment,
  moveCard,
  openInNewSession,
  column,
  card,
  type Identity,
} from './test-helpers';

// A new session loads the board from the local relay; publishes may be deferred by up to ~1 s.
const SYNC = { timeout: 20_000 };

function uniqueName(prefix: string) {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

test.describe('Authenticated Board Operations', () => {

  test.describe('Board Access Control', () => {
    test.beforeEach(async ({ page }) => {
      await page.goto('/cardsboard');
    });

    test('should require authentication to create new boards', async ({ page }) => {
      await expect(page.getByTestId('login-button').first()).toBeVisible();
      await expect(page.getByTestId('create-board-button')).toBeDisabled();
    });

    test('should allow board creation after successful login', async ({ page }) => {
      await loginWithNip07(page);

      await expect(page.getByTestId('create-board-button')).toBeEnabled();
    });
  });

  test.describe('Card Management with Authentication', () => {
    let me: Identity;

    test.beforeEach(async ({ page }) => {
      me = newIdentity();
      await loginAs(page, me);
      await createBoard(page, uniqueName('Cards'));
    });

    test('should allow adding comments to cards', async ({ page }) => {
      await addCard(page, 'Material', 'Mit Kommentar');
      await openCard(page, 'Mit Kommentar');
      await addComment(page, 'Sieht gut aus');
      await expect(page.getByRole('dialog').getByRole('heading', { name: 'Kommentare (1)' })).toBeVisible();
      await closeCardDialog(page);

      // The card shows the comment count
      await expect(card(page, 'Mit Kommentar')).toContainText('1');
    });

    test('should persist cards after page reload', async ({ page }) => {
      await addCard(page, 'Einstieg', 'Bleibt da');

      await page.reload();

      await expect(card(column(page, 'Einstieg'), 'Bleibt da')).toBeVisible();
    });

    test('should allow moving cards between columns', async ({ page }) => {
      await addCard(page, 'Material', 'Wandert');

      await moveCard(page, 'Wandert', 'ArrowRight');
      await expect(card(column(page, 'Einstieg'), 'Wandert')).toBeVisible();
      await expect(card(column(page, 'Material'), 'Wandert')).toHaveCount(0);

      await page.reload();
      await expect(card(column(page, 'Einstieg'), 'Wandert')).toBeVisible();
    });

    test('should allow editing card details', async ({ page }) => {
      await addCard(page, 'Material', 'Alter Titel');

      await openCard(page, 'Alter Titel');
      const title = page.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
      await title.fill('Neuer Titel');
      await title.press('Enter');
      await closeCardDialog(page);

      await expect(card(column(page, 'Material'), 'Neuer Titel')).toBeVisible();
      await expect(card(page, 'Alter Titel')).toHaveCount(0);
      await page.reload();
      await expect(card(column(page, 'Material'), 'Neuer Titel')).toBeVisible();
    });

    test('should show authenticated user info in UI', async ({ page }) => {
      const avatar = page.getByTestId('auth-user-avatar').first();
      await expect(avatar).toBeVisible();
      await expect(page.getByRole('complementary')).toContainText(`${me.pubkey.slice(0, 4)}...${me.pubkey.slice(-4)}`);

      await avatar.click();
      await expect(page.getByRole('menuitem', { name: 'Abmelden' })).toBeVisible();
    });
  });

  test.describe('Multi-Column Operations', () => {
    let me: Identity;
    let boardName: string;

    test.beforeEach(async ({ page }) => {
      me = newIdentity();
      boardName = uniqueName('Columns');
      await loginAs(page, me);
      await createBoard(page, boardName);
    });

    test('should create cards in different columns with correct counts', async ({ page }) => {
      await addCard(page, 'Material', 'Material 1');
      await addCard(page, 'Material', 'Material 2');
      await addCard(page, 'Einstieg', 'Einstieg 1');
      await addCard(page, 'Erarbeitung', 'Erarbeitung 1');

      await expect(column(page, 'Material').locator('[data-card-root]')).toHaveCount(2);
      await expect(column(page, 'Einstieg').locator('[data-card-root]')).toHaveCount(1);
      await expect(column(page, 'Erarbeitung').locator('[data-card-root]')).toHaveCount(1);
      await expect(column(page, 'Sicherung').locator('[data-card-root]')).toHaveCount(0);
    });

    test('should allow adding columns', async ({ page }) => {
      await page.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first().click();

      await expect(column(page, 'Neue Spalte')).toBeVisible();
      await expect(page.getByTestId('column')).toHaveCount(5);
    });

    test('two columns added quickly both exist after a reload and in a new session', async ({ page, browser }) => {
      // Both adds fall into the same second: the second board publish is deferred, not dropped
      const addColumn = page.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first();
      await addColumn.click();
      await addColumn.click();
      await expect(column(page, 'Neue Spalte')).toBeVisible();
      await expect(column(page, 'Neue Spalte 2')).toBeVisible();

      const other = await openInNewSession(browser, me, boardName);
      await expect(column(other, 'Neue Spalte')).toBeVisible(SYNC);
      await expect(column(other, 'Neue Spalte 2')).toBeVisible(SYNC);

      await page.reload();
      await expect(column(page, 'Neue Spalte')).toBeVisible();
      await expect(column(page, 'Neue Spalte 2')).toBeVisible();
    });

    test('a change made just before a reload still reaches other sessions', async ({ page, browser }) => {
      // The board must already be on the relay, so the first add publishes at once and only the second is deferred
      await (await openInNewSession(browser, me, boardName)).context().close();
      const addColumn = page.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first();
      await expect(addColumn).toBeVisible();
      // Both adds and the reload as one browser-side step, at the start of a second: both adds fall into that
      // second, so the second board publish is deferred, and the reload comes long before it would fire
      await addColumn.evaluate(async (el: HTMLElement) => {
        await new Promise((r) => setTimeout(r, 1050 - (Date.now() % 1000)));
        el.click();
        await new Promise((r) => setTimeout(r, 0)); // the UI picks the next free name once it shows the first column
        el.click();
        location.reload();
      });

      const other = await openInNewSession(browser, me, boardName);
      await expect(column(other, 'Neue Spalte 2')).toBeVisible(SYNC);
      // the recovered publish has landed: the reloaded page itself must not have taken the older relay board
      await expect(page.getByTestId('column')).toHaveCount(6);
      await expect(column(page, 'Neue Spalte 2')).toBeVisible();
    });
  });

  test.describe('Board State Persistence', () => {

    test('should preserve board state across browser sessions', async ({ page, browser }) => {
      const me = newIdentity();
      const name = uniqueName('Persist');
      await loginAs(page, me);
      await createBoard(page, name);
      await addCard(page, 'Einstieg', 'Persistent Test Card');

      const other = await openInNewSession(browser, me, name);

      await expect(card(column(other, 'Einstieg'), 'Persistent Test Card')).toBeVisible(SYNC);
    });

    test('a brand-new board whose second publish is cut off by a reload still reaches other sessions', async ({ page, browser }) => {
      const me = newIdentity();
      await loginAs(page, me);
      await expect(page.getByTestId('create-board-button')).toBeEnabled();
      // Create + add column + reload in one browser-side step at the start of a second: the board's first publish
      // goes out at once, the column add in the same second is deferred, the reload comes before it fires
      const sameSecond = await page.evaluate(async () => {
        await new Promise((r) => setTimeout(r, 1050 - (Date.now() % 1000)));
        const started = Math.floor(Date.now() / 1000);
        (document.querySelector('[data-testid="create-board-button"]') as HTMLElement).click();
        const confirm = () => [...document.querySelectorAll<HTMLElement>('[data-testid="new-board-dialog"] button')].find((b) => b.textContent?.trim() === 'Board erstellen');
        while (!confirm()) await new Promise((r) => setTimeout(r, 10));
        confirm()!.click();
        const title = () => document.querySelector('header [title="Klicken zum Bearbeiten"]')?.textContent?.trim();
        const add = () => document.querySelector<HTMLElement>('[aria-label="Neue Spalte hinzufügen"]');
        while (!location.pathname.includes('naddr1') || title() !== 'Neues Board' || !add()) await new Promise((r) => setTimeout(r, 10));
        add()!.click();
        const same = Math.floor(Date.now() / 1000) === started;
        location.reload();
        return same;
      });
      expect(sameSecond, 'board creation and column add fell into one second').toBe(true);

      // not openInNewSession: the "Neues Board" create button would match its name pattern too
      const other = await (await browser.newContext()).newPage();
      await loginAs(other, me);
      const entry = other.getByTestId('board-list-item').filter({ hasText: 'Neues Board' });
      await expect(entry).toBeVisible(SYNC);
      await entry.getByRole('button').first().click();
      await expect(column(other, 'Neue Spalte')).toBeVisible(SYNC);
    });

    test('a second fresh session of the same user creates no second "Mein erstes Board"', async ({ page, browser }) => {
      const me = newIdentity();
      const firstBoard = (p: Page) => p.getByTestId('board-list-item').filter({ hasText: 'Mein erstes Board' });
      await loginAs(page, me);
      await expect(firstBoard(page)).toHaveCount(1);
      // A second board: once the other session lists it, that session's relay load is done
      const marker = uniqueName('Marker');
      await createBoard(page, marker);

      const other = await (await browser.newContext()).newPage();
      await loginAs(other, me);
      await expect(other.getByTestId('board-list-item').filter({ hasText: marker })).toBeVisible(SYNC);
      await expect(firstBoard(other)).toHaveCount(1);
    });

    test('should publish rapid successive modifications completely', async ({ page, browser }) => {
      const me = newIdentity();
      const name = uniqueName('Rapid');
      await loginAs(page, me);
      await createBoard(page, name);
      const titles = ['Schnell 1', 'Schnell 2', 'Schnell 3'];
      for (const [i, title] of titles.entries()) {
        await addCard(page, ['Material', 'Einstieg', 'Erarbeitung'][i], title);
      }
      await moveCard(page, 'Schnell 1', 'ArrowRight');
      await expect(card(column(page, 'Einstieg'), 'Schnell 1')).toBeVisible();

      const other = await openInNewSession(browser, me, name);

      await expect(card(column(other, 'Einstieg'), 'Schnell 1')).toBeVisible(SYNC);
      await expect(card(column(other, 'Einstieg'), 'Schnell 2')).toBeVisible(SYNC);
      await expect(card(column(other, 'Erarbeitung'), 'Schnell 3')).toBeVisible(SYNC);
      await expect(column(other, 'Material').locator('[data-card-root]')).toHaveCount(0);
    });
  });
});
