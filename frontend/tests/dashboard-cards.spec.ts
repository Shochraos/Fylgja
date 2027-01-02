import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount, formatDay } from '../src/lib/format';
import type { DashboardViewOptions, ViewPage } from '../src/lib/view-options';
import {
  type DepotHolding,
  type DepotLatestResponse,
  fixtureBookingAccounts,
  fixtureCategories,
  fixtureDepotId,
  fixtureDepotLatest,
  fixtureForecast,
  fixtureLoginGroup,
  fixtureMe,
  fixtureNotEnoughHistory,
  fixtureOverview,
  fixtureSharedGroup,
  type MonthlySpendingResponse,
  type OverviewResponse,
  type SpendingResponse,
  type SpendingTotal,
  type TransactionsResponse,
} from './support/fixtures';
import { laidOut } from './support/laid-out';
import {
  categoryApi,
  fixtureDefaultLayouts,
  forecastApi,
  type MockApi,
  type MockReply,
  type MockRequest,
  mockApi,
} from './support/mock-api';
import { cardOf, sentLayout, storedViews, viewWrites } from './support/stored-views';

// The dashboard's cards under Add card against the mocked API on a pinned
// 14 Dec 2026: each is added, changes its item, follows its size step, and shows the
// figure of its source page, its empty, partial and error states and hidden
// amounts.

const today = '2026-12-14';
const now = new Date(`${today}T10:00:00+01:00`);

const main = (page: Page) => page.getByRole('main');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const toolbar = (page: Page) => main(page).getByRole('region', { name: 'Editing layout' });
const liveRegion = (page: Page) => toolbar(page).getByRole('status');
const region = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true });

const ok = (json: unknown): MockReply => ({ status: 200, json });
const failed: MockReply = { status: 500, json: { error: 'unexpectedError' } };
const hiddenAmounts: MockApi = {
  'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
};

type DashboardLayout = NonNullable<DashboardViewOptions['layout']>;
/** The fixture overview with every bank account of the bank groups read from `coveredFrom` to `through`. */
function overviewCovering(coveredFrom: string | null, through: string | null): OverviewResponse {
  const banks = fixtureOverview.banks.map((group) => ({
    ...group,
    items: group.items.map((item) => (item.kind === 'account' ? { ...item, coveredFrom, through } : item)),
  }));
  return { ...fixtureOverview, banks };
}

type AddedCard = Omit<DashboardLayout['cards'][number], 'x' | 'y'>;

/** `added` above the default dashboard, one per row. */
function layoutWith(...added: AddedCard[]): DashboardLayout {
  const { cards, narrow } = fixtureDefaultLayouts.dashboard;
  return {
    cards: [...added.map((card, y) => ({ x: 0, y, ...card })), ...cards.map((card) => ({ ...card, y: card.y + added.length }))],
    narrow: [...added.map(({ id }) => id), ...narrow],
  };
}

/** The view-options read with `layout` on the dashboard and `changes` to the stored options of any page. */
function storedOptions(layout: DashboardLayout, changes: Partial<Record<ViewPage, object>>): MockApi[string] {
  const read = storedViews({ dashboard: layout })['GET /api/preferences/views/:page'];
  return async (request) => {
    const reply = await read?.(request);
    if (reply === undefined || reply.status !== 200) throw new Error('The view-options mock answers every page.');
    const answer = reply.json as { readonly options: object };
    return ok({ ...answer, options: { ...answer.options, ...changes[request.params.page as ViewPage] } });
  };
}

async function openDashboard(page: Page, layout: DashboardLayout | null, overrides: MockApi = {}, day = now) {
  await page.clock.setFixedTime(day);
  const views = layout === null ? storedViews() : storedViews({ dashboard: layout });
  const api = await mockApi(page, { ...views, ...categoryApi({ today }).handlers, ...forecastApi({ today }).handlers, ...overrides });
  await page.setViewportSize({ width: 1440, height: 1600 });
  await page.goto('/');
  await expect(region(page, 'Net worth')).toBeVisible();
  return api;
}

async function startEditing(page: Page) {
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(toolbar(page)).toBeVisible();
}

/** Adds a card of the type called `type` in edit mode, on `item` when the type asks for one, and saves. */
async function addCard(page: Page, type: string, item?: string) {
  await startEditing(page);
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: type, exact: true }).click();
  if (item !== undefined) {
    const picker = page.getByRole('dialog');
    await picker.getByRole('radio', { name: item, exact: true }).check();
    await picker.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await expect(liveRegion(page)).toHaveText(`${item ?? type} added.`);
  await toolbar(page).getByRole('button', { name: 'Done' }).click();
  await expect(toolbar(page)).toHaveCount(0);
}

/** Picks `entry` from the menu of the card called `name`. */
async function chooseInMenu(page: Page, name: string, entry: string) {
  await main(page)
    .getByRole('button', { name: `${name} options`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

const texts = (locator: Locator) => locator.allTextContents();

test.describe('Depot', () => {
  const depotCard = (step = 1, depot = fixtureDepotId): AddedCard => ({ id: 'depot-1', type: 'depot', w: 5, step, depot });
  const sharedDepotId = '6d4e5f60-7b8c-4d9e-8f01-2a3b4c5d6e7f';

  const latest =
    (change: Partial<DepotLatestResponse>): MockApi[string] =>
    () =>
      ok({ ...fixtureDepotLatest, ...change } as DepotLatestResponse);

  /** The first fixture holding, changed. */
  function holdingWith(change: Partial<DepotHolding>): DepotHolding {
    const [first] = fixtureDepotLatest.holdings;
    if (first === undefined) throw new Error('The fixture statement has holdings.');
    return { ...first, quantityKind: 'units', ...change };
  }

  /** The fixture overview with the depot's item changed. */
  function overviewWith(change: object): OverviewResponse {
    const banks = fixtureOverview.banks.map((group) => ({
      ...group,
      items: group.items.map((item) => (item.kind === 'depot' ? { ...item, ...change } : item)),
    }));
    return { ...fixtureOverview, banks: banks as OverviewResponse['banks'] };
  }

  const holdings = (page: Page, name = 'Alpha Depot') => region(page, name).getByRole('listitem');

  test('shows the value of Banks and accounts and the holdings, largest first', async ({ page }) => {
    const api = await openDashboard(page, null);
    await addCard(page, 'Depot', 'Alpha Depot');
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'depot-1')).toMatchObject({ depot: fixtureDepotId, w: 5, step: 1 });

    const card = region(page, 'Alpha Depot');
    await expect(card.getByText('Alpha Household Banking · Depot · ••1234')).toBeVisible();
    await expect(card.getByText('€18,432.10', { exact: true })).toBeVisible();
    await expect(region(page, 'Banks and accounts').getByText('€18,432.10', { exact: true })).toBeVisible();
    await expect(card.getByText('as of 12 Dec', { exact: true })).toBeVisible();
    expect(await texts(holdings(page))).toEqual([
      'Example World ETF12.5 units€11,527.50',
      'Example Energy Shares40 units€4,123.10',
      'Example Small Caps ETF1 unit€1,769.00',
      'Example Bond 20301,000 nominal€1,012.50',
    ]);
    await expect(card.getByText(/more holding/)).toHaveCount(0);
  });

  test('the small size lists 3 of 40 holdings, a set height all of them, and Change depot shows another depot', async ({ page }) => {
    const depot = fixtureLoginGroup().items.find((item) => item.kind === 'depot');
    if (depot?.kind !== 'depot') throw new Error('The login group holds a depot.');
    const { sharedBy } = fixtureSharedGroup;
    const shared = { ...depot, role: 'viewer' as const, sharedBy, id: sharedDepotId, displayName: 'Beta Depot', depotNumber: '5550009876' };
    const many = Array.from({ length: 40 }, (_, index) =>
      holdingWith({ position: index + 1, name: `Holding ${index + 1}`, value: { amountMinor: String(100_000 - index), currency: 'EUR' } }),
    );
    const api = await openDashboard(page, layoutWith(depotCard(0)), {
      'GET /api/overview': () => ok({ ...fixtureOverview, shared: [{ sharedBy, items: [shared] }] } satisfies OverviewResponse),
      'GET /api/depots/:id/latest': ({ params }) =>
        ok(params.id === sharedDepotId ? fixtureDepotLatest : { ...fixtureDepotLatest, holdings: many }),
    });
    // In edit mode the content is inert, so its rows are found by markup.
    const card = main(page).locator('[data-card-id="depot-1"]');
    await expect(holdings(page)).toHaveCount(3);
    await expect(region(page, 'Alpha Depot').getByText('37 more holdings', { exact: true })).toBeVisible();

    // With a height of its own, which it takes when edit mode starts, the card holds them all and scrolls.
    await startEditing(page);
    await expect(card.locator('li')).toHaveCount(40);
    await expect(card.getByText(/more holding/)).toHaveCount(0);

    await chooseInMenu(page, 'Alpha Depot', 'Change depot');
    const picker = page.getByRole('dialog', { name: 'Choose a depot' });
    await expect(picker.getByRole('radio')).toHaveCount(1);
    await picker.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Alpha Depot changed to Beta Depot.');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'depot-1')).toMatchObject({ depot: sharedDepotId, step: 0 });
    await expect(region(page, 'Beta Depot').getByText('Depot · ••9876')).toBeVisible();
    await expect(holdings(page, 'Beta Depot')).toHaveCount(4);
  });

  test('a holding without a name shows its ISIN or WKN, one without a value comes last, and quantities keep every digit', async ({
    page,
  }) => {
    await openDashboard(page, layoutWith(depotCard()), {
      // Without a value for each holding the overview has none for the depot.
      'GET /api/overview': () => ok(overviewWith({ value: null, gain: null, paidIn: null })),
      'GET /api/depots/:id/latest': latest({
        holdings: [
          holdingWith({ position: 1, name: 'No price', value: null }),
          holdingWith({ position: 2, name: null, isin: null, wkn: 'A0TEST', quantity: '0.000001' }),
          holdingWith({ position: 3, name: null, quantity: '12345678901234567.123456789', value: { amountMinor: '900', currency: 'EUR' } }),
        ],
      }),
    });
    await expect(holdings(page)).toHaveCount(3);
    expect(await texts(holdings(page))).toEqual([
      'A0TEST0.000001 units€1,012.50',
      'XX000000000112,345,678,901,234,567.123456789 units€9.00',
      'No price1,000 unitsNo value',
    ]);
    await expect(region(page, 'Alpha Depot').getByText('as of 12 Dec', { exact: true })).toBeVisible();
  });

  test('quantities follow the locale', async ({ page }) => {
    await openDashboard(page, layoutWith(depotCard()), {
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, locale: 'de-DE' } }),
      'GET /api/depots/:id/latest': latest({ holdings: [holdingWith({ quantity: '1234.5' })] }),
    });
    await expect(holdings(page)).toContainText('1.234,5 units');
  });

  test('says when the depot was never synced and when its statement lists no holdings', async ({ page }) => {
    let synced = false;
    const none = { value: null, gain: null, paidIn: null, lastCompleteSync: null };
    await openDashboard(page, layoutWith(depotCard()), {
      'GET /api/overview': () =>
        ok(overviewWith(synced ? { value: { amountMinor: '0', currency: 'EUR', statementDate: '2026-12-12' } } : none)),
      'GET /api/depots/:id/latest': (request) => latest({ holdings: [], ...(synced ? {} : { statement: null }) })(request),
    });
    const card = region(page, 'Alpha Depot');
    await expect(card.getByText('Not synced yet.', { exact: true })).toBeVisible();
    await expect(card.getByText(/^as of/)).toHaveCount(0);

    synced = true;
    await page.reload();
    await expect(card.getByText('No holdings.', { exact: true })).toBeVisible();
    await expect(card.getByText('€0.00', { exact: true })).toBeVisible();
  });

  test('a failed read shows the error beside the value, and Try again reads again', async ({ page }) => {
    let failing = true;
    await openDashboard(page, layoutWith(depotCard()), {
      'GET /api/depots/:id/latest': () => (failing ? failed : ok(fixtureDepotLatest)),
    });
    const card = region(page, 'Alpha Depot');
    await expect(card.getByRole('alert')).toContainText('Holdings could not be loaded', { timeout: 15_000 });
    await expect(card.getByText('€18,432.10', { exact: true })).toBeVisible();
    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(holdings(page)).toHaveCount(4);
    await expect(card.getByRole('alert')).toHaveCount(0);
  });

  test('hidden amounts mask the value, the holdings and their quantities', async ({ page }) => {
    await openDashboard(page, layoutWith(depotCard()), hiddenAmounts);
    await expect(holdings(page)).toHaveCount(4);
    const [first, , third, fourth] = await texts(holdings(page));
    // The third holding is a single unit, which "unit" would tell.
    expect([first, third, fourth]).toEqual([
      'Example World ETF•••• units••••',
      'Example Small Caps ETF•••• units••••',
      'Example Bond 2030•••• nominal••••',
    ]);
    expect(await region(page, 'Alpha Depot').textContent()).not.toMatch(/€|12\.5|1,000/);
  });

  test('a stored card whose depot the overview no longer lists shows nothing and asks for nothing', async ({ page }) => {
    let asked = 0;
    await openDashboard(page, layoutWith(depotCard(1, sharedDepotId)), {
      'GET /api/depots/:id/latest': () => {
        asked += 1;
        return ok(fixtureDepotLatest);
      },
    });
    await expect(main(page).locator('[data-card-id="net-worth"]')).toBeVisible();
    await expect(main(page).locator('[data-card-id="depot-1"]')).toHaveCount(0);
    expect(asked).toBe(0);
  });
});

test.describe('Category', () => {
  const idOf = (name: string) => {
    const category = fixtureCategories.categories.find((item) => item.name === name);
    if (category === undefined) throw new Error(`No fixture category ${name}.`);
    return category.id;
  };
  const groceries = idOf('Groceries');
  const categoryCard = (step = 1, category = groceries): AddedCard => ({ id: 'category-1', type: 'category', w: 5, step, category });
  const gridCard = (page: Page) => main(page).locator('[data-card-id="category-1"]');
  const chart = (page: Page, name = 'Groceries') => region(page, name).getByRole('img');

  const total = (spentMinor: string, currency = 'EUR', categoryId = groceries): SpendingTotal => ({
    currency,
    categoryId,
    spentMinor,
    count: 1,
  });

  /** The monthly read with the given totals per month; every other month has none. */
  const monthly =
    (totals: Readonly<Record<string, SpendingTotal[]>>): MockApi[string] =>
    () =>
      ok({
        months: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, totals: totals[month] ?? [] })),
      } satisfies MonthlySpendingResponse);

  const synced: MockApi = { 'GET /api/overview': () => ok(overviewCovering('2026-06-01', '2026-12-13')) };

  test('shows the figure of the Categories page and six months, and opens that page', async ({ page }) => {
    const api = await openDashboard(page, null);
    await addCard(page, 'Category', 'Groceries');
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'category-1')).toMatchObject({ category: groceries, w: 5, step: 1 });

    const card = region(page, 'Groceries');
    const amount = formatAmount('37963', 'EUR', fixtureMe.preferences.locale);
    await expect(card.getByText(amount, { exact: true })).toBeVisible();
    await expect(card.getByText('spent from 1–14 December', { exact: true })).toBeVisible();
    // The fixture's accounts were read from 16 September to 12 December.
    await expect(card.getByText('Synced from 16 September to 12 December. Totals cover only those days.')).toBeVisible();
    await expect(chart(page)).toHaveAccessibleName(
      /^Groceries spending by month from July 2026 to December 2026: total €[\d,.]+\. September and December are only partly synced\.$/,
    );
    await expect(card.getByText('Not synced', { exact: true })).toHaveCount(0);
    expect(await card.locator('svg [data-segment]').count()).toBe(4);
    expect(await card.locator('svg [data-partial]').count()).toBe(2);
    await expect(card.getByRole('list')).toHaveCount(0);

    await card.getByRole('link', { name: 'Categories' }).click();
    await expect(page).toHaveURL('/categories');
    await region(page, 'Where the money went').getByRole('tab', { name: 'Share' }).click();
    await expect(region(page, 'Where the money went').getByRole('listitem').filter({ hasText: 'Groceries' })).toContainText(amount);
  });

  test('each size step draws a taller chart', async ({ page }) => {
    const heights: number[] = [];
    for (const step of [0, 1, 2]) {
      await openDashboard(page, layoutWith(categoryCard(step)));
      await expect(chart(page)).toBeVisible();
      heights.push((await laidOut(gridCard(page).locator('svg.recharts-surface')))[0].height);
    }
    expect(heights).toEqual([160, 208, 288]);
  });

  test('Change category shows another category', async ({ page }) => {
    const api = await openDashboard(page, layoutWith(categoryCard()));
    await expect(chart(page)).toBeVisible();
    await startEditing(page);
    await chooseInMenu(page, 'Groceries', 'Change category');
    const picker = page.getByRole('dialog', { name: 'Choose a category' });
    await expect(picker.getByRole('radio', { name: 'Groceries' })).toHaveCount(0);
    await picker.getByRole('radio', { name: 'Housing' }).check();
    await picker.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Groceries changed to Housing.');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'category-1')).toMatchObject({ category: idOf('Housing'), step: 1 });
    await expect(chart(page, 'Housing')).toHaveAccessibleName(/^Housing spending by month/);
  });

  test('refunds above the spending read as received, in the currency with the most spending of the category', async ({ page }) => {
    let totals: Record<string, SpendingTotal[]> = { '2026-11': [total('5000')], '2026-12': [total('-1234')] };
    await openDashboard(page, layoutWith(categoryCard()), {
      ...synced,
      'GET /api/spending/monthly': (request) => monthly(totals)(request),
    });
    const card = region(page, 'Groceries');
    await expect(card.getByText('+€12.34', { exact: true })).toBeVisible();
    await expect(card.getByText('received from 1–14 December', { exact: true })).toBeVisible();
    await expect(card.locator('svg [data-segment]')).toHaveCount(1);

    totals = {
      // Another category's dollars do not choose the currency.
      '2026-11': [total('700000', 'USD')],
      '2026-12': [total('2000'), total('1000', 'USD'), total('900000', 'USD', idOf('Housing'))],
    };
    await page.reload();
    await expect(card.getByText('€20.00', { exact: true })).toBeVisible();
    await expect(card.getByText('spent from 1–14 December', { exact: true })).toBeVisible();
    await expect(card.locator('svg [data-segment]')).toHaveCount(1);

    // A month with refunds only takes the currency of the six months' spending, and without any the largest amount.
    const refunds = [total('-500', 'CHF'), total('-90000')];
    totals = { '2026-10': [total('10000')], '2026-11': [total('10000')], '2026-12': refunds };
    await page.reload();
    await expect(card.getByText('+€900.00', { exact: true })).toBeVisible();
    await expect(card.locator('svg [data-segment]')).toHaveCount(2);
    totals = { '2026-12': refunds };
    await page.reload();
    await expect(card.getByText('+€900.00', { exact: true })).toBeVisible();
    await expect(chart(page)).toHaveCount(0);
  });

  test('nothing spent is confirmed only for a synced month', async ({ page }) => {
    let overview = overviewCovering('2026-06-01', '2026-12-13');
    let totals: Record<string, SpendingTotal[]> = { '2026-10': [total('5000')] };
    await openDashboard(page, layoutWith(categoryCard()), {
      'GET /api/overview': () => ok(overview),
      'GET /api/spending/monthly': (request) => monthly(totals)(request),
    });
    const card = region(page, 'Groceries');
    await expect(card.getByText('Nothing spent from 1–14 December', { exact: true })).toBeVisible();
    await expect(card.locator('svg [data-segment]')).toHaveCount(1);

    // A category without a booking in the six months draws no chart.
    totals = {};
    await page.reload();
    await expect(card.getByText('Nothing spent from 1–14 December', { exact: true })).toBeVisible();
    await expect(chart(page)).toHaveCount(0);

    overview = overviewCovering('2026-06-01', '2026-12-05');
    await page.reload();
    await expect(card.getByRole('heading', { name: 'Not synced yet' })).toBeVisible();
    await expect(card.getByText('Bookings after 5 December are not synced yet')).toBeVisible();
    await expect(card.getByText(/^Nothing spent/)).toHaveCount(0);
  });

  test('on the 1st, before any day of the month was read, the month so far has nothing', async ({ page }) => {
    await openDashboard(
      page,
      layoutWith(categoryCard()),
      {
        'GET /api/overview': () => ok(overviewCovering('2026-06-01', '2026-11-30')),
        'GET /api/spending/monthly': monthly({ '2026-11': [total('5000')] }),
      },
      new Date('2026-12-01T10:00:00+01:00'),
    );
    await expect(region(page, 'Groceries').getByText('Nothing spent from 1 December', { exact: true })).toBeVisible();
  });

  test('a failed read shows the error, and Try again reads again', async ({ page }) => {
    let failing = true;
    await openDashboard(page, layoutWith(categoryCard()), {
      ...synced,
      'GET /api/spending/monthly': (request) => (failing ? failed : monthly({ '2026-12': [total('2000')] })(request)),
    });
    const card = region(page, 'Groceries');
    await expect(card.getByRole('alert')).toContainText('Category could not be loaded', { timeout: 15_000 });
    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card.getByText('€20.00', { exact: true })).toBeVisible();
  });

  test('hidden amounts mask the figure and the chart', async ({ page }) => {
    await openDashboard(page, layoutWith(categoryCard()), hiddenAmounts);
    const card = region(page, 'Groceries');
    await expect(card.getByText('••••', { exact: true }).first()).toBeVisible();
    await expect(chart(page)).toHaveAccessibleName(/total ••••\./);
    expect(await card.textContent()).not.toMatch(/€/);
  });

  test('a card on a category deleted since shows nothing, while a failed read of the categories keeps it', async ({ page }) => {
    let failing = false;
    const kept = fixtureCategories.categories.filter(({ id }) => id !== groceries);
    await openDashboard(page, layoutWith(categoryCard()), {
      'GET /api/categories': () => (failing ? failed : ok({ categories: kept })),
    });
    await expect(gridCard(page)).toHaveCount(0);

    failing = true;
    await page.reload();
    await expect(region(page, 'Category').getByRole('alert')).toContainText('Category could not be loaded', { timeout: 15_000 });
  });
});

test.describe('To sort', () => {
  const toSortCard = (step = 0): AddedCard => ({ id: 'to-sort', type: 'toSort', w: 4, step });
  const table = (page: Page) => region(page, 'Transactions');
  const heading = (page: Page) => table(page).getByRole('heading', { name: 'Transactions' });
  const noCategory = (page: Page) => table(page).getByRole('radio', { name: /^No category/ });

  /** The transactions route with `uncategorized` bookings to sort this month. */
  const counting =
    (uncategorized: number): MockApi[string] =>
    async (request) => {
      const reply = await answer(request);
      return ok({ ...(reply.json as TransactionsResponse), uncategorized } satisfies TransactionsResponse);
    };
  function answer(request: MockRequest) {
    const handler = categoryApi({ today }).handlers['GET /api/transactions'];
    if (handler === undefined) throw new Error('The category mock answers GET /api/transactions.');
    return handler(request);
  }

  /** The heading holds the focus and stands below the page header, inside the window. */
  async function expectAtTable(page: Page) {
    await expect(noCategory(page)).toBeChecked();
    await expect(heading(page)).toBeFocused();
    await expect(page).toHaveURL('/categories');
    await expect(page.getByRole('status', { name: /, loading$/ })).toHaveCount(0);
    await expect.poll(async () => (await heading(page).boundingBox())?.y ?? -1).toBeLessThan(150);
    expect((await heading(page).boundingBox())?.y).toBeGreaterThan(56);
  }

  test('counts what the Categories filter lists, and its link opens the filtered table', async ({ page }) => {
    const api = await openDashboard(page, null);
    await addCard(page, 'To sort');
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'to-sort')).toMatchObject({ type: 'toSort', w: 4, step: 0 });

    const card = region(page, 'To sort');
    await expect(card.getByText('9 bookings without a category', { exact: true })).toBeVisible();
    await expect(card.getByRole('listitem')).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 800 });
    await card.getByRole('link', { name: 'Sort them' }).click();
    await expectAtTable(page);
    await expect(noCategory(page)).toHaveText('No category 9');
  });

  test('the large size lists the newest five of them', async ({ page }) => {
    await openDashboard(page, layoutWith(toSortCard(1)));
    const card = region(page, 'To sort');
    await expect(card.getByRole('listitem')).toHaveCount(5);
    await expect(card.getByRole('listitem').first()).toContainText('Interest Alpha Savings Account');
    await expect(card.getByRole('listitem').last()).toContainText('Rent December');
    // The card says what its rows have in common, so no row repeats it.
    await expect(card.getByRole('listitem').getByText('No category')).toHaveCount(0);
  });

  test('the large size offers a suggested category, with Undo, and the focus stays in the card', async ({ page }) => {
    const [groceries, housing] = ['Groceries', 'Housing'].map(
      (name) => fixtureCategories.categories.find((item) => item.name === name)?.id,
    );
    if (groceries === undefined || housing === undefined) throw new Error('The fixtures have both categories.');
    const api = categoryApi({ today });
    const december = api.entries({ from: '2026-12-01', to: today });
    const idOf = (text: string) => {
      const entry = december.find((item) => item.kind === 'booked' && item.description === text);
      if (entry?.kind !== 'booked') throw new Error(`No booked entry "${text}".`);
      return entry.id;
    };
    api.sort({ suggested: { [idOf('Testkleidung Shop')]: groceries, [idOf('Rent December')]: housing } });
    const { writes } = await openDashboard(page, layoutWith(toSortCard(1)), api.handlers);
    const card = region(page, 'To sort');
    const chips = card.getByRole('button', { name: /^Move / });
    const toast = page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
    await expect(card.getByRole('listitem')).toHaveCount(5);
    await expect(chips).toHaveText(['Groceries?', 'Housing?']);
    await expect(card.getByRole('listitem', { name: 'Rent December' }).getByRole('button')).toHaveAccessibleName(
      `Move Rent December, ${formatDay('2026-12-10', fixtureMe.preferences.locale, today)} to Housing`,
    );

    await chips.first().focus();
    await page.keyboard.press('Enter');
    await expect(toast.getByText('Moved to Groceries', { exact: true })).toBeVisible();
    await expect(card.getByText('8 bookings without a category', { exact: true })).toBeVisible();
    await expect(chips).toHaveText(['Housing?']);
    await expect(chips).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toast.getByText('Moved to Housing', { exact: true })).toBeVisible();
    await expect(chips).toHaveCount(0);
    await expect(card.getByRole('heading', { name: 'To sort' })).toBeFocused();

    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(chips).toHaveText(['Housing?']);
    const bodies = writes.filter(({ path }) => path === '/api/categories/assignments').map(({ body }) => body);
    expect(bodies).toEqual([
      { bookings: [idOf('Testkleidung Shop')], categoryId: groceries },
      { bookings: [idOf('Rent December')], categoryId: housing },
      { bookings: [idOf('Rent December')], categoryId: null },
    ]);
  });

  test('one booking, none in a synced month, and none in a month not fully synced', async ({ page }) => {
    let uncategorized = 1;
    let overview = overviewCovering('2026-06-01', '2026-12-13');
    await openDashboard(page, layoutWith(toSortCard(1)), {
      'GET /api/overview': () => ok(overview),
      'GET /api/transactions': (request) =>
        uncategorized === 0
          ? ok({
              transactions: [],
              uncategorized,
              counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
            } satisfies TransactionsResponse)
          : counting(uncategorized)(request),
    });
    const card = region(page, 'To sort');
    await expect(card.getByText('1 booking without a category', { exact: true })).toBeVisible();

    uncategorized = 0;
    await page.reload();
    await expect(card.getByText('Every booking has a category', { exact: true })).toBeVisible();
    await expect(card.getByRole('link')).toHaveCount(0);
    await expect(card.getByRole('listitem')).toHaveCount(0);
    await expect(card.getByText(/^Synced from/)).toHaveCount(0);

    overview = overviewCovering('2026-06-01', '2026-12-05');
    await page.reload();
    await expect(card.getByText('Every booking has a category', { exact: true })).toBeVisible();
    await expect(card.getByText('Synced from 1 June to 5 December. Totals cover only those days.')).toBeVisible();
  });

  test('a failed read shows the error, and Try again reads again', async ({ page }) => {
    let failing = true;
    await openDashboard(page, layoutWith(toSortCard()), {
      'GET /api/transactions': (request) => (failing && request.query.filter === 'uncategorized' ? failed : answer(request)),
    });
    const card = region(page, 'To sort');
    await expect(card.getByRole('alert')).toContainText('Bookings to sort could not be loaded', { timeout: 15_000 });
    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card.getByText('9 bookings without a category', { exact: true })).toBeVisible();
  });

  test('hidden amounts mask the rows', async ({ page }) => {
    await openDashboard(page, layoutWith(toSortCard(1)), hiddenAmounts);
    await expect(region(page, 'To sort').getByRole('listitem')).toHaveCount(5);
    await expect(region(page, 'To sort').getByText('••••', { exact: true })).toHaveCount(5);
  });

  test('a focus or a click made without a pointer or a key ends the arrival', async ({ page }) => {
    await openDashboard(page, null);
    const all = table(page).getByRole('radio', { name: /^All/ });
    /** Changes the page's height, which an arrival that still runs follows, and waits until it would have. */
    const resize = async (height: number) => {
      await page.setViewportSize({ width: height, height });
      await page.evaluate(async () => {
        for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
      });
    };
    await page.setViewportSize({ width: 900, height: 900 });
    await page.goto('/categories?filter=uncategorized');
    await expectAtTable(page);
    await all.evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
    await resize(700);
    await expect(all).toBeFocused();

    await page.goto('/categories?filter=uncategorized');
    await expectAtTable(page);
    await all.evaluate((element: HTMLElement) => element.click());
    await expect(all).toBeChecked();
    await page.evaluate(() => window.scrollTo(0, 0));
    await resize(900);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('the table starts with All once it was deleted and added again after the visit', async ({ page }) => {
    await openDashboard(page, null);
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto('/categories?filter=uncategorized');
    await expectAtTable(page);
    await startEditing(page);
    await chooseInMenu(page, 'Transactions', 'Delete');
    await expect(liveRegion(page)).toHaveText('Transactions card deleted.');
    await toolbar(page).getByRole('button', { name: 'Add card' }).click();
    await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: 'Transactions', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Transactions added.');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect(toolbar(page)).toHaveCount(0);
    await expect(table(page).getByRole('radio', { name: /^All/ })).toBeChecked();
    await expect(heading(page)).not.toBeFocused();
  });

  test('a visit through the link while Categories is open starts the table over, and any other value changes nothing', async ({ page }) => {
    await openDashboard(page, null);
    const visit = (search: string) => page.evaluate((query) => window.history.pushState({}, '', `/categories${query}`), search);
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto('/categories?filter=uncategorized');
    await expectAtTable(page);

    // Another month, filter and search, then the link again.
    await region(page, 'Where the money went').getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'November 2026' }).click();
    await table(page).getByRole('radio', { name: /^All/ }).click();
    await table(page).getByRole('searchbox', { name: 'Search transactions' }).fill('Testmarkt');
    await expect(table(page).getByRole('radio', { name: /^All/ })).toHaveText('All 7');
    await visit('?filter=uncategorized');
    await expectAtTable(page);
    await expect(table(page).getByRole('searchbox', { name: 'Search transactions' })).toHaveValue('');
    await expect(noCategory(page)).toHaveText('No category 9');

    // Later reads leave the reader where they are.
    await page.keyboard.press('Tab');
    await page.evaluate(() => window.scrollTo(0, 0));
    await region(page, 'Where the money went').getByRole('tab', { name: 'Ranking' }).click();
    await expect(region(page, 'Where the money went').getByRole('tab', { name: 'Ranking' })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.goto('/categories?filter=pending');
    await expect(table(page).getByRole('radio', { name: /^All/ })).toBeChecked();
    await expect(heading(page)).not.toBeFocused();
  });
});

/** Runs in the page: how many pixels lie between the ring of `donut` and the farthest corner of its total's text box. */
function roomInRing(donut: Element): number {
  const total = donut.querySelector('span');
  // A sector's path draws its outer arc and its inner one: "A 75,75,0,…" and "A 48,48,0,…".
  const path = donut.querySelector('.recharts-sector')?.getAttribute('d') ?? '';
  const radii = [...path.matchAll(/A\s*([\d.]+)/g)].map(([, radius]) => Number(radius));
  if (total === null || radii.length !== 2) throw new Error('A donut has a total and a ring.');
  const ring = donut.getBoundingClientRect();
  const [x, y] = [ring.left + ring.width / 2, ring.top + ring.height / 2];
  const text = document.createRange();
  text.selectNodeContents(total);
  const { left, right, top, bottom } = text.getBoundingClientRect();
  return Math.min(...radii) - Math.hypot(Math.max(right - x, x - left), Math.max(bottom - y, y - top));
}

test.describe('Spending this month', () => {
  const title = 'Spending this month';
  const spendingCard = (step = 1): AddedCard => ({ id: 'month-spending', type: 'monthSpending', w: 5, step });
  const chartsPage = (page: Page) => region(page, 'Where the money went');
  const legend = (card: Locator) => texts(card.getByRole('tabpanel', { name: 'Share' }).getByRole('listitem'));
  const ranking = async (card: Locator) => {
    await card.getByRole('tab', { name: 'Ranking' }).click();
    const list = card.getByRole('tabpanel', { name: 'Ranking' }).getByRole('list');
    await expect(list).toBeVisible();
    return [await list.getAttribute('aria-label'), ...(await texts(list.getByRole('listitem')))];
  };
  /** The spending read of any period, answering `totals`. */
  const spendingOf =
    (totals: SpendingTotal[]): MockApi[string] =>
    () =>
      ok({ totals, uncategorizedIncome: [], transfers: [] } satisfies SpendingResponse);

  test('shows the Share and the Ranking of the Categories page, and opens that page', async ({ page }) => {
    const api = await openDashboard(page, null);
    await addCard(page, title);
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'month-spending')).toMatchObject({ type: 'monthSpending', w: 5, step: 1 });

    const card = region(page, title);
    const description = card.getByText(/ spent from 1–14 December$/);
    await expect(description).toBeVisible();
    await expect(card.getByText('Synced from 16 September to 12 December. Totals cover only those days.')).toBeVisible();
    await expect(card.getByRole('tab')).toHaveText(['Share', 'Ranking']);
    const shown = { spent: await description.textContent(), share: await legend(card), ranking: await ranking(card) };
    expect(shown.share.length).toBeGreaterThan(3);

    await card.getByRole('link', { name: 'Categories' }).click();
    await expect(page).toHaveURL('/categories');
    await expect(chartsPage(page).getByText(shown.spent ?? '', { exact: true })).toBeVisible();
    await chartsPage(page).getByRole('tab', { name: 'Share' }).click();
    expect(await legend(chartsPage(page))).toEqual(shown.share);
    expect(await ranking(chartsPage(page))).toEqual(shown.ranking);
  });

  test('follows the stored options of the Categories page', async ({ page }) => {
    const layout = layoutWith(spendingCard());
    await openDashboard(page, layout, {
      'GET /api/preferences/views/:page': storedOptions(layout, { categories: { groupSmallShares: false } }),
    });
    const card = region(page, title);
    const rows = card.getByRole('listitem');
    await expect(rows.filter({ hasText: 'Subscriptions' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Other' })).toHaveCount(0);
    const shown = await legend(card);
    await card.getByRole('link', { name: 'Categories' }).click();
    await chartsPage(page).getByRole('tab', { name: 'Share' }).click();
    await expect(chartsPage(page).getByRole('listitem').filter({ hasText: 'Subscriptions' })).toHaveCount(1);
    expect(await legend(chartsPage(page))).toEqual(shown);
  });

  test('this card and the Category card count every owned account but the savings accounts', async ({ page }) => {
    const housing = fixtureCategories.categories.find(({ name }) => name === 'Housing')?.id ?? '';
    const asked: (string | undefined)[] = [];
    const api = categoryApi({ today }).handlers;
    const recorded =
      (path: string): MockApi[string] =>
      (request) => {
        asked.push(request.query.accounts);
        return api[path]?.(request) ?? failed;
      };
    await openDashboard(page, layoutWith(spendingCard(), { id: 'category-1', type: 'category', w: 5, step: 1, category: housing }), {
      'GET /api/spending': recorded('GET /api/spending'),
      'GET /api/spending/monthly': recorded('GET /api/spending/monthly'),
    });
    await expect(region(page, title).getByRole('listitem').first()).toBeVisible();
    await expect(region(page, 'Housing').getByRole('img')).toBeVisible();
    const [everyday, , joint] = fixtureBookingAccounts;
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(new Set(asked)).toEqual(new Set([`${everyday?.id},${joint?.id}`]));
  });

  test('a month with only uncategorised income says that nothing was spent', async ({ page }) => {
    await openDashboard(page, layoutWith(spendingCard()), {
      'GET /api/overview': () => ok(overviewCovering('2026-06-01', '2026-12-13')),
      'GET /api/spending': () =>
        ok({
          totals: [],
          uncategorizedIncome: [{ currency: 'EUR', incomeMinor: '2500', count: 1 }],
          transfers: [],
        } satisfies SpendingResponse),
    });
    const card = region(page, title);
    await expect(card.getByText('Nothing spent from 1–14 December', { exact: true })).toHaveCount(1);
    await expect(card.getByRole('tab')).toHaveCount(0);
  });

  test('each size step draws a larger donut, as on the Categories page', async ({ page }) => {
    for (const [step, size] of [160, 208, 288].entries()) {
      await openDashboard(page, layoutWith({ ...spendingCard(step), w: 10 }));
      const donut = main(page).locator('[data-card-id="month-spending"]').locator('[role="img"]');
      await expect(donut).toBeVisible();
      expect(Math.round((await laidOut(donut))[0].width)).toBe(size);
    }
  });

  for (const width of [1440, 390]) {
    test(`at ${width} px a six-digit total fits inside the ring at every size, here and on the Categories page`, async ({ page }) => {
      const housing = fixtureCategories.categories.find(({ name }) => name === 'Housing')?.id ?? '';
      const totals = [{ currency: 'EUR', categoryId: housing, spentMinor: '12345678', count: 1 }];
      const { categories } = fixtureDefaultLayouts;
      // The last one is the smallest height the card may have, which counts on the wide grid only.
      const sizes = [{ step: 0 }, { step: 1 }, { step: 2 }, { step: 1, h: 1 }];
      let size = sizes[0];
      await page.clock.setFixedTime(now);
      await mockApi(page, {
        ...categoryApi({ today }).handlers,
        'GET /api/spending': (request) => spendingOf(totals)?.(request) ?? failed,
        'GET /api/preferences/views/:page': async (request) => {
          const views = storedViews({
            dashboard: layoutWith({ ...spendingCard(), ...size, w: 4 }),
            categories: { ...categories, cards: categories.cards.map((card) => ({ ...card, ...size, w: 6 })) },
          });
          return (await views['GET /api/preferences/views/:page']?.(request)) ?? failed;
        },
      });
      await page.setViewportSize({ width, height: 900 });
      const room: Record<string, number> = {};
      for (const [path, name] of [
        ['/', title],
        ['/categories', 'Where the money went'],
      ] as const) {
        for (size of sizes) {
          await page.goto(path);
          await region(page, name).getByRole('tab', { name: 'Share' }).click();
          const donut = region(page, name).getByRole('img', { name: /^Share of spending/ });
          await expect(donut.getByText('€123,456.78', { exact: true })).toBeVisible();
          await expect(donut.locator('.recharts-sector')).toHaveCount(1);
          room[`${path} at ${JSON.stringify(size)}`] = await donut.evaluate(roomInRing);
        }
      }
      expect(Object.entries(room).filter(([, pixels]) => pixels <= 0)).toEqual([]);
    });
  }

  test('nothing spent is confirmed only for a synced month, and a month with only income keeps the tabs', async ({ page }) => {
    let overview = overviewCovering('2026-06-01', '2026-12-13');
    let totals: SpendingTotal[] = [];
    await openDashboard(page, layoutWith(spendingCard()), {
      'GET /api/overview': () => ok(overview),
      'GET /api/spending': (request) => spendingOf(totals)?.(request) ?? failed,
    });
    const card = region(page, title);
    await expect(card.getByRole('heading', { name: 'Nothing spent from 1–14 December' })).toBeVisible();
    await expect(card.getByRole('tab')).toHaveCount(0);

    const groceries = fixtureCategories.categories.find(({ name }) => name === 'Groceries')?.id ?? '';
    totals = [{ currency: 'EUR', categoryId: groceries, spentMinor: '-2500', count: 1 }];
    await page.reload();
    await expect(card.getByText('Nothing spent from 1–14 December', { exact: true }).first()).toBeVisible();
    await card.getByRole('tab', { name: 'Ranking' }).click();
    await expect(card.getByRole('tabpanel', { name: 'Ranking' }).getByRole('listitem')).toHaveText('Groceries+€25.00');

    totals = [];
    overview = overviewCovering('2026-06-01', '2026-12-05');
    await page.reload();
    await expect(card.getByRole('heading', { name: 'Not synced yet' })).toBeVisible();
    await expect(card.getByText('Bookings after 5 December are not synced yet')).toBeVisible();
  });

  test('the dashboard does not wait for the options, and a failed read of them or of the spending shows the error', async ({ page }) => {
    let failing: 'options' | 'spending' | null = 'options';
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const layout = layoutWith(spendingCard());
    const spending = categoryApi({ today }).handlers['GET /api/spending'];
    await openDashboard(page, layout, {
      'GET /api/preferences/views/:page': async (request) => {
        if (request.params.page === 'categories') await held;
        if (request.params.page === 'categories' && failing === 'options') return failed;
        return (await storedOptions(layout, {})?.(request)) ?? failed;
      },
      'GET /api/spending': async (request) => (failing === 'spending' ? failed : ((await spending?.(request)) ?? failed)),
    });
    const card = region(page, title);
    await expect(region(page, 'Recent transactions').getByRole('listitem')).toHaveCount(5);
    await expect(card.getByRole('status', { name: 'Spending this month, loading' })).toBeVisible();
    release();
    await expect(card.getByRole('alert')).toContainText('Spending could not be loaded', { timeout: 15_000 });
    failing = 'spending';
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card.getByRole('alert')).toHaveCount(0);
    await expect(card.getByRole('alert')).toContainText('Spending could not be loaded', { timeout: 15_000 });
    failing = null;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card.getByText(/ spent from 1–14 December$/)).toBeVisible();
  });

  test('hidden amounts mask the total, the legend and the ranking', async ({ page }) => {
    await openDashboard(page, layoutWith(spendingCard()), hiddenAmounts);
    const card = region(page, title);
    await expect(card.getByText('•••• spent from 1–14 December', { exact: true })).toBeVisible();
    expect((await ranking(card)).join()).not.toMatch(/€/);
    expect(await card.textContent()).not.toMatch(/€/);
  });
});

test.describe('Net worth forecast', () => {
  const type = 'Net worth forecast';
  const forecastCard = (change: Partial<AddedCard> = {}): AddedCard => ({
    id: 'net-worth-forecast',
    type: 'netWorthForecast',
    w: 5,
    step: 1,
    ...change,
  });
  const gridCard = (page: Page) => main(page).locator('[data-card-id="net-worth-forecast"]');
  const euros = (minor: string) => formatAmount(minor, 'EUR', fixtureMe.preferences.locale);

  /** The queries of the reads the card sends: the forecast, and the six months of history its chart shows. */
  function cardReads(page: Page) {
    const reads: Record<string, string>[] = [];
    page.on('request', (request) => {
      const { pathname, searchParams } = new URL(request.url());
      const query = Object.fromEntries(searchParams);
      if (pathname === '/api/forecast' || (pathname === '/api/net-worth/history' && query.months === '6'))
        reads.push({ pathname, ...query });
    });
    return reads;
  }

  test('shows the summary of the Forecast page from the net worth of today, and opens that page', async ({ page }) => {
    const api = await openDashboard(page, null);
    await addCard(page, type);
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'net-worth-forecast')).toMatchObject({ type: 'netWorthForecast', w: 5, step: 1 });

    const card = region(page, 'Net worth in 12 months');
    const { summary } = fixtureForecast(12, today);
    await expect(card.getByText(euros(summary.netWorthMinor), { exact: true })).toBeVisible();
    const change = await card
      .getByText(/^by December 2027$/)
      .locator('..')
      .textContent();
    const finding = await card.getByRole('img').getAttribute('aria-label');
    expect(change).toContain(euros(summary.changeMinor));
    await expect(card.getByRole('radiogroup')).toHaveCount(0);
    await expect(card.locator('dl')).toHaveCount(0);

    await card.getByRole('link', { name: 'Forecast' }).click();
    await expect(page).toHaveURL('/forecast');
    await expect(card.getByRole('radiogroup', { name: 'Horizon' })).toBeVisible();
    await expect(card.getByText(euros(summary.netWorthMinor), { exact: true })).toBeVisible();
    expect(
      await card
        .getByText(/^by December 2027$/)
        .locator('..')
        .textContent(),
    ).toBe(change);
    await expect(card.getByRole('img')).toHaveAccessibleName(finding ?? '');
  });

  test('reads the stored horizon with the trend accounts and counted buckets of the dashboard, and starts at its net worth', async ({
    page,
  }) => {
    const reads = cardReads(page);
    const layout = layoutWith(forecastCard({ w: 10 }));
    const [everyday] = fixtureLoginGroup().items;
    const trendAccounts = [everyday?.id ?? ''];
    await openDashboard(page, layout, {
      'GET /api/preferences/views/:page': storedOptions(layout, {
        // The calendar's option belongs to the Forecast page alone.
        forecast: { horizon: 24, calendarEntries: 'all' },
        dashboard: { trendAccounts, subtractCreditCards: false },
      }),
    });
    const card = region(page, 'Net worth in 24 months');
    await expect(card.getByText(euros(fixtureForecast(24, today).summary.netWorthMinor), { exact: true })).toBeVisible();
    await expect(
      card.getByText(`Today ${euros(fixtureOverview.netWorth.totals[0]?.total.amountMinor ?? '')}`, { exact: true }),
    ).toBeVisible();
    expect(reads).toEqual([
      { pathname: '/api/forecast', months: '24', accounts: trendAccounts.join(','), investments: 'true', liabilities: 'false' },
      { pathname: '/api/net-worth/history', months: '6', investments: 'true', liabilities: 'false' },
    ]);
    await expect(main(page).getByRole('radiogroup', { name: 'Calendar entries' })).toHaveCount(0);
  });

  test('each size step draws a taller chart, as on the Forecast page', async ({ page }) => {
    for (const [step, size] of [192, 240, 288].entries()) {
      await openDashboard(page, layoutWith(forecastCard({ step })));
      const chart = gridCard(page).locator('svg.recharts-surface').first();
      await expect(chart).toBeVisible();
      expect(Math.round((await laidOut(chart))[0].height)).toBe(size);
    }
  });

  test('too little history and trend accounts the forecast cannot read show the texts of the Forecast page', async ({ page }) => {
    const reads = cardReads(page);
    let layout = layoutWith(forecastCard());
    let trendAccounts: string[] | null = null;
    await openDashboard(page, layout, {
      'GET /api/preferences/views/:page': async (request) =>
        (await storedOptions(layout, { dashboard: { trendAccounts } })?.(request)) ?? failed,
      'GET /api/forecast': () => ok(fixtureNotEnoughHistory),
    });
    const card = region(page, 'Net worth in 12 months');
    await expect(card.getByRole('heading', { name: 'Not enough history yet', level: 3 })).toBeVisible();
    await expect(
      card.getByText('The forecast needs 2 complete months of bookings on your accounts. You have 1.', { exact: true }),
    ).toBeVisible();
    await expect(card.getByRole('link', { name: 'Forecast' })).toBeVisible();
    expect(reads.map(({ pathname }) => pathname)).toEqual(['/api/forecast']);

    // The forecast refuses an account the user only views, so nothing is asked.
    reads.length = 0;
    trendAccounts = [fixtureSharedGroup.items[0]?.id ?? ''];
    layout = layoutWith(forecastCard({ step: 2 }));
    await page.reload();
    await expect(card.getByRole('heading', { name: 'No forecast for these accounts', level: 3 })).toBeVisible();
    await expect(
      card.getByText("The forecast needs synced accounts you own, in one currency. Change the accounts in the dashboard's month trend.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(main(page).getByRole('status', { name: /, loading$/ })).toHaveCount(0);
    expect(reads).toEqual([]);
  });

  test('a failed read of the options or of the forecast shows the error, and Try again reads again', async ({ page }) => {
    let failing: 'options' | 'forecast' | null = 'options';
    const layout = layoutWith(forecastCard());
    const forecast = forecastApi({ today }).handlers['GET /api/forecast'];
    await openDashboard(page, layout, {
      'GET /api/preferences/views/:page': async (request) =>
        request.params.page === 'forecast' && failing === 'options' ? failed : ((await storedOptions(layout, {})?.(request)) ?? failed),
      'GET /api/forecast': async (request) => (failing === 'forecast' ? failed : ((await forecast?.(request)) ?? failed)),
    });
    await expect(region(page, type).getByRole('alert')).toContainText('Forecast could not be loaded', { timeout: 15_000 });
    await expect(region(page, 'Recent transactions').getByRole('listitem')).toHaveCount(5);
    failing = 'forecast';
    await region(page, type).getByRole('button', { name: 'Try again' }).click();
    const card = region(page, 'Net worth in 12 months');
    await expect(card.getByRole('alert')).toContainText('Forecast could not be loaded', { timeout: 15_000 });
    failing = null;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card.getByText(euros(fixtureForecast(12, today).summary.netWorthMinor), { exact: true })).toBeVisible();
  });

  test('hidden amounts mask the figure, the change and the chart', async ({ page }) => {
    await openDashboard(page, layoutWith(forecastCard()), hiddenAmounts);
    const card = region(page, 'Net worth in 12 months');
    await expect(card.getByText('••••', { exact: true }).first()).toBeVisible();
    await expect(card.getByRole('img')).not.toHaveAccessibleName(/€/);
    expect(await card.textContent()).not.toMatch(/€|%/);
  });
});

test('the cards on own bookings show nothing to a user without a bank account of their own', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  const cards = (['monthSpending', 'toSort', 'netWorthForecast'] as const).map((type) => ({ id: type.toLowerCase(), type, w: 5, step: 1 }));
  await openDashboard(page, layoutWith(...cards), { 'GET /api/overview': () => ok({ ...fixtureOverview, banks: [] }) });
  await expect(main(page).locator('[data-card-id="net-worth"]')).toBeVisible();
  for (const { id } of cards) await expect(main(page).locator(`[data-card-id="${id}"]`)).toHaveCount(0);
  expect(asked.filter((path) => path === '/api/forecast' || path === '/api/spending')).toEqual([]);
});
