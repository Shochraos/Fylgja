import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import type { CardLayout, DashboardViewOptions } from '../src/lib/view-options';
import {
  type CashBalanceResponse,
  type ForecastDaysResponse,
  type ForecastUpcomingResponse,
  fixtureBookingAccounts,
  fixtureCashBalance,
  fixtureCreditCardOverview,
  fixtureEmptyCashBalance,
  fixtureFlatCashBalance,
  fixtureForecastDays,
  fixtureForecastUpcoming,
  fixtureNetWorthHistory,
  fixtureOverview,
  fixtureSharedGroup,
  type OverviewResponse,
} from './support/fixtures';
import { gridAtRest } from './support/grid-at-rest';
import { fixtureDefaultLayouts, type MockApi, type MockHandler, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// A change of a page option on the dashboard while its answers are held: every
// card keeps its previous figures, marked busy, and no loading state comes
// back. Instant answers would hide a loading state, so each test holds them.

const now = new Date('2026-12-15T10:00:00Z');
const today = '2026-12-15';
const ok = (json: unknown): MockReply => ({ status: 200, json });
const euros = (minor: string) => formatAmount(minor, 'EUR', 'en-DE');
const isFor = (request: MockRequest, accounts: readonly string[]) => request.query.accounts === accounts.join(',');

const [everyday, savings, joint] = fixtureBookingAccounts;
if (everyday === undefined || savings === undefined || joint === undefined) throw new Error('The fixture lists three booking accounts.');
const viewed = fixtureSharedGroup.items[0]?.id ?? '';
/** The default trend accounts and the savings account, as the panel saves them once Savings is checked. */
const withSavings = [everyday.id, savings.id, joint.id];

const main = (page: Page) => page.getByRole('main');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const card = (page: Page, name: string | RegExp) => main(page).getByRole('region', { name });
const trendCard = (page: Page) => card(page, /^Cash balance in /);
const netWorthCard = (page: Page) => card(page, 'Net worth');
const upcomingCard = (page: Page) => card(page, 'Coming up');
const projection = (page: Page) => trendCard(page).locator('[data-series="projection"]');
const option = (page: Page, name: string) => panel(page).getByRole('switch', { name, exact: true });
const account = (page: Page, name: string) => panel(page).getByRole('checkbox', { name, exact: true });
const skeletons = (page: Page) => page.locator('[data-slot="skeleton"]');

/** Holds the answers of the requests `holds` picks until `release`, and counts them. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = 0;
  return {
    held: () => held,
    release: () => open(),
    hold:
      (holds: (request: MockRequest) => boolean, handler: MockHandler): MockHandler =>
      async (request) => {
        if (holds(request)) {
          held += 1;
          await opened;
        }
        return handler(request);
      },
  };
}

/** The view options with state: a save is what the next read answers. */
function dashboardViews(changes: Partial<DashboardViewOptions> = {}): MockApi {
  let options: DashboardViewOptions = {
    panelOpen: true,
    trendAccounts: null,
    showProjection: true,
    showPreviousMonth: false,
    countInvestments: true,
    subtractCreditCards: true,
    history: '12m',
    layout: null,
    ...changes,
  };
  return {
    'GET /api/preferences/views/:page': () => ok({ options, defaultLayout: fixtureDefaultLayouts.dashboard }),
    'PUT /api/preferences/views/:page': ({ body }) => {
      options = body as DashboardViewOptions;
      return ok({ options });
    },
  };
}

/** The fixture overview with a credit card and the net worth `total`. */
function overviewWith(total: string): OverviewResponse {
  const [first] = fixtureCreditCardOverview.netWorth.totals;
  if (first === undefined) throw new Error('The fixture overview has a total.');
  const totals = [{ ...first, total: { amountMinor: total, currency: 'EUR' } }];
  return { ...fixtureCreditCardOverview, netWorth: { ...fixtureCreditCardOverview.netWorth, totals } };
}

const defaultCash = (month: string): CashBalanceResponse => fixtureCashBalance(month, today);
const defaultDays = fixtureForecastDays('2026-12', today);
if (defaultDays.status !== 'ready') throw new Error('The fixture forecast is ready.');
const oldLow = defaultDays.lowest?.amountMinor ?? '';
const newDays: ForecastDaysResponse = { ...defaultDays, lowest: { day: '2026-12-20', amountMinor: '33300' } };
const defaultUpcoming = fixtureForecastUpcoming(today);
if (defaultUpcoming.status !== 'ready') throw new Error('The fixture forecast is ready.');
/** The fixture's entries under another name. */
const pensions: ForecastUpcomingResponse = {
  ...defaultUpcoming,
  entries: defaultUpcoming.entries.map((entry) => ({ ...entry, name: 'Pension' })),
};

const isNew = (request: MockRequest) => isFor(request, withSavings);

/** The reads of the trend's accounts, where the accounts `withSavings` answer other figures. */
const accountReads = {
  cash: (request: MockRequest) => {
    const month = request.query.month ?? '';
    return ok(isNew(request) ? fixtureFlatCashBalance(month, '777700') : defaultCash(month));
  },
  days: (request: MockRequest) => ok(isNew(request) ? newDays : defaultDays),
  upcoming: (request: MockRequest) => ok(isNew(request) ? pensions : defaultUpcoming),
};

async function openDashboard(page: Page, handlers: MockApi) {
  await page.clock.setFixedTime(now);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, handlers);
  await page.goto('/');
  await expect(netWorthCard(page).locator('[data-bar]').first()).toBeAttached();
  await expect(projection(page).first()).toBeAttached();
  await expect(upcomingCard(page).getByText('Salary').first()).toBeVisible();
  await expect(skeletons(page)).toHaveCount(0);
}

/** The scroll position and the height of each card. */
const places = (page: Page) =>
  page.evaluate(() => ({
    scroll: window.scrollY,
    heights: [...document.querySelectorAll('[data-card-id]')].map((item) => Math.round(item.getBoundingClientRect().height)),
  }));

/** Scrolls the page down and answers where everything then stands. */
async function scrolledPlaces(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(300);
  return places(page);
}

const isBusy = (region: Locator) => expect(region).toHaveAttribute('aria-busy', 'true');
const isSettled = (region: Locator) => expect(region).not.toHaveAttribute('aria-busy');

for (const { name, investments, liabilities } of [
  { name: 'Count investments', investments: 'false', liabilities: 'true' },
  { name: 'Subtract credit cards', investments: 'true', liabilities: 'false' },
]) {
  test(`${name} keeps the page and its figures until the new answers arrive`, async ({ page }) => {
    const answers = gate();
    const changed = ({ query }: MockRequest) => query.investments === investments && query.liabilities === liabilities;
    await openDashboard(page, {
      ...dashboardViews(),
      'GET /api/overview': answers.hold(changed, (request) => ok(overviewWith(changed(request) ? '1234500' : '6495535'))),
      'GET /api/net-worth/history': answers.hold(changed, (request) =>
        ok(changed(request) ? { points: fixtureNetWorthHistory.points.slice(-3) } : fixtureNetWorthHistory),
      ),
    });
    const before = await scrolledPlaces(page);

    await option(page, name).click();
    await expect(option(page, name)).not.toBeChecked();
    await expect.poll(answers.held).toBe(2);
    await isBusy(netWorthCard(page));
    await isBusy(card(page, 'Banks and accounts'));
    await isSettled(trendCard(page));
    await expect(skeletons(page)).toHaveCount(0);
    await expect(netWorthCard(page).getByText(euros('6495535'), { exact: true })).toBeVisible();
    await expect(netWorthCard(page).locator('[data-bar]')).toHaveCount(11);
    await expect(account(page, everyday.displayName)).toBeVisible();
    expect(await places(page)).toEqual(before);

    answers.release();
    await expect(netWorthCard(page).getByText(euros('1234500'), { exact: true })).toBeVisible();
    await expect(netWorthCard(page).locator('[data-bar]')).toHaveCount(3);
    await isSettled(netWorthCard(page));
    await isSettled(card(page, 'Banks and accounts'));
  });
}

test('Edit layout keeps the height of a card that is busy with its previous figures', async ({ page }) => {
  const answers = gate();
  const changed = ({ query }: MockRequest) => query.investments === 'false';
  // An account and a depot alone are lower than a new card, whose height a card takes that still loads.
  const [bank] = fixtureOverview.banks;
  if (bank === undefined) throw new Error('The fixture overview has a bank.');
  const items = bank.items.filter((item) => item.kind === 'depot' || item.id === everyday.id);
  const overview = { ...fixtureOverview, banks: [{ ...bank, items }], shared: [] };
  await openDashboard(page, { ...dashboardViews(), 'GET /api/overview': answers.hold(changed, () => ok(overview)) });
  const banks = card(page, 'Banks and accounts');
  const height = () => banks.evaluate((element) => element.getBoundingClientRect().height);
  const before = await height();

  await option(page, 'Count investments').click();
  await expect.poll(answers.held).toBe(1);
  await isBusy(banks);
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(main(page).getByRole('region', { name: 'Editing layout' })).toBeVisible();
  await gridAtRest(page);
  await isBusy(banks);
  // To the next row of the grid, which is 32 px.
  expect(await height()).toBe(Math.ceil(before / 32) * 32);
  answers.release();
});

test('a net worth without a balance is not busy with the history of the one before', async ({ page }) => {
  const answers = gate();
  const changed = ({ query }: MockRequest) => query.investments === 'false';
  const { netWorth } = fixtureOverview;
  await openDashboard(page, {
    ...dashboardViews(),
    'GET /api/overview': (request) =>
      ok(changed(request) ? { ...fixtureOverview, netWorth: { ...netWorth, totals: [] } } : fixtureOverview),
    'GET /api/net-worth/history': answers.hold(changed, () => ok(fixtureNetWorthHistory)),
  });
  await option(page, 'Count investments').click();
  await expect(netWorthCard(page).getByText('No balance yet.')).toBeVisible();
  await expect.poll(answers.held).toBe(1);
  await isSettled(netWorthCard(page));
  answers.release();
});

test('History keeps the chart until the new answer arrives', async ({ page }) => {
  const answers = gate();
  const longer = ({ query }: MockRequest) => query.months === '24';
  await openDashboard(page, {
    ...dashboardViews(),
    'GET /api/net-worth/history': answers.hold(longer, (request) =>
      ok(longer(request) ? { points: fixtureNetWorthHistory.points.slice(-3) } : fixtureNetWorthHistory),
    ),
  });
  const before = await scrolledPlaces(page);

  await panel(page)
    .getByRole('combobox', { name: /^History/ })
    .click();
  await page.getByRole('option', { name: 'Last 24 months' }).click();
  await expect.poll(answers.held).toBe(1);
  await isBusy(netWorthCard(page));
  await expect(skeletons(page)).toHaveCount(0);
  await expect(netWorthCard(page).locator('[data-bar]')).toHaveCount(11);
  expect(await places(page)).toEqual(before);

  answers.release();
  await expect(netWorthCard(page).locator('[data-bar]')).toHaveCount(3);
  await isSettled(netWorthCard(page));
});

test('other trend accounts keep the balance, the projection and Coming up until the new answers arrive', async ({ page }) => {
  const answers = gate();
  await openDashboard(page, {
    ...dashboardViews(),
    'GET /api/cash-balance': answers.hold(isNew, accountReads.cash),
    'GET /api/forecast/days': answers.hold(isNew, accountReads.days),
    'GET /api/forecast/upcoming': answers.hold(isNew, accountReads.upcoming),
  });
  const before = await scrolledPlaces(page);

  await account(page, savings.displayName).click();
  await expect(account(page, savings.displayName)).toBeChecked();
  await expect.poll(answers.held).toBe(3);
  await isBusy(trendCard(page));
  await isBusy(upcomingCard(page));
  await isSettled(netWorthCard(page));
  await expect(skeletons(page)).toHaveCount(0);
  await expect(trendCard(page).getByText(euros(defaultCash('2026-12').current?.amountMinor ?? ''), { exact: true })).toBeVisible();
  await expect(trendCard(page).locator('dd').nth(2)).toHaveText(euros(oldLow));
  await expect(projection(page).first()).toBeAttached();
  await expect(upcomingCard(page).getByText('Salary').first()).toBeVisible();
  expect(await places(page)).toEqual(before);

  answers.release();
  await expect(trendCard(page).getByText(euros('777700'), { exact: true })).toBeVisible();
  await expect(trendCard(page).locator('dd').nth(2)).toHaveText(euros('33300'));
  await expect(upcomingCard(page).getByText('Pension').first()).toBeVisible();
  await isSettled(trendCard(page));
  await isSettled(upcomingCard(page));
});

test('another month shows its loading state, also while the answer for other accounts is held', async ({ page }) => {
  const answers = gate();
  const held = (request: MockRequest) => isNew(request) || request.query.month === '2026-11';
  await openDashboard(page, { ...dashboardViews(), 'GET /api/cash-balance': answers.hold(held, accountReads.cash) });

  await account(page, savings.displayName).click();
  await isBusy(trendCard(page));
  await expect(trendCard(page).getByRole('status')).toHaveCount(0);

  await trendCard(page)
    .getByRole('button', { name: /^Previous month/ })
    .click();
  await expect(trendCard(page).getByRole('heading', { name: 'Cash balance in November 2026' })).toBeAttached();
  await expect(trendCard(page).getByRole('status', { name: 'Cash balance, loading' })).toBeVisible();
  await expect(trendCard(page)).not.toContainText('€');
});

test('accounts the forecast cannot read show no kept projection, and the next choice brings none back', async ({ page }) => {
  const unreadable = gate();
  const readable = gate();
  const savedOrder = [everyday.id, joint.id, viewed];
  const isNext = (request: MockRequest) => isFor(request, [everyday.id]);
  await openDashboard(page, {
    ...dashboardViews(),
    'GET /api/cash-balance': unreadable.hold((request) => isFor(request, savedOrder), accountReads.cash),
    'GET /api/forecast/days': readable.hold(isNext, () => ok(defaultDays)),
    'GET /api/forecast/upcoming': readable.hold(isNext, (request) => ok(isNext(request) ? pensions : defaultUpcoming)),
  });

  // The balance of the new choice is held and its previous figure stays, but not the projection.
  await account(page, 'Beta Holiday Account').click();
  await expect.poll(unreadable.held).toBe(1);
  await isBusy(trendCard(page));
  await expect(trendCard(page).locator('dt')).toHaveText(['Since 1 Dec', /^Versus /]);
  await expect(projection(page)).toHaveCount(0);
  await expect(upcomingCard(page).getByText('Not enough history yet')).toBeVisible();
  await isSettled(upcomingCard(page));
  unreadable.release();
  await isSettled(trendCard(page));

  // Everyday alone can be forecast: until its answers arrive, the cards stay as they are.
  await account(page, joint.displayName).click();
  await account(page, 'Beta Holiday Account').click();
  await expect.poll(readable.held).toBe(2);
  await isBusy(upcomingCard(page));
  await expect(upcomingCard(page).getByText('Not enough history yet')).toBeVisible();
  await expect(projection(page)).toHaveCount(0);
  await expect(skeletons(page)).toHaveCount(0);

  readable.release();
  await expect(projection(page).first()).toBeAttached();
  await expect(upcomingCard(page).getByText('Pension').first()).toBeVisible();
});

test('a projection in another currency than the balance stays out', async ({ page }) => {
  const dollarId = 'e7f8a9b0-1c2d-4e3f-8a4b-5c6d7e8f9a0b';
  const [group, ...others] = fixtureOverview.banks;
  const [first] = group?.items ?? [];
  if (group === undefined || first?.kind !== 'account') throw new Error('The fixture overview starts with an account.');
  const dollars = { ...first, id: dollarId, displayName: 'Alpha Dollar Account', currency: 'USD', accountKind: 'savings' as const };
  const overview: OverviewResponse = { ...fixtureOverview, banks: [{ ...group, items: [...group.items, dollars] }, ...others] };
  const answers = gate();
  const inDollars = (request: MockRequest) => isFor(request, [dollarId]);
  await openDashboard(page, {
    ...dashboardViews(),
    'GET /api/overview': () => ok(overview),
    'GET /api/cash-balance': (request) =>
      ok(inDollars(request) ? { ...fixtureFlatCashBalance('2026-12', '250000'), currency: 'USD' } : defaultCash('2026-12')),
    'GET /api/forecast/days': answers.hold(inDollars, () => ok(defaultDays)),
    'GET /api/forecast/upcoming': answers.hold(inDollars, () => ok(defaultUpcoming)),
    // The server answers the dollar account, as after a choice in another window.
    'PUT /api/preferences/views/:page': ({ body }) => ok({ options: { ...(body as DashboardViewOptions), trendAccounts: [dollarId] } }),
  });

  await option(page, 'Compare with last month').click();
  await expect(trendCard(page).getByText(formatAmount('250000', 'USD', 'en-DE'), { exact: true })).toBeVisible();
  await expect.poll(answers.held).toBe(2);
  await isBusy(trendCard(page));
  await expect(projection(page)).toHaveCount(0);
  await expect(
    trendCard(page)
      .locator('dt')
      .filter({ hasText: /^(Projected low|Next income)/ }),
  ).toHaveCount(0);
  answers.release();
});

test('the first account of a trend without one is checked at once, before its balance arrives', async ({ page }) => {
  const answers = gate();
  const chosen = (request: MockRequest) => request.query.accounts !== undefined;
  await page.clock.setFixedTime(now);
  await mockApi(page, {
    ...dashboardViews(),
    'GET /api/cash-balance': answers.hold(chosen, (request) =>
      chosen(request) ? accountReads.cash(request) : ok(fixtureEmptyCashBalance('2026-12', null)),
    ),
  });
  await page.goto('/');
  await expect(trendCard(page).getByText('Choose accounts for the trend in the page settings.')).toBeVisible();
  await expect(panel(page).getByRole('checkbox', { checked: true })).toHaveCount(0);

  await account(page, savings.displayName).click();
  await expect.poll(answers.held).toBe(1);
  await isBusy(trendCard(page));
  await expect(account(page, savings.displayName)).toBeChecked();
  answers.release();
  await isSettled(trendCard(page));
});

test('a failed new read shows its error in place of the kept figures, and Try again reads again', async ({ page }) => {
  let failing = true;
  await openDashboard(page, {
    ...dashboardViews(),
    'GET /api/cash-balance': (request) =>
      isNew(request) && failing ? { status: 500, json: { error: 'internalError' } } : accountReads.cash(request),
  });

  await account(page, savings.displayName).click();
  const failure = trendCard(page).getByRole('alert').filter({ hasText: 'Cash balance could not be loaded' });
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(trendCard(page)).not.toContainText('€');

  failing = false;
  await failure.getByRole('button', { name: 'Try again' }).click();
  await expect(trendCard(page).getByText(euros('777700'), { exact: true })).toBeVisible();
});

test('an Account card that changes its account never shows the balance line of the one before', async ({ page }) => {
  const answers = gate();
  const { cards, narrow } = fixtureDefaultLayouts.dashboard;
  const layout: CardLayout = {
    cards: [
      { id: 'account-1', type: 'account', account: everyday.id, x: 0, y: 0, w: 5, step: 0 },
      ...cards.map((item) => ({ ...item, y: item.y + 1 })),
    ],
    narrow: ['account-1', ...narrow],
  };
  await openDashboard(page, {
    ...dashboardViews({ layout }),
    'GET /api/cash-balance': answers.hold((request) => isFor(request, [savings.id]), accountReads.cash),
  });
  const item = main(page).locator('[data-card-id="account-1"]');
  await expect(item.locator('[role="img"]')).toHaveCount(1);
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await main(page)
    .getByRole('button', { name: `${everyday.displayName} options`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Change account' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose an account' });
  await picker.getByRole('radio', { name: savings.displayName }).check();
  const entries = page.waitForResponse((response) => response.url().includes(`/api/transactions?`) && response.url().includes(savings.id));
  await picker.getByRole('button', { name: 'Show', exact: true }).click();

  // Only the balance is still held: with the entries there, a kept balance line would show. Read once, after the page
  // has handled the entries.
  await expect.poll(answers.held).toBe(1);
  await entries;
  await page.waitForTimeout(300);
  await expect(item.locator('h2')).toHaveText(savings.displayName);
  expect(await item.locator('[role="status"]').count()).toBe(1);
  expect(await item.locator('[role="img"]').count()).toBe(0);
  answers.release();
  await expect(item.locator('[role="img"]')).toHaveCount(1);
});
