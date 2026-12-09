import { test as base, type Browser, type Page, type Locator, expect } from '@playwright/test';
import { generateSecretKey, getPublicKey, finalizeEvent, nip19, Relay } from 'nostr-tools';

// Fixed key for the auth tests (local relay only).
export const TEST_NSEC = 'nsec1ufnus6pju578ste3v90xd5m2decpuzpql2295m3sknqcjzyys9ls0qlc85';
export const TEST_PUBKEY = '79dff8f82963424e0bb02708a22e44b4980893e3a4be0fa3cb60a43b946764e3';

export interface Identity {
  nsec: string;
  pubkey: string;
  npub: string;
}

/**
 * A fresh throwaway identity, so a test never sees boards another test (or an earlier run) left on the shared
 * local relay.
 */
export function newIdentity(): Identity {
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  const id = { nsec: nip19.nsecEncode(sk), pubkey, npub: nip19.npubEncode(pubkey) };
  created.push(id);
  return id;
}

// Identities made since the last cleanup (one list per worker; its tests run one after another).
const created: Identity[] = [];

/**
 * Delete every event of `keys` from the local relay (kind 5 by id; this relay ignores deletion by `a` tag).
 * Never throws: a failed cleanup must not fail a test.
 */
export async function deleteEventsOf(keys: Identity[]): Promise<void> {
  for (const key of keys) {
    let relay: Relay | undefined;
    try {
      const sk = nip19.decode(key.nsec).data as Uint8Array;
      relay = await Relay.connect(LOCAL_RELAY, { enablePing: false });
      const ids = await new Promise<string[]>((resolve) => {
        const found: string[] = [];
        const done = () => { sub.close(); resolve(found); };
        const timer = setTimeout(done, 5000);
        const sub = relay!.subscribe([{ authors: [key.pubkey] }], {
          onevent: (e) => { if (e.kind !== 5) found.push(e.id); },
          oneose: () => { clearTimeout(timer); done(); }
        });
      });
      for (let i = 0; i < ids.length; i += 40) {
        const del = finalizeEvent({ kind: 5, created_at: Math.floor(Date.now() / 1000), content: '', tags: ids.slice(i, i + 40).map((id) => ['e', id]) }, sk);
        await relay.publish(del);
      }
    } catch (err) {
      console.warn('e2e cleanup failed for', key.pubkey, err);
    } finally {
      relay?.close();
    }
  }
}

/**
 * `test` with an auto fixture that, after each test, closes the extra browser contexts the test opened and deletes
 * the events of the identities it created. It is set up first, so it is torn down last.
 */
export const test = base.extend<{ cleanup: void }>({
  cleanup: [async ({ browser }, use) => {
    const contexts: Awaited<ReturnType<Browser['newContext']>>[] = [];
    const orig = browser.newContext.bind(browser);
    browser.newContext = async (...args) => {
      const context = await orig(...args);
      contexts.push(context);
      return context;
    };
    await use();
    browser.newContext = orig;
    await Promise.all(contexts.map((c) => c.close().catch(() => {})));
    await deleteEventsOf(created.splice(0));
  }, { auto: true }]
});
export { expect };

/**
 * Mock NIP-07 window.nostr extension for testing
 */
export async function mockNip07Extension(page: Page, options: {
  shouldFail?: boolean;
  publicKey?: string;
  errorMessage?: string;
} = {}) {
  const publicKey = options.publicKey || TEST_PUBKEY;
  const shouldFail = options.shouldFail || false;
  const errorMessage = options.errorMessage || '';

  await page.evaluate(({ shouldFail, publicKey, errorMessage }) => {
    if (shouldFail) {
      (window as any).nostr = {
        publicKey: () => {
          throw new Error(errorMessage);
        },
        getPublicKey: () => {
          throw new Error(errorMessage);
        },
        signEvent: () => {
          throw new Error(errorMessage);
        }
      };
    } else {
      (window as any).nostr = {
        publicKey,
        getPublicKey: async () => publicKey,
        signEvent: async (event: any) => {
          event.pubkey = publicKey;
          event.id = 'mock-event-id-' + Date.now();
          event.sig = 'mock-signature-' + Math.random().toString(36).substring(7);
          return event;
        },
        getRelays: async () => ({}),
        nip04: {
          encrypt: async (_pubkey: string, plaintext: string) => 'encrypted-' + plaintext,
          decrypt: async (_pubkey: string, ciphertext: string) => ciphertext.replace('encrypted-', '')
        }
      };
    }
  }, { shouldFail, publicKey, errorMessage });
}

/**
 * Open the login dialog. The button renders before hydration, so a click can land before Svelte attached its
 * handler; retry the click until the dialog is there.
 */
export async function openLoginDialog(page: Page): Promise<void> {
  const loginButton = page.getByTestId('login-button');
  await expect(loginButton).toBeVisible({ timeout: 15000 });
  await expect(async () => {
    await loginButton.click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

/**
 * Login with an nsec. Call on a /cardsboard page.
 */
export async function loginWithNsec(page: Page, nsec: string = TEST_NSEC) {
  await openLoginDialog(page);
  await page.getByRole('tab', { name: 'nsec' }).click();
  await page.getByPlaceholder('nsec1...').fill(nsec);
  await page.getByRole('button', { name: 'Mit nsec anmelden' }).click();
  await expect(page.getByTestId('auth-user-avatar')).toBeVisible({ timeout: 10000 });
  // The dialog closes itself after login; wait until it no longer covers the page.
  await expect(page.getByRole('dialog')).toBeHidden();
}

/**
 * Login with NIP-07 (mocked extension). Call on a /cardsboard page.
 */
export async function loginWithNip07(page: Page) {
  await mockNip07Extension(page);
  await openLoginDialog(page);
  await page.getByText('Mit Nostr-Extension anmelden').click();
  await expect(page.getByTestId('auth-user-avatar')).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** Go to /cardsboard and log in as `id`. */
export async function loginAs(page: Page, id: Identity) {
  await page.goto('/cardsboard');
  await loginWithNsec(page, id.nsec);
}

/**
 * Get the persisted session from localStorage
 */
export async function getAuthState(page: Page): Promise<any> {
  return page.evaluate(() => {
    const session = localStorage.getItem('nostr-user-session');
    return session ? JSON.parse(session) : null;
  });
}

export async function isAuthenticated(page: Page): Promise<boolean> {
  return (await getAuthState(page)) !== null;
}

export async function logout(page: Page) {
  await page.getByTestId('auth-user-avatar').first().click();
  await page.getByRole('menuitem', { name: 'Abmelden' }).click();
  await expect(page.getByTestId('login-button').first()).toBeVisible();
}

/**
 * Write an expired session to localStorage (takes effect on the next load)
 */
export async function mockExpiredSession(page: Page) {
  await page.evaluate((pubkey) => {
    const expiredSession = {
      pubkey,
      npub: '',
      signerType: 'nip07',
      lastLogin: Date.now() - 8 * 24 * 60 * 60 * 1000, // 8 days ago
      expires: Date.now() - 24 * 60 * 60 * 1000, // expired yesterday
      profile: {}
    };
    localStorage.setItem('nostr-user-session', JSON.stringify(expiredSession));
  }, TEST_PUBKEY);
}

// ============================================================================
// Board helpers
// ============================================================================

/** The column whose title is `name`. */
export function column(page: Page, name: string): Locator {
  return page.getByTestId('column').filter({ has: page.getByRole('button', { name, exact: true }) });
}

/** The card titled `title` (anywhere, or inside `scope`). */
export function card(scope: Page | Locator, title: string): Locator {
  const page = 'page' in scope && typeof scope.page === 'function' ? scope.page() : (scope as Page);
  return scope.locator('[data-card-root]').filter({ has: page.getByText(title, { exact: true }) });
}

/** The topbar board title (a button for those who may edit it). */
export function boardTitle(page: Page): Locator {
  return page.locator('header').getByTitle('Klicken zum Bearbeiten');
}

/** Open the "Neues Board" dialog. */
export async function openNewBoardDialog(page: Page) {
  await page.getByTestId('create-board-button').click();
  await expect(page.getByTestId('new-board-dialog')).toBeVisible();
}

/**
 * Create a board, rename it to `name`, and return its URL (/cardsboard/naddr…), which other users can open.
 * The new board has the configured default columns (Material, Einstieg, Erarbeitung, Sicherung).
 */
export async function createBoard(page: Page, name: string): Promise<string> {
  await openNewBoardDialog(page);
  await page.getByTestId('new-board-dialog').getByRole('button', { name: 'Board erstellen' }).click();
  await expect(page).toHaveURL(/\/cardsboard\/naddr1/);
  await expect(boardTitle(page)).toHaveText('Neues Board');
  await boardTitle(page).click();
  const input = page.locator('header input');
  await input.fill(name);
  await input.press('Enter');
  await expect(boardTitle(page)).toHaveText(name);
  return page.url();
}

/** Open a board from the sidebar list ("Meine Boards"). */
export async function openBoardFromSidebar(page: Page, name: string) {
  await page.getByRole('complementary').getByRole('button', { name: new RegExp(`^${escapeRegex(name)}`) }).click();
  await expect(page.locator('header').getByText(name, { exact: true })).toBeVisible();
}

/** Add a card titled `title` to column `columnName`; leaves the card dialog closed. */
export async function addCard(page: Page, columnName: string, title: string) {
  await column(page, columnName).getByTestId('add-card-button').click();
  // A new card opens its dialog with the title "Neue Karte"
  const titleInput = page.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...');
  await expect(titleInput).toHaveValue('Neue Karte');
  await titleInput.fill(title);
  await titleInput.press('Enter');
  await closeCardDialog(page);
  await expect(card(column(page, columnName), title)).toBeVisible();
}

/** Open the details dialog of the card titled `title`. */
export async function openCard(page: Page, title: string) {
  await card(page, title).click();
  await expect(page.getByRole('dialog').getByPlaceholder('Kartentitel eingeben...')).toHaveValue(title);
}

export async function closeCardDialog(page: Page) {
  await page.getByRole('button', { name: 'Dialog schließen' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** Add a comment in the open card dialog. */
export async function addComment(page: Page, text: string) {
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('Schreibe einen Kommentar...').fill(text);
  await dialog.getByRole('button', { name: 'Kommentar absenden' }).click();
  await expect(dialog.getByText(text)).toBeVisible();
}

/** Delete the card titled `title` via its dialog (accepts the confirm prompt). */
export async function deleteCard(page: Page, title: string) {
  await openCard(page, title);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('dialog').getByRole('button', { name: 'Karte löschen' }).click();
  await expect(card(page, title)).toHaveCount(0);
}

/** Move a card one column to the right/left with the keyboard (the app's non-drag move). */
export async function moveCard(page: Page, title: string, direction: 'ArrowRight' | 'ArrowLeft') {
  const target = card(page, title);
  await expect(target).toBeVisible();
  await target.focus();
  await page.keyboard.press(direction);
}

/** Owner: open the share dialog on the editors tab, publishing the board first if needed. */
export async function openEditorsDialog(page: Page) {
  await page.getByTitle('Board Einstellungen').first().click();
  await page.getByRole('button', { name: 'Teilen' }).first().click();
  await page.getByText('Schreibrechte zuweisen').click();
  const dialog = page.getByTestId('share-dialog');
  await expect(dialog).toBeVisible();
  const publish = dialog.getByRole('button', { name: 'Jetzt veröffentlichen' });
  const input = dialog.getByPlaceholder('npub1... oder 64-Zeichen Hex');
  // A private board must be published before editors can be added
  await expect(publish.or(input.and(page.locator(':enabled')))).toBeVisible();
  if (await publish.isVisible()) await publish.click();
  await expect(input).toBeEnabled();
  return dialog;
}

/** Owner: add `editor` as maintainer of the open board. */
export async function addEditor(page: Page, editor: Identity) {
  const dialog = await openEditorsDialog(page);
  await dialog.getByPlaceholder('npub1... oder 64-Zeichen Hex').fill(editor.npub);
  await dialog.getByTestId('add-editor-button').click();
  await expect(page.getByText('Editor hinzugefügt').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(dialog).toBeHidden();
}

/** Wait for the invitation to board `name` in the sidebar and accept it. */
export async function acceptInvitation(page: Page, name: string) {
  const invite = page.getByTestId('board-invitation').filter({ hasText: name });
  await expect(invite).toBeVisible({ timeout: 20_000 });
  await invite.getByRole('button', { name: `Einladung zu ${name} annehmen` }).click();
  await expect(page.getByRole('complementary').getByRole('button', { name: new RegExp(`^${escapeRegex(name)}`) })).toBeVisible();
}

/** Log in as `id` in a fresh session (empty localStorage, like a second device) and open board `name`. */
export async function openInNewSession(browser: Browser, id: Identity, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, id);
  await expect(page.getByRole('complementary').getByRole('button', { name: new RegExp(`^${escapeRegex(name)}`) })).toBeVisible({ timeout: 20_000 });
  await openBoardFromSidebar(page, name);
  return page;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ============================================================================
// Issue tracker helpers
// ============================================================================

const LOCAL_RELAY = 'ws://localhost:7000';

/**
 * Publish a repo announcement (30617) owned by `owner`, its issues (1621) and, for each `closed` issue, a status
 * event (1632) to the local relay only. Returns the repo's naddr and the issue ids in input order.
 */
export async function seedRepo(
  owner: Identity,
  identifier: string,
  issues: { subject: string; content: string; closed?: boolean }[]
): Promise<{ naddr: string; issueIds: string[] }> {
  const sk = nip19.decode(owner.nsec).data as Uint8Array;
  const coord = `30617:${owner.pubkey}:${identifier}`;
  const now = Math.floor(Date.now() / 1000);
  const relay = await Relay.connect(LOCAL_RELAY);
  try {
    const sign = (kind: number, tags: string[][], content = '', created_at = now) =>
      finalizeEvent({ kind, tags, content, created_at }, sk);
    await relay.publish(sign(30617, [['d', identifier], ['name', identifier], ['relays', LOCAL_RELAY]]));
    const issueIds: string[] = [];
    for (const [i, issue] of issues.entries()) {
      const event = sign(1621, [['a', coord], ['subject', issue.subject]], issue.content, now - issues.length + i);
      await relay.publish(event);
      issueIds.push(event.id);
      if (issue.closed) await relay.publish(sign(1632, [['e', event.id], ['a', coord]]));
    }
    return { naddr: nip19.naddrEncode({ kind: 30617, pubkey: owner.pubkey, identifier, relays: [LOCAL_RELAY] }), issueIds };
  } finally {
    relay.close();
  }
}

/** A NIP-22 comment by `author` on the issue `issueId` (opened by `issuePubkey`), as git clients write it. */
export async function seedIssueComment(author: Identity, issueId: string, issuePubkey: string, content: string) {
  const relay = await Relay.connect(LOCAL_RELAY);
  try {
    const tags = [['E', issueId, '', issuePubkey], ['K', '1621'], ['P', issuePubkey], ['e', issueId, '', issuePubkey], ['k', '1621'], ['p', issuePubkey]];
    await relay.publish(finalizeEvent({ kind: 1111, tags, content, created_at: Math.floor(Date.now() / 1000) }, nip19.decode(author.nsec).data as Uint8Array));
  } finally {
    relay.close();
  }
}

/** A kind 0 profile for `who` on the local relay. */
export async function seedProfile(who: Identity, profile: Record<string, string>) {
  const relay = await Relay.connect(LOCAL_RELAY);
  try {
    await relay.publish(finalizeEvent({ kind: 0, tags: [], content: JSON.stringify(profile), created_at: Math.floor(Date.now() / 1000) }, nip19.decode(who.nsec).data as Uint8Array));
  } finally {
    relay.close();
  }
}

/** Kind 1111 comments on the issue `issueId` on the local relay. */
export async function issueComments(issueId: string): Promise<string[]> {
  const relay = await Relay.connect(LOCAL_RELAY);
  try {
    const events: string[] = [];
    await new Promise<void>((resolve) => {
      const sub = relay.subscribe([{ kinds: [1111], '#E': [issueId] }], {
        onevent: (e) => events.push(e.content),
        oneose: () => { sub.close(); resolve(); }
      });
    });
    return events;
  } finally {
    relay.close();
  }
}

/** Owner: link a repo to the open board in the board settings. */
export async function linkRepo(page: Page, ref: string) {
  await page.getByTitle('Board Einstellungen').first().click();
  await page.getByText('Einstellungen', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Repo verknüpfen').fill(ref);
  await dialog.getByRole('button', { name: 'Repo hinzufügen' }).click();
}

/** The issue Inbox lane of the open board. */
export function inbox(page: Page): Locator {
  return page.getByRole('region', { name: 'Inbox' });
}

/** Place the Inbox entry `subject` into column `columnName` via its menu. */
export async function placeFromInbox(page: Page, subject: string, columnName: string) {
  const entry = inbox(page).getByRole('listitem').filter({ hasText: subject });
  await entry.getByRole('button', { name: 'In Spalte legen' }).click();
  await page.getByRole('menuitem', { name: columnName, exact: true }).click();
}
