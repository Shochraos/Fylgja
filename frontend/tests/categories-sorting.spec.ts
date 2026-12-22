import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatDay } from '../src/lib/format';
import { fixtureCategories, fixtureEntries, fixturePreferences, type TransactionsResponse } from './support/fixtures';
import { type MockApi, type MockHandler, type MockReply, type MockRequest, mockApi, type SortedBookings } from './support/mock-api';
import { sortingApi } from './support/sorting-api';

// Automatic categories and suggestions in the transactions table on a pinned
// 18 Nov 2026: the row, Undo, the filter and the selection bar.

const today = '2026-11-18';
const november = fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today);
const internalError: MockReply = { status: 500, json: { error: 'internalError' } };
const assignmentRoute = 'PUT /api/categories/assignments';

function booked(text: string) {
  const entry = november.find((item) => item.kind === 'booked' && item.description === text);
  if (entry === undefined || entry.kind !== 'booked') throw new Error(`No booked entry "${text}".`);
  return entry;
}

function categoryId(name: string): string {
  const category = fixtureCategories.categories.find((item) => item.name === name);
  if (category === undefined) throw new Error(`No category "${name}".`);
  return category.id;
}

const rent = booked('Rent November');
const clothes = booked('Testkleidung Shop');
const books = booked('Bookshop Example');
const cinema = booked('Testkino Ticket');
const hardware = booked('Hardware Example Store');
const ticket = booked('Testbahn Ticket');

const sorted: SortedBookings = {
  set: {
    [rent.id]: { categoryId: categoryId('Housing'), source: 'payee' },
    [clothes.id]: { categoryId: categoryId('Housing'), source: 'payee' },
    [books.id]: { categoryId: categoryId('Subscriptions'), source: 'model' },
  },
  suggested: { [cinema.id]: categoryId('Eating out'), [hardware.id]: categoryId('Housing') },
};

const card = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Transactions' });
const heading = (page: Page) => card(page).getByRole('heading', { name: 'Transactions' });
const bodyRows = (page: Page) => card(page).getByRole('table').getByRole('rowgroup').nth(1).getByRole('row');
const rowOf = (page: Page, text: string) => bodyRows(page).filter({ has: page.getByText(text, { exact: true }) });
const named = (text: string) => `${text}, ${formatDay(booked(text).bookingDate, fixturePreferences.locale, today)}`;
/** The controls of a row's category, whichever of its two places shows at this width. */
const picker = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: /^(Category of|Add a category to) / });
const badge = (page: Page, text: string) => rowOf(page, text).getByText('Automatic', { exact: true }).filter({ visible: true });
const confirm = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: /^Confirm / });
const chip = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: /^Move / });
const options = (page: Page) => page.getByRole('dialog').getByRole('option');
const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
const undo = (page: Page) => toast(page).getByRole('button', { name: 'Undo' });
const selection = (page: Page) => card(page).getByRole('region', { name: 'Selection' });
const filter = (page: Page, label: string) =>
  card(page)
    .getByRole('radiogroup', { name: 'Show' })
    .getByRole('radio', { name: new RegExp(`^${label} `) });
const assigned = (writes: readonly MockRequest[]) =>
  writes.filter(({ path }) => path === '/api/categories/assignments').map(({ body }) => body);

const expectToast = (page: Page, text: string) => expect(toast(page).getByText(text, { exact: true })).toBeVisible();
const expectPicker = (page: Page, text: string, category: string | null) =>
  expect(picker(page, text)).toHaveAccessibleName(
    category === null ? `Add a category to ${named(text)}` : `Category of ${named(text)}: ${category}. Change`,
  );

async function openPage(page: Page, handlers: MockApi) {
  await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
  const mocked = await mockApi(page, handlers);
  await page.goto('/categories');
  await expect(bodyRows(page)).toHaveCount(25);
  return mocked;
}

/** `handlers` with the assignments answered by `answer`, which gets the original handler. */
function assigning(handlers: MockApi, answer: (request: MockRequest, original: MockHandler) => ReturnType<MockHandler>): MockApi {
  const original = handlers[assignmentRoute];
  if (original === undefined) throw new Error('The mock answers the assignments.');
  return { ...handlers, [assignmentRoute]: (request) => answer(request, original) };
}

/** `handlers` whose assignments wait until `release` is called. */
function held(handlers: MockApi) {
  let release: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = assigning(handlers, async (request, original) => {
    await opened;
    return original(request);
  });
  return { handlers: waiting, release: () => release() };
}

async function pressWith(page: Page, button: Locator, key: 'Enter' | 'Space') {
  await button.focus();
  await page.keyboard.press(key);
}

test.describe('automatic categories in the transactions table', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Confirm makes an automatic category the user’s own, and the focus goes to the picker', async ({ page }) => {
    const api = sortingApi({ today, sorted });
    const slow = held(api.handlers);
    const { writes } = await openPage(page, slow.handlers);
    await expectPicker(page, 'Rent November', 'Housing');
    await expect(badge(page, 'Rent November')).toBeVisible();
    await expect(confirm(page, 'Rent November')).toHaveAccessibleName(`Confirm Housing for ${named('Rent November')}`);
    // A category of the user's own has neither.
    await expectPicker(page, 'Pizzeria Beispiel', 'Eating out');
    await expect(badge(page, 'Pizzeria Beispiel')).toHaveCount(0);
    await expect(confirm(page, 'Pizzeria Beispiel')).toHaveCount(0);

    await pressWith(page, confirm(page, 'Rent November'), 'Enter');
    await expect(confirm(page, 'Rent November')).toHaveAttribute('aria-disabled', 'true');
    await expect(confirm(page, 'Rent November')).toBeFocused();
    await expect(confirm(page, 'Bookshop Example')).not.toHaveAttribute('aria-disabled');
    await page.keyboard.press('Enter');
    slow.release();
    await expectToast(page, 'Confirmed');
    await expect(undo(page)).toHaveCount(0);
    await expect(badge(page, 'Rent November')).toHaveCount(0);
    await expect(confirm(page, 'Rent November')).toHaveCount(0);
    await expect(picker(page, 'Rent November')).toBeFocused();
    await expectPicker(page, 'Rent November', 'Housing');
    expect(assigned(writes)).toEqual([{ bookings: [rent.id], categoryId: categoryId('Housing') }]);
  });

  test('picking the automatic category again confirms it too, and a refused Confirm keeps the row as it was', async ({ page }) => {
    let failing = false;
    const api = sortingApi({ today, sorted });
    const { writes } = await openPage(
      page,
      assigning(api.handlers, (request, original) => (failing ? internalError : original(request))),
    );
    await picker(page, 'Rent November').click();
    await options(page).filter({ hasText: 'Housing' }).click();
    await expectToast(page, 'Confirmed');
    await expect(badge(page, 'Rent November')).toHaveCount(0);
    await expect(picker(page, 'Rent November')).toBeFocused();
    // The user's own category is no news.
    await picker(page, 'Rent November').click();
    await options(page).filter({ hasText: 'Housing' }).click();
    await expect(options(page)).toHaveCount(0);
    expect(assigned(writes)).toEqual([{ bookings: [rent.id], categoryId: categoryId('Housing') }]);

    failing = true;
    await pressWith(page, confirm(page, 'Bookshop Example'), 'Enter');
    await expectToast(page, `Nothing was confirmed. ${messageFor('internalError')}`);
    await expect(undo(page)).toHaveCount(0);
    await expect(badge(page, 'Bookshop Example')).toBeVisible();
    await expect(confirm(page, 'Bookshop Example')).not.toHaveAttribute('aria-disabled');
    await expect(confirm(page, 'Bookshop Example')).toBeFocused();
  });

  test('a suggestion is accepted with one click and undone, and the plus picks another category', async ({ page }) => {
    const api = sortingApi({ today, sorted });
    const slow = held(api.handlers);
    const { writes } = await openPage(page, slow.handlers);
    await expect(chip(page, 'Testkino Ticket')).toHaveText('Eating out?');
    await expect(chip(page, 'Testkino Ticket')).toHaveAccessibleName(`Move ${named('Testkino Ticket')} to Eating out`);
    await expectPicker(page, 'Testkino Ticket', null);
    await expect(picker(page, 'Testkino Ticket')).toHaveText('');
    await expect(picker(page, 'Interest Alpha Savings Account')).toHaveText('Add category');
    await expect(chip(page, 'Interest Alpha Savings Account')).toHaveCount(0);

    await pressWith(page, chip(page, 'Testkino Ticket'), 'Enter');
    await expect(chip(page, 'Testkino Ticket')).toHaveAttribute('aria-disabled', 'true');
    await expect(chip(page, 'Testkino Ticket')).toBeFocused();
    await page.keyboard.press('Enter');
    slow.release();
    await expectToast(page, 'Moved to Eating out');
    await expectPicker(page, 'Testkino Ticket', 'Eating out');
    await expect(picker(page, 'Testkino Ticket')).toBeFocused();
    await expect(chip(page, 'Testkino Ticket')).toHaveCount(0);
    await expect(badge(page, 'Testkino Ticket')).toHaveCount(0);

    await pressWith(page, undo(page), 'Enter');
    await expect(chip(page, 'Testkino Ticket')).toHaveText('Eating out?');
    await expect(picker(page, 'Testkino Ticket')).toBeFocused();

    await page.keyboard.press('Enter');
    await options(page).filter({ hasText: 'Transport' }).click();
    await expectToast(page, 'Moved to Transport');
    await expectPicker(page, 'Testkino Ticket', 'Transport');
    await expect(picker(page, 'Testkino Ticket')).toBeFocused();
    expect(assigned(writes)).toEqual(
      ['Eating out', null, 'Transport'].map((name) => ({ bookings: [cinema.id], categoryId: name === null ? null : categoryId(name) })),
    );
    expect(api.categories.refusals().size).toBe(0);
  });

  test('a row that a later read drops leaves the focus and the page where they are', async ({ page }) => {
    let dropped = false;
    const { handlers } = sortingApi({ today, sorted });
    const list = handlers['GET /api/transactions'] as MockHandler;
    await openPage(page, {
      ...handlers,
      'GET /api/transactions': async (request) => {
        const reply = await list(request);
        const answer = reply.json as TransactionsResponse;
        const kept = answer.transactions.filter(({ description }) => !dropped || description !== 'Pizzeria Beispiel');
        return { ...reply, json: { ...answer, transactions: kept } satisfies TransactionsResponse };
      },
    });
    await picker(page, 'Pizzeria Beispiel').click();
    await options(page).filter({ hasText: 'Housing' }).click();
    await expectToast(page, 'Moved to Housing');
    await expect(picker(page, 'Pizzeria Beispiel')).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, 0));
    // An empty place: nothing there takes the focus.
    await page.getByRole('main').click({ position: { x: 4, y: 4 } });
    const focusedBody = () => page.evaluate(() => document.activeElement === document.body);
    expect(await focusedBody()).toBe(true);

    dropped = true;
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(bodyRows(page)).toHaveCount(24);
    expect(await focusedBody()).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('a suggestion of a category that is gone shows no chip', async ({ page }) => {
    const categories = fixtureCategories.categories.filter(({ name }) => name !== 'Eating out');
    await openPage(page, {
      ...sortingApi({ today, sorted }).handlers,
      'GET /api/categories': () => ({ status: 200, json: { categories } }),
    });
    await expect(chip(page, 'Hardware Example Store')).toHaveText('Housing?');
    await expect(picker(page, 'Testkino Ticket')).toHaveText('Add category');
    await expect(chip(page, 'Testkino Ticket')).toHaveCount(0);
  });

  test('Undo of a removed or moved category puts every row back with who had chosen it', async ({ page }) => {
    const api = sortingApi({ today, sorted });
    const { writes } = await openPage(page, api.handlers);
    await picker(page, 'Rent November').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove category' }).click();
    await expectToast(page, 'Category removed');
    await expectPicker(page, 'Rent November', null);
    await expect(chip(page, 'Rent November')).toHaveCount(0);
    expect([...api.categories.refusals()]).toEqual([rent.id]);
    await undo(page).click();
    await expect(badge(page, 'Rent November')).toBeVisible();
    await expect(picker(page, 'Rent November')).toBeFocused();
    expect(api.categories.refusals().size).toBe(0);

    // One row of each kind; the model's stands in the target category already.
    for (const text of ['Rent November', 'Bookshop Example', 'Testbahn Ticket', 'Testkino Ticket'])
      await rowOf(page, text).getByRole('checkbox').check();
    await selection(page).getByRole('button', { name: 'Set category' }).click();
    await options(page).filter({ hasText: 'Subscriptions' }).click();
    await expectToast(page, '4 moved to Subscriptions');
    await expect(badge(page, 'Bookshop Example')).toHaveCount(0);
    const before = assigned(writes).length;
    await undo(page).click();
    await expect.poll(() => assigned(writes).length).toBe(before + 4);
    expect(assigned(writes).slice(before)).toEqual(
      expect.arrayContaining([
        { bookings: [rent.id], categoryId: categoryId('Housing'), source: 'payee' },
        { bookings: [books.id], categoryId: categoryId('Subscriptions'), source: 'model' },
        { bookings: [ticket.id], categoryId: categoryId('Transport') },
        { bookings: [cinema.id], categoryId: null },
      ]),
    );
    await expectPicker(page, 'Rent November', 'Housing');
    await expect(badge(page, 'Rent November')).toBeVisible();
    await expect(badge(page, 'Bookshop Example')).toBeVisible();
    await expectPicker(page, 'Testbahn Ticket', 'Transport');
    await expect(badge(page, 'Testbahn Ticket')).toHaveCount(0);
    await expect(chip(page, 'Testkino Ticket')).toHaveText('Eating out?');
    expect(api.categories.refusals().size).toBe(0);
  });

  test('the Automatic filter lists them, and confirming one after another keeps the focus in the list', async ({ page }) => {
    await openPage(page, sortingApi({ today, sorted }).handlers);
    await expect(card(page).getByRole('radiogroup', { name: 'Show' }).getByRole('radio')).toHaveText([
      `All ${november.length}`,
      'No category 6',
      'Automatic 3',
      'Pending 2',
    ]);
    await filter(page, 'Automatic').click();
    await expect(bodyRows(page)).toHaveCount(3);
    // Newest first: the row below takes the place of a confirmed one, then the last row that is left, then the heading.
    await pressWith(page, confirm(page, 'Rent November'), 'Enter');
    await expect(bodyRows(page)).toHaveCount(2);
    await expect(picker(page, 'Bookshop Example')).toBeFocused();
    await pressWith(page, confirm(page, 'Bookshop Example'), 'Enter');
    await expect(bodyRows(page)).toHaveCount(1);
    await expect(picker(page, 'Testkleidung Shop')).toBeFocused();
    await pressWith(page, confirm(page, 'Testkleidung Shop'), 'Enter');
    await expect(card(page).getByRole('heading', { name: 'No automatic categories' })).toBeVisible();
    await expect(heading(page)).toBeFocused();
  });

  test('the selection bar confirms the automatic rows among the ticked ones, one request per category', async ({ page }) => {
    let refused: string | null = categoryId('Subscriptions');
    const api = sortingApi({ today, sorted });
    const { writes } = await openPage(
      page,
      assigning(api.handlers, (request, original) =>
        (request.body as { categoryId: string | null }).categoryId === refused ? internalError : original(request),
      ),
    );
    const bar = selection(page);
    const button = bar.getByRole('button', { name: 'Confirm', exact: true });
    for (const text of ['Testbahn Ticket', 'Testkino Ticket']) await rowOf(page, text).getByRole('checkbox').check();
    await expect(bar.getByText('2 selected', { exact: true })).toBeVisible();
    await expect(button).toHaveCount(0);
    for (const text of ['Rent November', 'Bookshop Example', 'Testkleidung Shop']) await rowOf(page, text).getByRole('checkbox').check();
    await button.click();
    await expectToast(page, `2 of 3 confirmed. ${messageFor('internalError')}`);
    await expect(undo(page)).toHaveCount(0);
    await expect(bar.getByText('5 selected', { exact: true })).toBeVisible();
    expect(assigned(writes)).toEqual([
      { bookings: [clothes.id, rent.id], categoryId: categoryId('Housing') },
      { bookings: [books.id], categoryId: categoryId('Subscriptions') },
    ]);
    await expect(badge(page, 'Rent November')).toHaveCount(0);
    await expect(badge(page, 'Bookshop Example')).toBeVisible();

    refused = null;
    await button.click();
    await expectToast(page, 'Confirmed');
    await expect(bar).toHaveCount(0);
    await expect(heading(page)).toBeFocused();
    await expect(badge(page, 'Bookshop Example')).toHaveCount(0);

    await openPage(page, sortingApi({ today, sorted }).handlers);
    await card(page).getByRole('checkbox', { name: 'Select all transactions on this page' }).check();
    await button.click();
    await expectToast(page, '3 confirmed');
    await expect(bar).toHaveCount(0);
  });
});

test('on a phone the filters stand two by two, and an automatic and a suggested row fit under their description', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { handlers } = sortingApi({ today, sorted });
  const list = handlers['GET /api/transactions'] as MockHandler;
  await openPage(page, {
    ...handlers,
    'GET /api/transactions': async (request) => {
      const reply = await list(request);
      const answer = { ...(reply.json as TransactionsResponse), counts: { all: 987, uncategorized: 654, automatic: 321, pending: 100 } };
      return { ...reply, json: answer satisfies TransactionsResponse };
    },
  });
  const boxes = await Promise.all(
    ['All', 'No category', 'Automatic', 'Pending'].map(async (label) => {
      const box = await filter(page, label).boundingBox();
      if (box === null) throw new Error(`${label} has no box.`);
      return box;
    }),
  );
  const [all, uncategorized, automatic, pending] = boxes as [Box, Box, Box, Box];
  expect(uncategorized.y).toBe(all.y);
  expect(pending.y).toBe(automatic.y);
  expect(automatic.y).toBeGreaterThanOrEqual(all.y + all.height - 1);
  expect(automatic.x).toBe(all.x);
  expect(new Set(boxes.map(({ width }) => Math.round(width))).size).toBe(1);

  for (const control of [
    badge(page, 'Rent November'),
    confirm(page, 'Rent November'),
    chip(page, 'Testkino Ticket'),
    picker(page, 'Testkino Ticket'),
  ])
    await expect(control).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const overflow = await card(page)
    .getByRole('table')
    .evaluate((table) => table.scrollWidth - (table.parentElement?.clientWidth ?? 0));
  expect(overflow).toBeLessThanOrEqual(0);
});

test('on a tablet a long category name leaves the description readable', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  const long = 'Versicherungen, Rücklagen und laufende Nebenkosten der Wohnung';
  const categories = fixtureCategories.categories.map((item) => (item.name === 'Housing' ? { ...item, name: long } : item));
  await openPage(page, {
    ...sortingApi({ today, sorted }).handlers,
    'GET /api/categories': () => ({ status: 200, json: { categories } }),
  });
  await expect(chip(page, 'Hardware Example Store')).toHaveText(`${long}?`);
  await expectPicker(page, 'Rent November', long);
  for (const text of ['Hardware Example Store', 'Rent November'])
    await expect(rowOf(page, text).getByTitle(long, { exact: true }).filter({ visible: true })).toHaveText(long);
  const description = await rowOf(page, 'Rent November').getByRole('cell').nth(2).boundingBox();
  expect(description?.width).toBeGreaterThan(250);
  const overflow = await card(page)
    .getByRole('table')
    .evaluate((table) => table.scrollWidth - (table.parentElement?.clientWidth ?? 0));
  expect(overflow).toBeLessThanOrEqual(0);
});

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;
