import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount, formatDay } from '../src/lib/format';
import {
  entryDay,
  fixtureEntries,
  fixtureMe,
  fixtureOverview,
  type OverviewResponse,
  type PendingEntry,
  type TransactionsResponse,
} from './support/fixtures';
import { categoryApi, type MockApi, type MockHandler, type MockReply, type MockRequest, mockApi } from './support/mock-api';
import { storedViews } from './support/stored-views';

// The Categories page's transactions card against the mocked API on a pinned
// 18 Nov 2026: the account switcher, the filters and their counts, search,
// the date sort, paging, compact tables, pending rows, the narrow layout,
// the empty and error states and hidden amounts.

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');
const { locale } = fixtureMe.preferences;

const ok = (json: unknown): MockReply => ({ status: 200, json });

const november = fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today);
const counts = {
  all: november.length,
  uncategorized: november.filter((entry) => entry.kind === 'booked' && entry.categoryId === null).length,
  pending: november.filter((entry) => entry.kind === 'pending').length,
};

const everydayId = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
const savingsId = 'a2b3c4d5-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
const jointId = 'c4d5e6f7-8a9b-4c0d-9e2f-3a4b5c6d7e8f';

const dayMonth = (day: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
/** A period as the page names it: "1–18 November", as the locale writes a range. */
const rangeOf = (from: string, to: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).formatRange(
    new Date(`${from}T00:00:00Z`),
    new Date(`${to}T00:00:00Z`),
  );

const card = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Transactions' });
const table = (page: Page) => card(page).getByRole('table');
/** The body rows: every row but the header's. */
const bodyRows = (page: Page) => table(page).getByRole('rowgroup').nth(1).getByRole('row');
/** The body row whose description is `text`. */
const rowOf = (page: Page, text: string) => bodyRows(page).filter({ has: page.getByText(text, { exact: true }) });

/** The transactions route of a fresh category mock that records every query it answers. */
function recordedTransactions(queries: Record<string, string>[], change?: (reply: MockReply, request: MockRequest) => MockReply) {
  const handler = categoryApi({ today }).handlers['GET /api/transactions'] as MockHandler;
  return async (request: MockRequest): Promise<MockReply> => {
    queries.push({ ...request.query });
    const reply = await handler(request);
    return change === undefined || reply.status !== 200 ? reply : change(reply, request);
  };
}

/** The queries that carry a period: the table's reads (the dashboard's call has none). */
const tableQueries = (queries: readonly Record<string, string>[]) => queries.filter((query) => query.from !== undefined);
const lastQuery = (queries: readonly Record<string, string>[]) => tableQueries(queries).at(-1);

async function openPage(page: Page, overrides: Partial<MockApi> = {}) {
  await page.clock.setFixedTime(now);
  await mockApi(page, { ...categoryApi({ today }).handlers, ...overrides });
  await page.goto('/categories');
}

/** The overview with every account the user owns or co-owns covered from `coveredFrom` to `through`. */
function overviewCovering(coveredFrom: string, through: string): OverviewResponse {
  return {
    ...fixtureOverview,
    banks: fixtureOverview.banks.map((group) => ({
      ...group,
      items: group.items.map((item) => (item.kind === 'account' ? { ...item, coveredFrom, through } : item)),
    })),
  };
}

const withPreferences = (changes: Partial<typeof fixtureMe.preferences>) => () =>
  ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, ...changes } });

test.describe('transactions table', () => {
  // Wide enough for the Date and Category columns beside the docked panel.
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the account switcher steps through all accounts and the bank accounts, wrapping both ways', async ({ page }) => {
    const queries: Record<string, string>[] = [];
    const spending: Record<string, string>[] = [];
    const spendingHandler = categoryApi({ today }).handlers['GET /api/spending'] as MockHandler;
    await openPage(page, {
      'GET /api/transactions': recordedTransactions(queries),
      'GET /api/spending': (request) => {
        spending.push({ ...request.query });
        return spendingHandler(request);
      },
    });
    const transactions = card(page);
    const switcher = transactions.getByRole('combobox', { name: 'Account: All accounts' });

    await expect(transactions.getByRole('heading', { name: 'Transactions' })).toBeVisible();
    await expect(switcher).toBeVisible();
    await expect(transactions.getByText('1 of 4', { exact: true })).toBeAttached();
    await expect(bodyRows(page)).toHaveCount(25);
    expect(lastQuery(queries)?.accounts).toBeUndefined();

    // Back from the first option wraps to the last account.
    await transactions.getByRole('button', { name: 'Previous account' }).click();
    await expect(transactions.getByRole('combobox', { name: 'Account: Alpha Joint Account' })).toBeVisible();
    await expect(transactions.getByText('4 of 4', { exact: true })).toBeAttached();
    await expect.poll(() => lastQuery(queries)?.accounts).toBe(jointId);

    // On from the last account wraps to all accounts.
    await transactions.getByRole('button', { name: 'Next account' }).click();
    await expect(transactions.getByRole('combobox', { name: 'Account: All accounts' })).toBeVisible();
    await expect(transactions.getByText('1 of 4', { exact: true })).toBeAttached();
    await expect.poll(() => lastQuery(queries)?.accounts ?? 'all').toBe('all');

    await transactions.getByRole('button', { name: 'Next account' }).click();
    await expect(transactions.getByRole('combobox', { name: 'Account: Alpha Everyday Account' })).toBeVisible();
    await expect(transactions.getByText('2 of 4', { exact: true })).toBeAttached();
    await expect.poll(() => lastQuery(queries)?.accounts).toBe(everydayId);

    // The select lists the same options, grouped by bank; no depot, manual or viewed account.
    await transactions.getByRole('combobox', { name: 'Account: Alpha Everyday Account' }).click();
    const list = page.getByRole('listbox');
    await expect(list.getByRole('option')).toHaveCount(4);
    await expect(list.getByRole('option').first()).toHaveText('All accounts');
    const login = list.getByRole('group', { name: 'Alpha Household Banking' });
    await expect(login.getByRole('option')).toHaveCount(2);
    await expect(login.getByRole('option', { name: /^Alpha Everyday Account/ })).toBeVisible();
    await expect(login.getByRole('option', { name: /^Alpha Savings Account/ })).toBeVisible();
    await expect(list.getByRole('group', { name: 'ING' }).getByRole('option', { name: /^Alpha Joint Account/ })).toBeVisible();
    for (const name of ['Alpha Depot', 'Alpha Broker', 'Alpha Savings Box', 'Beta Holiday Account']) {
      await expect(list.getByRole('option', { name: new RegExp(name) })).toHaveCount(0);
    }

    await login.getByRole('option', { name: /^Alpha Savings Account/ }).click();
    await expect(transactions.getByRole('combobox', { name: 'Account: Alpha Savings Account' })).toBeVisible();
    await expect(transactions.getByText('3 of 4', { exact: true })).toBeAttached();
    await expect.poll(() => lastQuery(queries)?.accounts).toBe(savingsId);
    const savingsRows = november.filter((entry) => entry.account.id === savingsId);
    await expect(bodyRows(page)).toHaveCount(savingsRows.length);

    // The charts keep their own accounts: every owned one but the savings account.
    expect(spending.length).toBeGreaterThan(0);
    expect(spending.every((query) => query.accounts === `${everydayId},${jointId}`)).toBe(true);
  });

  test('on a card narrower than 42rem the switcher fills the card and its count is for screen readers only', async ({ page }) => {
    await openPage(page, {
      ...storedViews({
        categories: {
          cards: [
            { id: 'spending-charts', type: 'spendingCharts', x: 0, y: 0, w: 10, step: 1 },
            { id: 'transactions', type: 'transactions', x: 0, y: 1, w: 6, step: 1 },
          ],
          narrow: ['spending-charts', 'transactions'],
        },
      }),
    });
    const transactions = card(page);
    const count = transactions.getByText('1 of 4', { exact: true });
    await expect(count).toBeAttached();
    const [cardBox, countBox, switcherBox] = await Promise.all([
      transactions.boundingBox(),
      count.boundingBox(),
      transactions.getByRole('combobox', { name: 'Account: All accounts' }).boundingBox(),
    ]);
    // The page's content is wider than 42rem; the card, at 6 of 10 columns, is not.
    expect(cardBox?.width).toBeLessThan(42 * 16);
    expect(countBox?.width).toBeLessThanOrEqual(1);
    // The select grows past its 14rem width to fill the row.
    expect(switcherBox?.width).toBeGreaterThan(14 * 16);
  });

  test('the filters show their counts and list their entries', async ({ page }) => {
    const queries: Record<string, string>[] = [];
    await openPage(page, { 'GET /api/transactions': recordedTransactions(queries) });
    const filters = card(page).getByRole('radiogroup', { name: 'Show' });

    const all = filters.getByRole('radio', { name: `All ${counts.all}` });
    await expect(all).toHaveAttribute('aria-checked', 'true');
    await expect(filters.getByRole('radio', { name: `No category ${counts.uncategorized}` })).toHaveAttribute('aria-checked', 'false');
    await expect(filters.getByRole('radio', { name: `Pending ${counts.pending}` })).toHaveAttribute('aria-checked', 'false');

    await filters.getByRole('radio', { name: `Pending ${counts.pending}` }).click();
    await expect(bodyRows(page)).toHaveCount(counts.pending);
    await expect(bodyRows(page).filter({ hasText: 'Pending' })).toHaveCount(counts.pending);
    expect(lastQuery(queries)?.filter).toBe('pending');

    await filters.getByRole('radio', { name: `No category ${counts.uncategorized}` }).click();
    await expect(bodyRows(page)).toHaveCount(counts.uncategorized);
    expect(lastQuery(queries)?.filter).toBe('uncategorized');
    await expect(bodyRows(page).filter({ hasText: 'Pending' })).toHaveCount(0);

    await all.click();
    await expect(bodyRows(page)).toHaveCount(25);
    expect(lastQuery(queries)?.filter).toBe('all');
  });

  test('a search sends one request after the pause and starts again on page 1', async ({ page }) => {
    const queries: Record<string, string>[] = [];
    await openPage(page, { 'GET /api/transactions': recordedTransactions(queries) });
    const transactions = card(page);

    await transactions.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(transactions.getByText(`Page 2 of 2`, { exact: true })).toBeVisible();

    const matches = november.filter((entry) => entry.description?.toLowerCase().includes('testmarkt') ?? false);
    await transactions.getByRole('searchbox', { name: 'Search transactions' }).pressSequentially('Testmarkt', { delay: 40 });
    await expect(transactions.getByText(`1 to ${matches.length} of ${matches.length}`, { exact: true })).toBeVisible();
    await expect(transactions.getByRole('radio', { name: `All ${matches.length}` })).toBeVisible();
    await expect(bodyRows(page)).toHaveCount(matches.length);
    // Nothing more is sent once the text stands.
    await page.waitForTimeout(500);
    const searched = tableQueries(queries).filter((query) => query.search !== undefined);
    expect(searched).toHaveLength(1);
    expect(searched[0]?.search).toBe('Testmarkt');
    expect(searched[0]?.page).toBe('1');
  });

  test('the date sort turns the order around', async ({ page }) => {
    const queries: Record<string, string>[] = [];
    await openPage(page, { 'GET /api/transactions': recordedTransactions(queries) });
    const date = table(page).getByRole('columnheader', { name: 'Date' });

    await expect(date).toHaveAttribute('aria-sort', 'descending');
    await expect(bodyRows(page).first()).toContainText('Testshop Online');

    await date.getByRole('button', { name: 'Date' }).click();
    await expect(date).toHaveAttribute('aria-sort', 'ascending');
    expect(lastQuery(queries)?.sort).toBe('oldest');
    // The first line of 1 November leads the oldest-first list.
    await expect(bodyRows(page).first()).toContainText('Alpha Employer Salary');
    await expect(bodyRows(page).first()).toContainText(formatDay('2026-11-01', locale, today));

    await date.getByRole('button', { name: 'Date' }).click();
    await expect(date).toHaveAttribute('aria-sort', 'descending');
    expect(lastQuery(queries)?.sort).toBe('newest');
    await expect(bodyRows(page).first()).toContainText('Testshop Online');
  });

  test('the footer pages through the period, and a new period starts on page 1', async ({ page }) => {
    const queries: Record<string, string>[] = [];
    await openPage(page, { 'GET /api/transactions': recordedTransactions(queries) });
    const transactions = card(page);
    const previous = transactions.getByRole('button', { name: 'Previous', exact: true });
    const next = transactions.getByRole('button', { name: 'Next', exact: true });

    await expect(transactions.getByText(`1 to 25 of ${counts.all}`, { exact: true })).toBeVisible();
    await expect(transactions.getByText('Page 1 of 2', { exact: true })).toBeVisible();
    await expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(lastQuery(queries)).toMatchObject({ from: '2026-11-01', to: '2026-11-30', page: '1', limit: '25', sort: 'newest' });

    await next.click();
    await expect(transactions.getByText(`26 to ${counts.all} of ${counts.all}`, { exact: true })).toBeVisible();
    await expect(transactions.getByText('Page 2 of 2', { exact: true })).toBeVisible();
    await expect(bodyRows(page)).toHaveCount(counts.all - 25);
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    expect(lastQuery(queries)?.page).toBe('2');

    // The charts' period is the table's period.
    await page.getByRole('main').getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'October 2026' }).click();
    await expect.poll(() => lastQuery(queries)).toMatchObject({ from: '2026-10-01', to: '2026-10-31', page: '1' });
    const october = fixtureEntries({ from: '2026-10-01', to: '2026-10-31' }, today);
    await expect(transactions.getByText(`1 to 25 of ${october.length}`, { exact: true })).toBeVisible();
  });

  test('compact tables list 40 rows a page in tighter rows', async ({ page }) => {
    await openPage(page);
    const roomy = await rowOf(page, 'Pizzeria Beispiel').boundingBox();

    const queries: Record<string, string>[] = [];
    await openPage(page, {
      'GET /api/auth/me': withPreferences({ compactTables: true }),
      'GET /api/transactions': recordedTransactions(queries),
    });
    await expect(bodyRows(page)).toHaveCount(counts.all);
    expect(lastQuery(queries)?.limit).toBe('40');
    await expect(card(page).getByText(`1 to ${counts.all} of ${counts.all}`, { exact: true })).toBeVisible();
    await expect(card(page).getByText('Page 1 of 1', { exact: true })).toBeVisible();
    const compact = await rowOf(page, 'Pizzeria Beispiel').boundingBox();
    expect(roomy).not.toBeNull();
    expect(compact).not.toBeNull();
    expect(compact?.height ?? 0).toBeLessThan(roomy?.height ?? 0);
  });

  test('a pending row carries the badge and offers no checkbox and no category', async ({ page }) => {
    await openPage(page);
    const booked = rowOf(page, 'Pizzeria Beispiel');
    const pending = rowOf(page, 'Testshop Online');

    // A booked row has both, so their absence on the pending row means something.
    await expect(booked).toBeVisible();
    await expect(booked.getByRole('checkbox')).toHaveCount(1);
    await expect(booked.locator('td').nth(3)).toHaveText('Eating out');

    await expect(pending).toBeVisible();
    await expect(pending.getByText('Pending', { exact: true })).toBeVisible();
    await expect(pending.locator('td')).toHaveCount(5);
    await expect(pending.getByRole('checkbox')).toHaveCount(0);
    await expect(pending.locator('td').nth(3)).toHaveText('');
  });

  test('a pending entry the bank dates next month shows under Pending in the current month', async ({ page }) => {
    const queries: Record<string, string>[] = [];
    const future: PendingEntry = {
      kind: 'pending',
      account: { id: everydayId, displayName: 'Alpha Everyday Account' },
      position: 3,
      bookingDate: '2026-12-04',
      valueDate: '2026-12-04',
      amountMinor: '-1999',
      currency: 'EUR',
      description: 'Testabo Renewal',
      counterparty: null,
      bankReference: null,
    };
    await openPage(page, {
      // As the server: a pending entry counts on today, so it is in every read whose period holds today.
      'GET /api/transactions': recordedTransactions(queries, (reply, request) => {
        const answer = reply.json as TransactionsResponse;
        const day = entryDay(future, today);
        const { from = '', to = '' } = request.query;
        if (from > day || to < day || request.query.page !== '1' || request.query.filter === 'uncategorized') return reply;
        return ok({
          ...answer,
          transactions: [future, ...answer.transactions].slice(0, Number(request.query.limit)),
          counts: { ...answer.counts, all: answer.counts.all + 1, pending: answer.counts.pending + 1 },
        } satisfies TransactionsResponse);
      }),
    });

    const row = rowOf(page, 'Testabo Renewal');
    await expect(row).toBeVisible();
    await expect(row.getByText('Pending', { exact: true })).toBeVisible();
    await expect(row).toContainText(formatDay('2026-12-04', locale, today));
    expect(lastQuery(queries)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    const filters = card(page).getByRole('radiogroup', { name: 'Show' });
    await filters.getByRole('radio', { name: `Pending ${counts.pending + 1}` }).click();
    await expect(rowOf(page, 'Testabo Renewal')).toBeVisible();
  });

  test('below 42rem the date and the category move into the description cell', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page);

    await expect(table(page)).toBeVisible();
    await expect(table(page).getByRole('columnheader', { name: 'Description' })).toBeVisible();
    for (const name of ['Date', 'Category']) {
      const header = table(page).locator('th', { hasText: name });
      await expect(header).toBeAttached();
      await expect(header).toBeHidden();
    }

    const row = rowOf(page, 'Pizzeria Beispiel');
    const description = row.locator('td').nth(2);
    await expect(description).toBeVisible();
    await expect(description).toContainText(formatDay('2026-11-06', locale, today));
    await expect(description).toContainText('Alpha Everyday Account');
    await expect(description.getByText('Eating out', { exact: true })).toBeVisible();
    await expect(row.locator('td').nth(1)).toBeAttached();
    await expect(row.locator('td').nth(1)).toBeHidden();
    await expect(row.locator('td').nth(3)).toBeHidden();
    await expect(bodyRows(page)).toHaveCount(25);
  });

  test('each filter has its own empty text', async ({ page }) => {
    const empty = {
      transactions: [],
      uncategorized: 0,
      counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
    } satisfies TransactionsResponse;
    await openPage(page, { 'GET /api/transactions': () => ok(empty) });
    const transactions = card(page);
    const filters = transactions.getByRole('radiogroup', { name: 'Show' });

    await expect(transactions.getByRole('heading', { name: `No bookings from ${rangeOf('2026-11-01', today)}` })).toBeVisible();
    await expect(transactions.getByRole('table')).toHaveCount(0);

    await filters.getByRole('radio', { name: 'No category 0' }).click();
    await expect(transactions.getByRole('heading', { name: 'Every booking has a category' })).toBeVisible();

    await filters.getByRole('radio', { name: 'Pending 0' }).click();
    await expect(transactions.getByRole('heading', { name: 'No pending entries' })).toBeVisible();

    await transactions.getByRole('searchbox', { name: 'Search transactions' }).fill('xyz');
    await expect(transactions.getByRole('heading', { name: 'No bookings match “xyz”' })).toBeVisible();
  });

  test('a period past the last sync says which days the rows cover', async ({ page }) => {
    await openPage(page, { 'GET /api/overview': () => ok(overviewCovering('2026-08-20', '2026-11-16')) });
    const transactions = card(page);
    await expect(bodyRows(page)).toHaveCount(25);
    await expect(
      transactions.getByText(
        `Synced from ${dayMonth('2026-08-20')} to ${dayMonth('2026-11-16')}. Only bookings from those days are listed.`,
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(transactions.getByText(/Totals cover only those days/)).toHaveCount(0);
  });

  test('an empty table in a period past the last sync is not yet known', async ({ page }) => {
    const empty = {
      transactions: [],
      uncategorized: 0,
      counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
    } satisfies TransactionsResponse;
    await openPage(page, {
      'GET /api/overview': () => ok(overviewCovering('2026-08-20', '2026-11-16')),
      'GET /api/transactions': () => ok(empty),
    });
    const transactions = card(page);
    await expect(transactions.getByRole('heading', { name: 'Not synced yet' })).toBeVisible();
    await expect(transactions.getByText(`Bookings after ${dayMonth('2026-11-16')} are not synced yet`, { exact: true })).toBeVisible();
    await expect(transactions.getByText(/^No bookings from/)).toHaveCount(0);
    // The empty state says what is not synced; no warning line repeats it above.
    const warning = transactions.getByText(
      `Synced from ${dayMonth('2026-08-20')} to ${dayMonth('2026-11-16')}. Only bookings from those days are listed.`,
      { exact: true },
    );
    await expect(warning).toHaveCount(0);

    // A filter's own text still says what it found, under the warning line.
    await transactions.getByRole('radiogroup', { name: 'Show' }).getByRole('radio', { name: 'No category 0' }).click();
    await expect(transactions.getByRole('heading', { name: 'Every booking has a category' })).toBeVisible();
    await expect(warning).toHaveCount(1);
  });

  test('an empty table in a period read to yesterday but not from its first day names the synced days', async ({ page }) => {
    const empty = {
      transactions: [],
      uncategorized: 0,
      counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
    } satisfies TransactionsResponse;
    await openPage(page, {
      'GET /api/overview': () => ok(overviewCovering('2026-11-04', '2026-11-17')),
      'GET /api/transactions': () => ok(empty),
    });
    const transactions = card(page);
    await expect(transactions.getByRole('heading', { name: 'Not synced yet' })).toBeVisible();
    // The days missing are at the start: nothing after yesterday is unsynced.
    await expect(
      transactions.getByText(
        `Synced from ${dayMonth('2026-11-04')} to ${dayMonth('2026-11-17')}. Only bookings from those days are listed.`,
        { exact: true },
      ),
    ).toHaveCount(1);
    await expect(transactions.getByText(/^Bookings after/)).toHaveCount(0);
  });

  test('an empty table in a period before the first sync names the synced days once', async ({ page }) => {
    const empty = {
      transactions: [],
      uncategorized: 0,
      counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
    } satisfies TransactionsResponse;
    await openPage(page, {
      'GET /api/overview': () => ok(overviewCovering('2026-09-16', '2026-11-16')),
      'GET /api/transactions': () => ok(empty),
    });
    await page.getByRole('main').getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'August 2026' }).click();
    const transactions = card(page);
    await expect(transactions.getByRole('heading', { name: 'Not synced yet' })).toBeVisible();
    await expect(
      transactions.getByText(
        `Synced from ${dayMonth('2026-09-16')} to ${dayMonth('2026-11-16')}. Only bookings from those days are listed.`,
        { exact: true },
      ),
    ).toHaveCount(1);
  });

  test('an empty table before any sync says not synced yet once', async ({ page }) => {
    const empty = {
      transactions: [],
      uncategorized: 0,
      counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
    } satisfies TransactionsResponse;
    const neverRead: OverviewResponse = {
      ...fixtureOverview,
      banks: fixtureOverview.banks.map((group) => ({
        ...group,
        items: group.items.map((item) => (item.kind === 'account' ? { ...item, coveredFrom: null, through: null } : item)),
      })),
    };
    await openPage(page, { 'GET /api/overview': () => ok(neverRead), 'GET /api/transactions': () => ok(empty) });
    const transactions = card(page);
    await expect(transactions.getByRole('heading', { name: 'Not synced yet' })).toBeVisible();
    await expect(transactions.getByText(/not synced yet/i)).toHaveCount(1);
  });

  test('a failed read shows the error and tries again', async ({ page }) => {
    let failing = true;
    const handler = categoryApi({ today }).handlers['GET /api/transactions'] as MockHandler;
    await openPage(page, {
      'GET /api/transactions': (request) =>
        failing && request.query.from !== undefined ? { status: 500, json: { error: 'internalError' } } : handler(request),
    });
    const transactions = card(page);
    const failure = transactions.getByText('Transactions could not be loaded', { exact: true });
    // The read retries a server error twice before the card gives up.
    await expect(failure).toBeVisible({ timeout: 10_000 });

    failing = false;
    await transactions.getByRole('button', { name: 'Try again' }).click();
    await expect(bodyRows(page)).toHaveCount(25);
    await expect(failure).toHaveCount(0);
  });

  test('hidden amounts mask the amount column', async ({ page }) => {
    await openPage(page);
    const amount = (row: Locator) => row.locator('td').nth(4);
    await expect(amount(rowOf(page, 'Pizzeria Beispiel'))).toHaveText(formatAmount('-3450', 'EUR', locale));

    await openPage(page, { 'GET /api/auth/me': withPreferences({ hideAmounts: true }) });
    const row = rowOf(page, 'Pizzeria Beispiel');
    await expect(row).toBeVisible();
    await expect(amount(row)).toHaveText('••••');
    await expect(table(page)).not.toContainText('€');
  });
});
