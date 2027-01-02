import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount, formatDay, formatFullDay } from '../src/lib/format';
import { fixtureCategories, fixtureEntries, fixturePreferences } from './support/fixtures';
import { fixtureGoal } from './support/goal-api';
import { taggingApi } from './support/goal-tagging-api';
import { categoryApi, type MockApi, type MockRequest, mockApi } from './support/mock-api';

// The details of one transaction on a pinned 18 Nov 2026: what opens the
// dialog and what does not, its fields, the category and the goal set in it
// while its row stays or leaves the list, and where the focus goes.

const today = '2026-11-18';
const { locale } = fixturePreferences;
const november = fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today);
const holiday = fixtureGoal({ id: '2d000000-0000-4000-8000-000000000001', name: 'Holiday' });

function booked(text: string, counterparty: string | null = null) {
  const entry = november.find((item) => item.kind === 'booked' && item.description === text && item.counterparty === counterparty);
  if (entry === undefined || entry.kind !== 'booked') throw new Error(`No booked entry "${text}".`);
  return entry;
}

/** The newest booking of this shop, the one with a counterparty and a reference. */
const market = booked('Testmarkt Filiale 12', 'Testmarkt GmbH');
const rent = booked('Rent November');
const categoryId = (name: string) => fixtureCategories.categories.find((item) => item.name === name)?.id;

const card = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Transactions' });
const bodyRows = (page: Page) => card(page).getByRole('table').getByRole('rowgroup').nth(1).getByRole('row');
const rowOf = (page: Page, text: string) => bodyRows(page).filter({ has: page.getByText(text, { exact: true }) });
const opener = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: text, exact: true });
const rowPicker = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: /^(Category of|Add a category to) / });
const details = (page: Page, text: string) => page.getByRole('dialog', { name: text });
const picker = (page: Page, text: string) => details(page, text).getByRole('button', { name: /^(Category of|Add a category to) / });
const option = (page: Page, name: string) => page.getByRole('option', { name, exact: true });
const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
const puts = (writes: readonly MockRequest[]) =>
  writes.filter(({ path }) => path === '/api/categories/assignments').map(({ body }) => body);
const named = (entry: { readonly description: string | null; readonly bookingDate: string }) =>
  `${entry.description}, ${formatDay(entry.bookingDate, locale, today)}`;
/** The dialog's fields as "Label: value", without the controls. */
const fields = (page: Page, text: string) =>
  details(page, text)
    .locator('dl > div')
    .evaluateAll((rows) => rows.map((row) => `${row.querySelector('dt')?.textContent}: ${row.querySelector('dd')?.textContent}`));

async function openPage(page: Page, overrides: MockApi = {}) {
  await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
  const mocked = await mockApi(page, { ...categoryApi({ today }).handlers, ...overrides });
  await page.goto('/categories');
  await expect(bodyRows(page)).toHaveCount(25);
  return mocked;
}

async function showUncategorized(page: Page) {
  await card(page)
    .getByRole('radio', { name: /^No category/ })
    .click();
  await expect(rowOf(page, 'Pizzeria Beispiel')).toHaveCount(0);
  await expect(rowOf(page, 'Rent November')).toHaveCount(1);
}

test.describe('transaction details', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a click on the row opens every field, the category is set there, and the focus returns to the description', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    const { writes } = await openPage(page);
    const text = 'Testmarkt Filiale 12';
    // The shop has more than one booking in the list.
    const row = rowOf(page, text).filter({ hasText: formatAmount(market.amountMinor, 'EUR', locale) });
    await row.getByRole('cell').last().click();
    await expect(details(page, text)).toBeVisible();
    const day = formatFullDay(market.bookingDate, locale);
    expect((await fields(page, text)).slice(0, 6)).toEqual([
      `Amount: ${formatAmount(market.amountMinor, 'EUR', locale)}`,
      'Counterparty: Testmarkt GmbH',
      `Account: ${market.account.displayName}`,
      `Booking date: ${day}`,
      `Value date: ${day}`,
      'Bank reference: TM-0012-4711',
    ]);

    await picker(page, text).click();
    await option(page, 'Housing').click();
    await expect(toast(page).getByText('Moved to Housing', { exact: true })).toBeVisible();
    await expect(picker(page, text)).toHaveAccessibleName(`Category of ${named(market)}: Housing. Change`);
    await expect(picker(page, text)).toBeFocused();
    await picker(page, text).click();
    await page.getByRole('button', { name: 'Remove category' }).click();
    await expect(picker(page, text)).toHaveAccessibleName(`Add a category to ${named(market)}`);
    expect(puts(writes)).toEqual([
      { bookings: [market.id], categoryId: categoryId('Housing') },
      { bookings: [market.id], categoryId: null },
    ]);

    await details(page, text).getByRole('button', { name: 'Close' }).click();
    await expect(details(page, text)).toHaveCount(0);
    await expect(row.getByRole('button', { name: text, exact: true })).toBeFocused();
    expect(violations).toEqual([]);
  });

  test('controls, an open picker and selected text keep the dialog away, and the keyboard opens and closes it', async ({ page }) => {
    await openPage(page, taggingApi({ today, goals: [holiday] }).handlers);
    const row = rowOf(page, 'Rent November');
    const dialogs = page.getByRole('dialog', { name: 'Rent November' });
    await row.getByRole('checkbox').click();
    await rowPicker(page, 'Rent November').click();
    // A press in the list between its entries, which React hands on to the row.
    await page.getByRole('combobox', { name: 'Find or create a category' }).click();
    await option(page, 'Housing').click();
    await expect(toast(page)).toBeVisible();
    // The list gives the focus back once it has faded out, which would close a list opened before that.
    await expect(page.getByRole('combobox', { name: 'Find or create a category' })).toHaveCount(0);
    await row.getByRole('button', { name: /to a goal$/ }).click();
    await option(page, 'Holiday').click();
    await expect(row.getByRole('button', { name: /^Goal of / })).toBeVisible();

    const account = row.locator('[data-slot="full-text"]').filter({ hasText: rent.account.displayName });
    const box = await account.boundingBox();
    if (box === null) throw new Error('The account shows no box.');
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(await page.evaluate(() => getSelection()?.toString())).not.toBe('');
    expect(await dialogs.count()).toBe(0);

    await opener(page, 'Rent November').focus();
    await page.keyboard.press('Enter');
    await expect(dialogs).toBeVisible();
    await expect.poll(() => dialogs.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    // Tab goes round in the dialog.
    for (let press = 0; press < 8; press += 1) await page.keyboard.press('Tab');
    expect(await dialogs.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    // Escape closes the dialog alone, although the toast opened last.
    await picker(page, 'Rent November').click();
    await option(page, 'Groceries').click();
    await expect(toast(page).getByText('Moved to Groceries', { exact: true })).toBeVisible();
    await expect(picker(page, 'Rent November')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialogs).toHaveCount(0);
    await expect(toast(page).getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect(opener(page, 'Rent November')).toBeFocused();
  });

  test('under No category the dialog keeps the booking whose row has left, through Undo and a second choice', async ({ page }) => {
    const text = 'Rent November';
    const { writes } = await openPage(page, taggingApi({ today, goals: [holiday] }).handlers);
    await showUncategorized(page);
    await opener(page, text).click();
    await picker(page, text).click();
    await option(page, 'Groceries').click();
    await expect(rowOf(page, text)).toHaveCount(0);
    await expect(picker(page, text)).toHaveAccessibleName(`Category of ${named(rent)}: Groceries. Change`);

    // The Undo of a second choice goes back to the first, with the row still gone.
    await picker(page, text).click();
    await option(page, 'Housing').click();
    await expect(toast(page).getByText('Moved to Housing', { exact: true })).toBeVisible();
    await expect(picker(page, text)).toHaveAccessibleName(`Category of ${named(rent)}: Housing. Change`);
    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect(picker(page, text)).toHaveAccessibleName(`Category of ${named(rent)}: Groceries. Change`);
    await expect(details(page, text)).toBeVisible();
    await expect(picker(page, text)).toBeFocused();
    expect(puts(writes).at(-1)).toEqual({ bookings: [rent.id], categoryId: categoryId('Groceries') });

    // A goal chosen now stays too.
    await details(page, text)
      .getByRole('button', { name: /to a goal$/ })
      .click();
    await option(page, 'Holiday').click();
    const goal = details(page, text).getByRole('button', { name: /^Goal of .*: Holiday\. Change$/ });
    await expect(goal).toBeVisible();
    await expect.poll(() => writes.filter(({ path }) => path === '/api/goals/tags').length).toBe(1);
    await page.waitForTimeout(500);
    await expect(goal).toBeVisible();

    await picker(page, text).click();
    await page.getByRole('button', { name: 'Remove category' }).click();
    await expect(rowOf(page, text)).toHaveCount(1);
    await expect(picker(page, text)).toHaveAccessibleName(`Add a category to ${named(rent)}`);
  });

  test('the first Undo brings the row back, and without the row the focus goes to the one in its place', async ({ page }) => {
    const text = 'Rent November';
    await openPage(page);
    await showUncategorized(page);
    await opener(page, text).click();
    await picker(page, text).click();
    await option(page, 'Groceries').click();
    await expect(rowOf(page, text)).toHaveCount(0);
    const undo = toast(page).getByRole('button', { name: 'Undo' });
    // By keyboard: F8 moves to the notifications.
    await expect(undo).toBeVisible();
    await page.keyboard.press('F8');
    await undo.focus();
    await page.keyboard.press('Enter');
    await expect(rowOf(page, text)).toHaveCount(1);
    await expect(details(page, text)).toBeVisible();
    await expect(picker(page, text)).toHaveAccessibleName(`Add a category to ${named(rent)}`);
    await expect(picker(page, text)).toBeFocused();

    await picker(page, text).click();
    await option(page, 'Groceries').click();
    await expect(rowOf(page, text)).toHaveCount(0);
    await details(page, text).getByRole('button', { name: 'Close' }).click();
    await expect(rowPicker(page, 'Refund Testshop Online')).toBeFocused();
  });

  test('Escape closes an open picker first, and the toast while the focus is in it', async ({ page }) => {
    const text = 'Rent November';
    await openPage(page);
    const undo = toast(page).getByRole('button', { name: 'Undo' });
    const search = page.getByRole('combobox', { name: 'Find or create a category' });
    await opener(page, text).click();
    await picker(page, text).click();
    await option(page, 'Groceries').click();
    await expect(undo).toBeVisible();
    await picker(page, text).click();
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(details(page, text)).toBeVisible();
    await expect(undo).toBeVisible();

    await undo.focus();
    await page.keyboard.press('Escape');
    await expect(toast(page)).toHaveCount(0);
    await expect(details(page, text)).toBeVisible();

    // The same for a toast that was there before the dialog.
    await details(page, text).getByRole('button', { name: 'Close' }).click();
    await rowPicker(page, text).click();
    await option(page, 'Housing').click();
    await expect(undo).toBeVisible();
    await opener(page, text).click();
    await expect(details(page, text)).toBeVisible();
    await undo.focus();
    await page.keyboard.press('Escape');
    await expect(toast(page)).toHaveCount(0);
    await expect(details(page, text)).toBeVisible();
  });

  test('the wheel beside the dialog leaves the page where it is', async ({ page }) => {
    await openPage(page);
    await opener(page, 'Rent November').click();
    await expect(details(page, 'Rent November')).toBeVisible();
    const scrolled = () => page.evaluate(() => window.scrollY);
    const before = await scrolled();
    await page.mouse.move(700, 20);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    expect(await scrolled()).toBe(before);
    // Nor does it over the dialog, beside the part that scrolls.
    await details(page, 'Rent November').getByRole('button', { name: 'Close' }).hover();
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    expect(await scrolled()).toBe(before);
    await page.keyboard.press('Escape');
    await expect(details(page, 'Rent November')).toHaveCount(0);
    await page.mouse.wheel(0, -400);
    await expect.poll(scrolled).not.toBe(before);
  });

  test('a category that is not saved leaves the dialog and the row as they were', async ({ page }) => {
    const text = 'Rent November';
    await openPage(page, { 'PUT /api/categories/assignments': () => ({ status: 500, json: { error: 'internalError' } }) });
    await showUncategorized(page);
    await opener(page, text).click();
    await picker(page, text).click();
    await option(page, 'Groceries').click();
    await expect(toast(page).getByText(`Nothing was moved. ${messageFor('internalError')}`, { exact: true })).toBeVisible();
    await expect(details(page, text)).toBeVisible();
    await expect(picker(page, text)).toHaveAccessibleName(`Add a category to ${named(rent)}`);
    await expect(rowOf(page, text)).toHaveCount(1);
  });

  test('a suggestion is accepted and an automatic category confirmed in the dialog, which keeps the focus', async ({ page }) => {
    const text = 'Rent November';
    const other = 'Bookshop Example';
    const api = categoryApi({ today });
    const groceries = categoryId('Groceries') ?? '';
    api.sort({
      suggested: { [rent.id]: groceries },
      set: { [booked(other).id]: { categoryId: groceries, source: 'model' } },
    });
    await openPage(page, api.handlers);
    await opener(page, text).click();
    await details(page, text)
      .getByRole('button', { name: `Move ${named(rent)} to Groceries` })
      .click();
    await expect(picker(page, text)).toHaveAccessibleName(`Category of ${named(rent)}: Groceries. Change`);
    await expect(picker(page, text)).toBeFocused();
    await details(page, text).getByRole('button', { name: 'Close' }).click();

    await opener(page, other).click();
    await details(page, other)
      .getByRole('button', { name: /^Confirm Groceries for / })
      .click();
    await expect(toast(page).getByText('Confirmed', { exact: true })).toBeVisible();
    await expect(details(page, other).getByText('Automatic', { exact: true })).toHaveCount(0);
    await expect(picker(page, other)).toBeFocused();
  });

  test('a pending entry opens without a category, and leaves out what the bank did not send', async ({ page }) => {
    await openPage(page, taggingApi({ today, goals: [holiday] }).handlers);
    await opener(page, 'No description').click();
    const dialog = details(page, 'No description');
    await expect(dialog.getByText('Pending', { exact: true })).toBeVisible();
    expect(await fields(page, 'No description')).toEqual([
      `Amount: ${formatAmount('-1250', 'EUR', locale)}`,
      'Account: Alpha Everyday Account',
      `Value date: ${formatFullDay('2026-11-16', locale)}`,
    ]);
    await expect(dialog.getByRole('button')).toHaveCount(1);
  });

  test('an open pending entry stays as it was when a sync puts another one in its place', async ({ page }) => {
    const list = categoryApi({ today }).handlers['GET /api/transactions'];
    let synced = false;
    await openPage(page, {
      'GET /api/transactions': async (request) => {
        const reply = (await list?.(request)) ?? { status: 500 };
        if (!synced) return reply;
        return JSON.parse(JSON.stringify(reply).replaceAll('"Testshop Online"', '"Other Shop"').replaceAll('"-2499"', '"-99999"'));
      },
    });
    const text = 'Testshop Online';
    await opener(page, text).click();
    const before = await fields(page, text);
    synced = true;
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(rowOf(page, 'Other Shop')).toHaveCount(1);
    await expect(details(page, text)).toBeVisible();
    expect(await fields(page, text)).toEqual(before);
  });
});

test('on a phone the dialog fits the screen, only its content scrolls and Close stays in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const long = `Testmarkt ${'Unzertrennlich'.repeat(6)} ${'Verwendungszweck und Kundennummer '.repeat(25)}`.trim();
  const api = categoryApi({ today });
  const list = api.handlers['GET /api/transactions'];
  await openPage(page, {
    ...api.handlers,
    'GET /api/transactions': async (request) => JSON.parse(JSON.stringify(await list?.(request)).replaceAll('Rent November', long)),
  });
  await opener(page, long).click();
  const dialog = details(page, long);
  const close = dialog.getByRole('button', { name: 'Close' });
  await expect(dialog).toBeVisible();
  await picker(page, long).scrollIntoViewIfNeeded();
  await expect(picker(page, long)).toBeInViewport();
  await expect(close).toBeInViewport({ ratio: 1 });
  const box = await dialog.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(600);
  expect(
    await dialog.evaluate((element) =>
      [element, ...element.querySelectorAll('section')].map((part) => part.scrollWidth - part.clientWidth),
    ),
  ).toEqual([0, 0]);
  expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 700 } });

  test('a swipe beside the dialog leaves the page where it is', async ({ page }) => {
    await openPage(page);
    await opener(page, 'Rent November').click();
    await expect(details(page, 'Rent November')).toBeVisible();
    const scrolled = () => page.evaluate(() => window.scrollY);
    const before = await scrolled();
    const cdp = await page.context().newCDPSession(page);
    const at = (y: number) => [{ x: 200, y }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(90) });
    for (let y = 80; y >= 10; y -= 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    expect(await scrolled()).toBe(before);
  });
});
