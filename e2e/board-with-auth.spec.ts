import { test, expect, type Browser, type Page } from '@playwright/test';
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
  activate,
  column,
  card,
  type Identity,
} from './test-helpers';

// A new session loads the board from the local relay; publishes may be deferred by up to ~1 s.
const SYNC = { timeout: 20_000 };

function uniqueName(prefix: string) {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Log in as `id` in a new browser context (empty localStorage) and open board `name` from the sidebar. */
async function openInNewSession(browser: Browser, id: Identity, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, id);
  await expect(page.getByRole('complementary').getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible(SYNC);
  await openBoardFromSidebar(page, name);
  return page;
}

test.describe('Authenticated Board Operations', () => {

  test.describe('Board Access Control', () => {
    test.beforeEach(async ({ page }) => {
      await page.goto('/cardsboard');
    });

    test('should require authentication to create new boards', async ({ page }) => {
      await expect(page.getByText('Anmelden')).toBeVisible();
      await expect(page.getByText('Neues Board')).not.toBeEnabled();
    });

    test('should allow board creation after successful login', async ({ page }) => {
      await loginWithNip07(page);

      await expect(page.getByText('Neues Board')).toBeEnabled();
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
      await activate(page.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first());

      await expect(column(page, 'Neue Spalte')).toBeVisible();
      await expect(page.getByTestId('column')).toHaveCount(5);
    });

    test('two columns added quickly both exist after a reload and in a new session', async ({ page, browser }) => {
      // Both adds fall into the same second: the second board publish is deferred, not dropped
      const addColumn = page.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first();
      await activate(addColumn);
      await activate(addColumn);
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
      test.fixme(true, 'BUG: a deferred (same-second) board publish is dropped when the page reloads before it fires; the reloaded page shows the change from localStorage but never republishes it');
      const addColumn = page.getByRole('button', { name: 'Neue Spalte hinzufügen' }).first();
      await activate(addColumn);
      await activate(addColumn);
      await expect(column(page, 'Neue Spalte 2')).toBeVisible();
      await page.reload();
      await expect(column(page, 'Neue Spalte 2')).toBeVisible();

      const other = await openInNewSession(browser, me, boardName);
      await expect(column(other, 'Neue Spalte 2')).toBeVisible(SYNC);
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
