import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CardLayout } from '../../backend/src/preferences/card-layout';
import { formatAmount } from '../src/lib/format';
import {
  type ForecastUpcomingResponse,
  fixtureForecast,
  fixtureForecastUpcoming,
  fixtureLoginLabel,
  fixtureMe,
  fixtureTransactions,
  type TransactionsResponse,
  type ViewOptionsResponse,
} from './support/fixtures';
import {
  categoryApi,
  defaultMockApi,
  fixtureDefaultLayouts,
  forecastApi,
  type MockApi,
  type MockHandler,
  type MockReply,
  type MockRequest,
  mockApi,
} from './support/mock-api';

// The size steps of each card type against the mocked API: the view options
// answer a layout whose card has the step under test, and each step shows what
// the size table promises (rows, page size, chart height, a shorter form). The
// default step of every card is today's card, which the page specs pin.

const ok = (json: unknown): MockReply => ({ status: 200, json });
const main = (page: Page) => page.getByRole('main');

type LayoutPage = keyof typeof fixtureDefaultLayouts;

/** The page's default layout with the card of `type` at size step `step`, or without the cards of `without`. */
function layoutWith(
  viewPage: LayoutPage,
  changes: { readonly type?: string; readonly step?: number; readonly without?: string },
): CardLayout {
  const base: CardLayout = fixtureDefaultLayouts[viewPage];
  const cards = base.cards
    .filter((card) => card.type !== changes.without)
    .map((card) => (card.type === changes.type && changes.step !== undefined ? { ...card, step: changes.step } : card));
  return { cards, narrow: cards.map((card) => card.id) };
}

/** The view options read, with `layout` stored for `viewPage` and every other page as the default mock answers. */
function storedLayout(viewPage: LayoutPage, layout: CardLayout): MockHandler {
  const read = defaultMockApi['GET /api/preferences/views/:page'];
  if (read === undefined) throw new Error('The default mock reads no view options.');
  return async (request) => {
    const reply = await read(request);
    if (request.params.page !== viewPage) return reply;
    const answer = reply.json as ViewOptionsResponse;
    return { ...reply, json: { ...answer, options: { ...answer.options, layout } } };
  };
}

/** A handler that records the query of every request before `handler` answers it. */
function recorded(handler: MockHandler, queries: Record<string, string>[]): MockHandler {
  return (request: MockRequest) => {
    queries.push({ ...request.query });
    return handler(request);
  };
}

async function heightOf(locator: Locator): Promise<number> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('The element has no box.');
  return found.height;
}

test.describe('dashboard', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const today = '2026-12-15';
  const card = (page: Page, name: string | RegExp) => main(page).getByRole('region', { name });

  test.use({ viewport: { width: 1440, height: 900 } });
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  async function openDashboard(page: Page, layout: CardLayout, overrides: Partial<MockApi> = {}) {
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      'GET /api/preferences/views/:page': storedLayout('dashboard', layout),
      ...overrides,
    });
    await page.goto('/');
  }

  /** Coming up's read, answering as many entries as `limit` asks for (the backend's fallback is 5). */
  function upcomingRead(queries: Record<string, string>[]): MockHandler {
    const answer = fixtureForecastUpcoming(today);
    if (answer.status !== 'ready') throw new Error('The fixture forecast is ready.');
    const [first] = answer.entries;
    if (first === undefined) throw new Error('The fixture forecast has an entry.');
    return recorded(({ query }) => {
      const count = Number(query.limit ?? '5');
      const entries = Array.from({ length: count }, (_, index) => ({ ...first, name: `Expected ${index + 1}` }));
      return ok({ ...answer, entries } satisfies ForecastUpcomingResponse);
    }, queries);
  }

  for (const [step, rows] of [
    [0, 3],
    [1, 5],
    [2, 10],
  ] as const) {
    test(`Coming up at step ${step} asks for and lists ${rows} entries`, async ({ page }) => {
      const queries: Record<string, string>[] = [];
      await openDashboard(page, layoutWith('dashboard', { type: 'comingUp', step }), {
        'GET /api/forecast/upcoming': upcomingRead(queries),
      });

      await expect(card(page, 'Coming up').getByRole('listitem')).toHaveCount(rows);
      expect(queries.map((query) => query.limit)).toContain(String(rows));
      // The trend's projection reads the same answer: one read, not two.
      expect(new Set(queries.map((query) => query.limit))).toEqual(new Set([String(rows)]));
    });
  }

  /** The recent list, answering as many bookings as `limit` asks for. */
  function recentRead(queries: Record<string, string>[]): MockHandler {
    const template = fixtureTransactions.transactions.find((entry) => entry.kind === 'booked');
    if (template === undefined || template.kind !== 'booked') throw new Error('The fixture list has a booking.');
    return recorded(({ query }) => {
      const count = Number(query.limit ?? '10');
      const transactions = Array.from({ length: count }, (_, index) => ({
        ...template,
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        description: `Booking ${index + 1}`,
      }));
      return ok({ ...fixtureTransactions, transactions } satisfies TransactionsResponse);
    }, queries);
  }

  for (const [step, rows] of [
    [0, 5],
    [1, 10],
    [2, 20],
  ] as const) {
    test(`Recent transactions at step ${step} asks for and lists ${rows} entries`, async ({ page }) => {
      const queries: Record<string, string>[] = [];
      await openDashboard(page, layoutWith('dashboard', { type: 'recentTransactions', step }), {
        'GET /api/transactions': recentRead(queries),
      });

      await expect(card(page, 'Recent transactions').getByRole('listitem')).toHaveCount(rows);
      expect(queries.map((query) => query.limit)).toEqual([String(rows)]);
    });
  }

  test('Net worth at step 0 shows its figures without the history chart and reads no history', async ({ page }) => {
    const historyReads: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/net-worth/history') historyReads.push(request.url());
    });
    await openDashboard(page, layoutWith('dashboard', { type: 'netWorth', step: 0 }));

    const netWorth = card(page, 'Net worth');
    await expect(netWorth.getByRole('list', { name: 'Totals' })).toBeVisible();
    await expect(netWorth.getByRole('img', { name: /Assets: / })).toBeVisible();
    await expect(netWorth.getByRole('img', { name: /^Net worth history/ })).toHaveCount(0);
    await expect(netWorth.getByRole('status')).toHaveCount(0);
    expect(historyReads).toEqual([]);
  });

  test('Net worth at step 2 draws a taller history chart than at step 1', async ({ page }) => {
    const history = (scope: Page) => card(scope, 'Net worth').getByRole('img', { name: /^Net worth history/ });
    await openDashboard(page, layoutWith('dashboard', { type: 'netWorth', step: 1 }));
    await expect(history(page)).toBeVisible();
    const medium = await heightOf(history(page));

    await openDashboard(page, layoutWith('dashboard', { type: 'netWorth', step: 2 }));
    await expect(history(page)).toBeVisible();
    expect(await heightOf(history(page))).toBeGreaterThan(medium + 40);
  });

  test('Banks and accounts at step 0 shows each bank with its total and actions but no account rows', async ({ page }) => {
    await openDashboard(page, layoutWith('dashboard', { type: 'banks', step: 0 }));

    const banks = card(page, 'Banks and accounts');
    const held = banks.getByRole('region', { name: fixtureLoginLabel, exact: true });
    await expect(held).toBeVisible();
    await expect(held.getByText(formatAmount('3221660', 'EUR', 'en-DE'), { exact: true })).toBeVisible();
    await expect(held.getByRole('button', { name: 'Sync now' })).toBeVisible();
    await expect(banks.getByRole('button', { name: 'Update balances' }).first()).toBeVisible();
    await expect(banks.getByRole('button', { name: 'Add bank' })).toBeVisible();
    await expect(banks.getByRole('listitem')).toHaveCount(0);
  });

  test('Cash balance draws its chart lower at step 0 and higher at step 2', async ({ page }) => {
    const chart = (scope: Page) => card(scope, /^Cash balance in /).getByRole('img', { name: /^Cash balance in / });
    await openDashboard(page, layoutWith('dashboard', { type: 'cashBalance', step: 0 }));
    await expect(chart(page)).toBeVisible();
    const small = await heightOf(chart(page));

    await openDashboard(page, layoutWith('dashboard', { type: 'cashBalance', step: 1 }));
    await expect(chart(page)).toBeVisible();
    const medium = await heightOf(chart(page));

    await openDashboard(page, layoutWith('dashboard', { type: 'cashBalance', step: 2 }));
    await expect(chart(page)).toBeVisible();
    const large = await heightOf(chart(page));
    expect([small < medium - 40, large > medium + 40]).toEqual([true, true]);
  });
});

test.describe('categories', () => {
  const now = new Date('2026-11-18T10:00:00+01:00');
  const today = '2026-11-18';
  const transactions = (page: Page) => main(page).getByRole('region', { name: 'Transactions' });
  const spending = (page: Page) => main(page).getByRole('region', { name: 'Where the money went' });

  test.use({ viewport: { width: 1440, height: 900 } });
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  const withPreferences = (changes: Partial<typeof fixtureMe.preferences>) => () =>
    ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, ...changes } });

  async function openCategories(page: Page, layout: CardLayout, overrides: Partial<MockApi> = {}) {
    const api = categoryApi({ today });
    const queries: Record<string, string>[] = [];
    const read = api.handlers['GET /api/transactions'] as MockHandler;
    await mockApi(page, {
      ...api.handlers,
      'GET /api/preferences/views/:page': storedLayout('categories', layout),
      'GET /api/transactions': recorded(read, queries),
      ...overrides,
    });
    await page.goto('/categories');
    /** The table's reads: the ones with a period. */
    return () => queries.filter((query) => query.from !== undefined);
  }

  for (const [step, compact, size] of [
    [0, false, 10],
    [0, true, 10],
    [2, false, 50],
    [2, true, 50],
  ] as const) {
    test(`Transactions at step ${step}${compact ? ' with compact tables' : ''} pages ${size} rows`, async ({ page }) => {
      const reads = await openCategories(page, layoutWith('categories', { type: 'transactions', step }), {
        'GET /api/auth/me': withPreferences({ compactTables: compact }),
      });

      await expect(transactions(page).getByRole('table')).toBeVisible();
      await expect.poll(() => reads().at(-1)?.limit).toBe(String(size));
      const shown = await transactions(page).getByRole('table').getByRole('rowgroup').nth(1).getByRole('row').count();
      expect(shown).toBeLessThanOrEqual(size);
      expect(shown).toBeGreaterThan(0);
    });
  }

  test('Transactions shows no period of its own beside the charts', async ({ page }) => {
    await openCategories(page, fixtureDefaultLayouts.categories);

    await expect(spending(page).getByRole('combobox', { name: 'Period' })).toBeVisible();
    await expect(transactions(page).getByRole('table')).toBeVisible();
    await expect(transactions(page).getByRole('combobox', { name: 'Period' })).toHaveCount(0);
  });

  test('without the charts, Transactions shows the period select and reads the chosen period', async ({ page }) => {
    // At its narrowest width, where the select and the account switcher share the header.
    const layout: CardLayout = {
      cards: [{ id: 'transactions', type: 'transactions', x: 0, y: 0, w: 6, step: 1 }],
      narrow: ['transactions'],
    };
    const reads = await openCategories(page, layout);

    await expect(spending(page)).toHaveCount(0);
    const period = transactions(page).getByRole('combobox', { name: 'Period' });
    await expect(period).toBeVisible();
    await expect.poll(() => reads().at(-1)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    await expect(transactions(page).getByRole('table')).toBeVisible();
    expect(await transactions(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    await period.click();
    await page.getByRole('option', { name: 'October 2026' }).click();
    await expect.poll(() => reads().at(-1)).toMatchObject({ from: '2026-10-01', to: '2026-10-31', page: '1' });
  });

  test('Where the money went draws its share chart smaller at step 0 and larger at step 2', async ({ page }) => {
    const donut = (scope: Page) => spending(scope).getByRole('img', { name: /^Share of spending/ });
    const showShare = (scope: Page) => spending(scope).getByRole('tab', { name: 'Share' }).click();
    await openCategories(page, layoutWith('categories', { type: 'spendingCharts', step: 0 }));
    await showShare(page);
    await expect(donut(page)).toBeVisible();
    const small = await heightOf(donut(page));

    await openCategories(page, layoutWith('categories', { type: 'spendingCharts', step: 1 }));
    await showShare(page);
    await expect(donut(page)).toBeVisible();
    const medium = await heightOf(donut(page));

    await openCategories(page, layoutWith('categories', { type: 'spendingCharts', step: 2 }));
    await showShare(page);
    await expect(donut(page)).toBeVisible();
    const large = await heightOf(donut(page));
    expect([small < medium - 30, large > medium + 30]).toEqual([true, true]);
  });
});

test.describe('forecast', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const today = '2026-12-15';
  const locale = 'en-DE';
  const monthTitle = (month: string) =>
    new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const monthName = (month: string) =>
    new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const tiles = (page: Page) => main(page).getByRole('region', { name: 'Month by month' }).getByRole('button');
  const calendar = (page: Page) =>
    main(page)
      .getByRole('region')
      .filter({ has: page.getByRole('button', { name: 'Previous month' }) });

  test.use({ viewport: { width: 1440, height: 900 } });
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  async function openForecast(page: Page, layout: CardLayout) {
    await mockApi(page, { ...forecastApi({ today }).handlers, 'GET /api/preferences/views/:page': storedLayout('forecast', layout) });
    await page.goto('/forecast');
  }

  test('Month by month at step 0 shows the current month and the next five', async ({ page }) => {
    const months = fixtureForecast(12, today).months.map(({ month }) => month);
    await openForecast(page, layoutWith('forecast', { type: 'months', step: 0 }));

    await expect(tiles(page)).toHaveCount(6);
    await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'true');
    await expect(tiles(page).last()).toContainText(String(months[5]?.slice(0, 4)));
  });

  test('the calendar at step 0 lists the month as an agenda and keeps the month pager', async ({ page }) => {
    const months = fixtureForecast(12, today).months.map(({ month }) => month);
    const [current = '', next = ''] = months;
    await openForecast(page, layoutWith('forecast', { type: 'calendar', step: 0 }));

    const card = calendar(page);
    await expect(card.getByRole('heading', { name: monthTitle(current), level: 2 })).toBeVisible();
    await expect(card.getByRole('heading', { name: `Entries in ${monthName(current)}`, level: 3 })).toBeVisible();
    await expect(card.getByRole('radiogroup', { name: 'Calendar entries' })).toBeVisible();
    // No day grid: its list is named by the month title.
    await expect(card.getByRole('list', { name: /\d{4}$/ })).toHaveCount(0);

    await card.getByRole('button', { name: 'Next month', exact: true }).click();
    await expect(card.getByRole('heading', { name: monthTitle(next), level: 2 })).toBeVisible();
    await expect(card.getByRole('heading', { name: `Entries in ${monthName(next)}`, level: 3 })).toBeVisible();
  });

  test('the summary draws its chart lower at step 0 and higher at step 2', async ({ page }) => {
    const chart = (scope: Page) => main(scope).getByRole('region', { name: 'Net worth in 12 months' }).getByRole('img');
    await openForecast(page, layoutWith('forecast', { type: 'summary', step: 0 }));
    await expect(chart(page)).toBeVisible();
    const small = await heightOf(chart(page));

    await openForecast(page, layoutWith('forecast', { type: 'summary', step: 1 }));
    await expect(chart(page)).toBeVisible();
    const medium = await heightOf(chart(page));

    await openForecast(page, layoutWith('forecast', { type: 'summary', step: 2 }));
    await expect(chart(page)).toBeVisible();
    const large = await heightOf(chart(page));
    expect([small < medium - 30, large > medium + 30]).toEqual([true, true]);
  });
});

test.describe('narrowest widths', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const today = '2026-12-15';

  /** Each card at its type's narrowest width and the step that draws the most, two or three to a row. */
  const layouts: { readonly page: LayoutPage; readonly path: string; readonly layout: CardLayout }[] = [
    {
      page: 'dashboard',
      path: '/',
      layout: {
        cards: [
          { id: 'cash-balance', type: 'cashBalance', x: 0, y: 0, w: 5, step: 2 },
          { id: 'net-worth', type: 'netWorth', x: 5, y: 0, w: 4, step: 2 },
          { id: 'banks', type: 'banks', x: 0, y: 1, w: 4, step: 0 },
          { id: 'coming-up', type: 'comingUp', x: 4, y: 1, w: 4, step: 2 },
          { id: 'recent-transactions', type: 'recentTransactions', x: 0, y: 2, w: 4, step: 2 },
        ],
        narrow: ['cash-balance', 'net-worth', 'banks', 'coming-up', 'recent-transactions'],
      },
    },
    {
      page: 'categories',
      path: '/categories',
      layout: {
        cards: [
          { id: 'spending-charts', type: 'spendingCharts', x: 0, y: 0, w: 5, step: 2 },
          { id: 'transactions', type: 'transactions', x: 0, y: 1, w: 6, step: 2 },
        ],
        narrow: ['spending-charts', 'transactions'],
      },
    },
    {
      page: 'forecast',
      path: '/forecast',
      layout: {
        cards: [
          { id: 'summary', type: 'summary', x: 0, y: 0, w: 5, step: 2 },
          { id: 'months', type: 'months', x: 5, y: 0, w: 4, step: 0 },
          { id: 'calendar', type: 'calendar', x: 0, y: 1, w: 6, step: 0 },
        ],
        narrow: ['summary', 'months', 'calendar'],
      },
    },
  ];

  for (const { page: viewPage, path, layout } of layouts) {
    test(`${viewPage} cards at their narrowest widths do not scroll sideways`, async ({ page }) => {
      await page.clock.setFixedTime(now);
      // Just above the 48rem of main content width where the wide grid starts.
      await page.setViewportSize({ width: 1100, height: 900 });
      await mockApi(page, {
        ...forecastApi({ today }).handlers,
        'GET /api/preferences/views/:page': storedLayout(viewPage, layout),
      });
      await page.goto(path);

      const cards = main(page).locator('section[aria-labelledby]');
      await expect(cards.first()).toBeVisible();
      await expect(main(page).getByRole('status', { name: /, loading$/ })).toHaveCount(0);
      // The wide grid, near its narrowest: the first card, 5 of 10 columns, takes about half of main.
      const mainWidth = await main(page).evaluate((element) => element.clientWidth);
      const firstWidth = (await cards.first().boundingBox())?.width ?? mainWidth;
      expect([mainWidth < 1000, firstWidth < mainWidth * 0.6]).toEqual([true, true]);
      for (const card of await cards.all()) {
        expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});
