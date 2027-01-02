import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatDay } from '../src/lib/format';
import { fixtureCategories, fixtureEntries, fixtureMe } from './support/fixtures';
import { categoryApi, type MockApi, type MockHandler, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// Assigning categories on the Categories page against the stateful category
// mock on a pinned 18 Nov 2026: the picker by keyboard, Remove category,
// creating from the search text, the bulk bar, undo per toast and the toasts'
// failure texts, and the page reading its spending and table again.

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');
const { locale } = fixtureMe.preferences;

const november = fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today);

/** The booked entry of November whose description is `text` (unique on page 1). */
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

const pizzeria = booked('Pizzeria Beispiel');
const rent = booked('Rent November');
const ticket = booked('Testbahn Ticket');
const transferIn = booked('Transfer from Alpha Savings Account');

const card = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Transactions' });
const bodyRows = (page: Page) => card(page).getByRole('table').getByRole('rowgroup').nth(1).getByRole('row');
const rowOf = (page: Page, text: string) => bodyRows(page).filter({ has: page.getByText(text, { exact: true }) });
const day = (entry: { readonly bookingDate: string }) => formatDay(entry.bookingDate, locale, today);
/** The row's category picker, whichever of its two cells shows at this width. */
const picker = (page: Page, text: string) =>
  rowOf(page, text).getByRole('button', { name: new RegExp(`^(Category of|Add a category to) ${text},`) });
const combobox = (page: Page) =>
  page.getByRole('dialog').filter({ has: page.getByRole('combobox', { name: 'Find or create a category' }) });
/** The toast showing: an item of the notifications list (Radix announces its text apart). */
const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
const selection = (page: Page) => card(page).getByRole('region', { name: 'Selection' });

const categoryWrites = (writes: readonly MockRequest[]) => writes.filter((write) => write.path.startsWith('/api/categories'));
const puts = (writes: readonly MockRequest[]) =>
  writes.filter((write) => write.method === 'PUT' && write.path === '/api/categories/assignments');

async function openPage(page: Page, overrides: Partial<MockApi> = {}) {
  await page.clock.setFixedTime(now);
  const mocked = await mockApi(page, { ...categoryApi({ today }).handlers, ...overrides });
  await page.goto('/categories');
  await expect(bodyRows(page)).toHaveCount(25);
  return mocked;
}

/** The handler of `key` in a fresh category mock wrapped by `change`, which may answer instead. */
function wrapped(
  api: ReturnType<typeof categoryApi>,
  key: string,
  change: (request: MockRequest, fallback: MockHandler) => MockReply | Promise<MockReply>,
) {
  const handler = api.handlers[key];
  if (handler === undefined) throw new Error(`The category mock answers ${key}.`);
  return (request: MockRequest) => change(request, handler);
}

async function expectCategory(page: Page, text: string, name: string | null) {
  const entry = booked(text);
  const button = picker(page, text);
  await expect(button).toHaveAccessibleName(
    name === null ? `Add a category to ${text}, ${day(entry)}` : `Category of ${text}, ${day(entry)}: ${name}. Change`,
  );
}

test.describe('assigning categories', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the picker works by keyboard, and Undo puts the category back', async ({ page }) => {
    // The toast and the popover set only style attributes, which the page CSP admits.
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    const { writes } = await openPage(page);
    await expectCategory(page, 'Pizzeria Beispiel', 'Eating out');

    await picker(page, 'Pizzeria Beispiel').focus();
    await page.keyboard.press('Enter');
    const input = page.getByRole('combobox', { name: 'Find or create a category' });
    await expect(input).toBeFocused();
    // The list starts on the current category; one down is the next by name.
    await expect(combobox(page).getByRole('option', { name: 'Eating out' })).toHaveAttribute('data-checked', 'true');
    await expect(combobox(page).getByRole('option', { name: 'Transfer' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(combobox(page).getByRole('option', { name: 'Groceries' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');

    await expect(toast(page).getByText('Moved to Groceries', { exact: true })).toBeVisible();
    await expect(combobox(page)).toHaveCount(0);
    await expectCategory(page, 'Pizzeria Beispiel', 'Groceries');
    await expect(picker(page, 'Pizzeria Beispiel')).toBeFocused();
    expect(categoryWrites(writes).map(({ method, body }) => ({ method, body }))).toEqual([
      { method: 'PUT', body: { bookings: [pizzeria.id], categoryId: categoryId('Groceries') } },
    ]);

    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => puts(writes).length).toBe(2);
    expect(puts(writes)[1]?.body).toEqual({ bookings: [pizzeria.id], categoryId: categoryId('Eating out') });
    await expectCategory(page, 'Pizzeria Beispiel', 'Eating out');
    await expect(toast(page)).toHaveCount(0);
    expect(violations).toEqual([]);
  });

  test('Undo by keyboard returns the focus to the restored row', async ({ page }) => {
    const { writes } = await openPage(page);
    await picker(page, 'Pizzeria Beispiel').click();
    await combobox(page).getByRole('option', { name: 'Groceries' }).click();
    const undo = toast(page).getByRole('button', { name: 'Undo' });
    await expect(undo).toBeVisible();
    // The closed combobox has handed the focus back to the picker.
    await expect(picker(page, 'Pizzeria Beispiel')).toBeFocused();

    await undo.focus();
    await expect(undo).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => puts(writes).length).toBe(2);
    await expect(toast(page)).toHaveCount(0);
    await expect(picker(page, 'Pizzeria Beispiel')).toBeFocused();
    await expectCategory(page, 'Pizzeria Beispiel', 'Eating out');
  });

  test('Undo returns the focus to the heading when the restored row is not listed', async ({ page }) => {
    const { writes } = await openPage(page);
    await card(page)
      .getByRole('radiogroup', { name: 'Show' })
      .getByRole('radio', { name: /^No category/ })
      .click();
    await picker(page, 'Rent November').click();
    await combobox(page).getByRole('option', { name: 'Groceries' }).click();
    // Rent November has a category now: it leaves the No category list, and the row below takes its place and the focus.
    await expect(rowOf(page, 'Rent November')).toHaveCount(0);
    await expect(picker(page, 'Refund Testshop Online')).toBeFocused();

    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => puts(writes).length).toBe(2);
    await expect(card(page).getByRole('heading', { name: 'Transactions' })).toBeFocused();
    await expect(rowOf(page, 'Rent November')).toHaveCount(1);
  });

  test('Remove category returns the booking to Uncategorized', async ({ page }) => {
    const { writes } = await openPage(page);
    await picker(page, 'Testbahn Ticket').click();
    // Transfer is a category to pick; Uncategorized is the Remove button, not an option.
    await expect(combobox(page).getByRole('option', { name: 'Uncategorized' })).toHaveCount(0);
    await combobox(page).getByRole('button', { name: 'Remove category' }).click();

    await expect(toast(page).getByText('Category removed', { exact: true })).toBeVisible();
    await expectCategory(page, 'Testbahn Ticket', null);
    expect(categoryWrites(writes).map(({ body }) => body)).toEqual([{ bookings: [ticket.id], categoryId: null }]);

    // A row without a category offers no Remove button.
    await picker(page, 'Testbahn Ticket').click();
    await expect(combobox(page).getByRole('option', { name: 'Groceries' })).toBeVisible();
    await expect(combobox(page).getByRole('button', { name: 'Remove category' })).toHaveCount(0);
  });

  test('a name nothing matches creates the category in the free hue, then assigns it', async ({ page }) => {
    const { writes } = await openPage(page);
    await picker(page, 'Rent November').click();
    await page.getByRole('combobox', { name: 'Find or create a category' }).fill('Pets');
    await expect(combobox(page).getByText('No category called “Pets”', { exact: true })).toBeVisible();
    await expect(combobox(page).getByRole('option')).toHaveCount(1);
    await page.keyboard.press('Enter');

    await expect(toast(page).getByText('Moved to Pets', { exact: true })).toBeVisible();
    await expectCategory(page, 'Rent November', 'Pets');
    const [create, assign] = categoryWrites(writes);
    // The own categories hold 42, 82, 140, 185 and 330 (Transfer's 110 does not count): 257 is the middle of the widest gap.
    expect(create).toMatchObject({ method: 'POST', path: '/api/categories', body: { name: 'Pets', hue: 257 } });
    expect(assign).toMatchObject({ method: 'PUT', body: { bookings: [rent.id] } });
    expect((assign?.body as { categoryId?: string } | undefined)?.categoryId).toMatch(/^0c000000-/);
    expect(categoryWrites(writes)).toHaveLength(2);
  });

  test('a refused create shows its reason and moves nothing', async ({ page }) => {
    const { writes } = await openPage(page, {
      'POST /api/categories': () => ({ status: 400, json: { error: 'categoryLimitReached' } }),
    });
    await picker(page, 'Rent November').click();
    await page.getByRole('combobox', { name: 'Find or create a category' }).fill('Pets');
    await combobox(page).getByRole('option', { name: 'Create “Pets”' }).click();

    await expect(toast(page).getByText(`Nothing was moved. ${messageFor('categoryLimitReached')}`, { exact: true })).toBeVisible();
    await expect(toast(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(puts(writes)).toHaveLength(0);
    await expectCategory(page, 'Rent November', null);
  });

  test('a failed assignment shows the reason in the toast', async ({ page }) => {
    const { writes } = await openPage(page, {
      'PUT /api/categories/assignments': () => ({ status: 500, json: { error: 'internalError' } }),
    });
    await picker(page, 'Pizzeria Beispiel').click();
    await combobox(page).getByRole('option', { name: 'Housing' }).click();

    await expect(toast(page).getByText(`Nothing was moved. ${messageFor('internalError')}`, { exact: true })).toBeVisible();
    await expect(toast(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(puts(writes)).toHaveLength(1);
    await expectCategory(page, 'Pizzeria Beispiel', 'Eating out');
  });

  test('the bulk bar sets one category for every selected row, and Undo restores each one', async ({ page }) => {
    const api = categoryApi({ today });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = 0;
    const { writes } = await openPage(page, {
      ...api.handlers,
      'PUT /api/categories/assignments': wrapped(api, 'PUT /api/categories/assignments', async (request, fallback) => {
        sent += 1;
        if (sent === 1) await held;
        return fallback(request);
      }),
    });

    for (const text of ['Rent November', 'Testbahn Ticket', 'Transfer from Alpha Savings Account'])
      await rowOf(page, text).getByRole('checkbox').check();
    const bar = selection(page);
    await expect(bar.getByText('3 selected', { exact: true })).toBeVisible();

    const set = bar.getByRole('button', { name: 'Set category' });
    await set.click();
    // The bulk combobox has no Remove button.
    await expect(combobox(page).getByRole('option', { name: 'Groceries' })).toBeVisible();
    await expect(combobox(page).getByRole('button', { name: 'Remove category' })).toHaveCount(0);
    await combobox(page).getByRole('option', { name: 'Transfer' }).click();

    // Busy while the request runs: a second pick cannot start another.
    await expect(set).toHaveAttribute('aria-disabled', 'true');
    await set.click({ force: true });
    await expect(combobox(page)).toHaveCount(0);
    release();

    await expect(toast(page).getByText('3 moved to Transfer', { exact: true })).toBeVisible();
    await expect(bar).toHaveCount(0);
    await expect(card(page).getByRole('heading', { name: 'Transactions' })).toBeFocused();
    expect(sent).toBe(1);
    const forward = puts(writes)[0]?.body as { bookings: string[]; categoryId: string };
    expect(forward.categoryId).toBe(categoryId('Transfer'));
    expect([...forward.bookings].sort()).toEqual([rent.id, ticket.id, transferIn.id].sort());
    for (const text of ['Rent November', 'Testbahn Ticket', 'Transfer from Alpha Savings Account'])
      await expectCategory(page, text, 'Transfer');

    // One request per previous category, Uncategorized included; the row already in Transfer needs none.
    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => puts(writes).length).toBe(3);
    expect(
      puts(writes)
        .slice(1)
        .map(({ body }) => body),
    ).toEqual(
      expect.arrayContaining([
        { bookings: [rent.id], categoryId: null },
        { bookings: [ticket.id], categoryId: categoryId('Transport') },
      ]),
    );
    await expectCategory(page, 'Rent November', null);
    await expectCategory(page, 'Testbahn Ticket', 'Transport');
    await expectCategory(page, 'Transfer from Alpha Savings Account', 'Transfer');
    expect(api.assignments().get(rent.id)).toBeNull();
    expect(api.assignments().get(ticket.id)).toBe(categoryId('Transport'));
  });

  test('an Undo that only partly goes through says how many moved', async ({ page }) => {
    const api = categoryApi({ today });
    await openPage(page, {
      ...api.handlers,
      'PUT /api/categories/assignments': wrapped(api, 'PUT /api/categories/assignments', (request, fallback) =>
        (request.body as { categoryId: string | null }).categoryId === categoryId('Transport')
          ? { status: 404, json: { error: 'notFound' } }
          : fallback(request),
      ),
    });
    for (const text of ['Rent November', 'Testbahn Ticket', 'Transfer from Alpha Savings Account'])
      await rowOf(page, text).getByRole('checkbox').check();
    await selection(page).getByRole('button', { name: 'Set category' }).click();
    await combobox(page).getByRole('option', { name: 'Transfer' }).click();
    await expect(toast(page).getByText('3 moved to Transfer', { exact: true })).toBeVisible();

    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect(toast(page).getByText(`1 of 2 moved. ${messageFor('notFound')}`, { exact: true })).toBeVisible();
    await expect(toast(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await expectCategory(page, 'Rent November', null);
    await expectCategory(page, 'Testbahn Ticket', 'Transfer');
  });

  test('the header checkbox selects the booked rows only, and a page change clears the selection', async ({ page }) => {
    await openPage(page);
    const header = card(page).getByRole('checkbox', { name: 'Select all transactions on this page' });
    const pending = rowOf(page, 'Testshop Online');
    // A booked row has a checkbox and a picker, so their absence on the pending row means something.
    await expect(rowOf(page, 'Pizzeria Beispiel').getByRole('checkbox')).toHaveCount(1);
    await expect(picker(page, 'Pizzeria Beispiel')).toBeVisible();
    await expect(pending).toBeVisible();
    await expect(pending.getByRole('checkbox')).toHaveCount(0);
    // Its description alone, which opens the details.
    await expect(pending.getByRole('button')).toHaveAccessibleName('Testshop Online');

    const bookedOnPage = await bodyRows(page).getByRole('checkbox').count();
    await header.check();
    await expect(selection(page).getByText(`${bookedOnPage} selected`, { exact: true })).toBeVisible();
    expect(bookedOnPage).toBe(23);

    await rowOf(page, 'Pizzeria Beispiel').getByRole('checkbox').uncheck();
    await expect(header).toHaveAttribute('aria-checked', 'mixed');
    await expect(selection(page).getByText(`${bookedOnPage - 1} selected`, { exact: true })).toBeVisible();

    await selection(page).getByRole('button', { name: 'Clear selection' }).click();
    await expect(selection(page)).toHaveCount(0);
    await expect(header).toHaveAttribute('aria-checked', 'false');
    await expect(card(page).getByRole('heading', { name: 'Transactions' })).toBeFocused();

    await rowOf(page, 'Pizzeria Beispiel').getByRole('checkbox').check();
    await expect(selection(page).getByText('1 selected', { exact: true })).toBeVisible();
    await card(page).getByRole('button', { name: 'Next', exact: true }).click();
    await expect(card(page).getByText('Page 2 of 2', { exact: true })).toBeVisible();
    await expect(selection(page)).toHaveCount(0);
  });

  test('after an assignment the page reads its spending and its table again', async ({ page }) => {
    const spending: MockRequest[] = [];
    const listed: MockRequest[] = [];
    const api = categoryApi({ today });
    await page.clock.setFixedTime(now);
    await mockApi(page, {
      ...api.handlers,
      'GET /api/spending': wrapped(api, 'GET /api/spending', (request, fallback) => {
        if (request.query.from === '2026-11-01' && request.query.to === '2026-11-30') spending.push(request);
        return fallback(request);
      }),
      'GET /api/transactions': wrapped(api, 'GET /api/transactions', (request, fallback) => {
        if (request.query.from === '2026-11-01') listed.push(request);
        return fallback(request);
      }),
    });
    await page.goto('/categories');
    await expect(bodyRows(page)).toHaveCount(25);
    await expect.poll(() => spending.length).toBeGreaterThan(0);
    const spendingBefore = spending.length;
    const listedBefore = listed.length;
    expect(listedBefore).toBeGreaterThan(0);

    await picker(page, 'Pizzeria Beispiel').click();
    await combobox(page).getByRole('option', { name: 'Groceries' }).click();
    await expect(toast(page).getByText('Moved to Groceries', { exact: true })).toBeVisible();

    await expect.poll(() => spending.length).toBeGreaterThan(spendingBefore);
    await expect.poll(() => listed.length).toBeGreaterThan(listedBefore);
    await expect(page).toHaveURL(/\/categories$/);
  });
});
