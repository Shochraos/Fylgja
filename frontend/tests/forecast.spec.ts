import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import type { DashboardViewOptions, ForecastViewOptions } from '../src/lib/view-options';
import {
  fixtureCodeGroup,
  fixtureForecast,
  fixtureLoginGroup,
  fixtureMe,
  fixtureNotEnoughHistory,
  fixtureSharedGroup,
} from './support/fixtures';
import { defaultMockApi, forecastApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The forecast page against the mocked API.

const ok = (json: unknown): MockReply => ({ status: 200, json });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const panelToggle = (page: Page) => page.getByRole('button', { name: 'Toggle page settings' });

/** Answers the forecast page's options the last write left, as the server does; other pages get the defaults. */
function storedForecastOptions(initial: ForecastViewOptions) {
  const store = { options: initial, reads: 0 };
  const defaultRead = defaultMockApi['GET /api/preferences/views/:page'];
  const defaultWrite = defaultMockApi['PUT /api/preferences/views/:page'];
  return {
    store,
    handlers: {
      'GET /api/preferences/views/:page': (request: MockRequest) => {
        if (request.params.page !== 'forecast') return defaultRead?.(request) ?? ok(null);
        store.reads += 1;
        return ok({ options: store.options });
      },
      'PUT /api/preferences/views/:page': (request: MockRequest) => {
        if (request.params.page !== 'forecast') return defaultWrite?.(request) ?? ok(null);
        store.options = request.body as ForecastViewOptions;
        return ok({ options: store.options });
      },
    },
  };
}

test('the panel toggle saves panelOpen in the forecast options, and a reload keeps the panel closed', async ({ page }) => {
  const stored = storedForecastOptions({ panelOpen: true, horizon: 12 });
  const api = await mockApi(page, stored.handlers);
  await page.goto('/forecast');
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => stored.store.reads).toBeGreaterThan(0);

  await panelToggle(page).click();
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(() => api.writes.map(({ method, path, body }) => ({ request: `${method} ${path}`, body })))
    .toEqual([{ request: 'PUT /api/preferences/views/forecast', body: { panelOpen: false, horizon: 12 } }]);

  const readsBefore = stored.store.reads;
  await page.reload();
  await expect.poll(() => stored.store.reads).toBeGreaterThan(readsBefore);
  await expect(panelToggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(panel(page)).toHaveCount(0);
});

// Tuesday 15 December 2026, 11:00 in Berlin.
const now = new Date('2026-12-15T10:00:00Z');
const today = '2026-12-15';
const locale = 'en-DE';
const euros = (minor: string) => formatAmount(minor, 'EUR', locale);
/** A change as the page shows it: a plus sign when it rises. */
const signedEuros = (minor: string) => (BigInt(minor) > 0n ? `+${euros(minor)}` : euros(minor));
/** Whole euros, compact: `"€96.2K"`. */
const compactEuros = (minor: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 })
    .format(Math.round(Number(minor) / 100))
    .replace('-', '\u2212');
const monthYear = (month: string, style: 'long' | 'short') =>
  new Intl.DateTimeFormat(locale, { month: style, year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`));
/** The change's share of today's net worth, one decimal, with the decimal separator of the euro amounts: `"12.3%"`. */
const percentOf = (change: string, start: string) => {
  const decimal = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
    .formatToParts(1.5)
    .find(({ type }) => type === 'decimal');
  return `${((Number(change) / Number(start)) * 100)
    .toFixed(1)
    .replace('-', '\u2212')
    .replace('.', decimal?.value ?? '.')}%`;
};
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const main = (page: Page) => page.getByRole('main');
const summary = (page: Page, months = 12) => main(page).getByRole('region', { name: `Net worth in ${months} months` });
const horizon = (page: Page) => main(page).getByRole('radiogroup', { name: 'Horizon' });
/** The chart's text alternative; the summary's only image. */
const chart = (card: Locator) => card.getByRole('img');

/** The dashboard's trend accounts by default: the owned checking accounts, in overview order. */
const defaultTrendAccounts = [fixtureLoginGroup().items[0]?.id, fixtureCodeGroup.items[0]?.id].join(',');

const dashboardOptions = (changes: Partial<DashboardViewOptions> = {}): DashboardViewOptions => ({
  panelOpen: true,
  trendAccounts: null,
  showProjection: true,
  compareLastMonth: true,
  shadeWeekends: true,
  countInvestments: true,
  subtractCreditCards: true,
  history: '12m',
  sections: { recentTransactions: true, comingUp: true },
  ...changes,
});

/** Paths of the forecast reads that take the cash accounts. */
const accountReads = ['/api/forecast', '/api/forecast/days', '/api/forecast/upcoming'];

/** Records the query of every forecast read that takes the cash accounts. */
function forecastReads(page: Page) {
  const reads: Record<string, string>[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && accountReads.includes(url.pathname)) reads.push(Object.fromEntries(url.searchParams));
  });
  return reads;
}

test.describe('summary', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test('the summary shows the forecast at the horizon, its change, the four stats and the chart', async ({ page }) => {
    const forecast = fixtureForecast(12, today);
    const { summary: figures, start } = forecast;
    const horizonMonth = forecast.months.at(-1)?.month ?? '';
    await mockApi(page, forecastApi({ today }).handlers);
    await page.goto('/forecast');

    const card = summary(page);
    await expect(card.getByRole('heading', { name: 'Net worth in 12 months', level: 2 })).toBeVisible();
    await expect(
      card.getByText('Estimate if you keep spending like in the last 3 months with a 5 % return a year', { exact: true }),
    ).toBeVisible();
    await expect(card.getByText(euros(figures.netWorthMinor), { exact: true })).toBeVisible();
    await expect(
      card.getByText(`${signedEuros(figures.changeMinor)} (${percentOf(figures.changeMinor, start.netWorthMinor)})`, { exact: true }),
    ).toBeVisible();
    await expect(card.getByText(`by ${monthYear(horizonMonth, 'long')}`, { exact: true })).toBeVisible();

    await expect(card.locator('dt')).toHaveText([
      'Likely range',
      'Saved per month',
      'Investment growth',
      `Lowest cash, ${monthYear(figures.lowestCash.day, 'short')}`,
    ]);
    await expect(card.locator('dd')).toHaveText([
      `${compactEuros(figures.lowMinor)} to ${compactEuros(figures.highMinor)}`,
      signedEuros(figures.savedPerMonthMinor),
      signedEuros(figures.investmentGrowthMinor),
      euros(figures.lowestCash.amountMinor),
    ]);

    await expect(horizon(page).getByRole('radio', { name: '12 months' })).toHaveAttribute('aria-checked', 'true');
    await expect(horizon(page).getByRole('radio')).toHaveText(['3', '6', '12', '24', '36']);
    // The text alternative names the month the forecast reaches, with the figure and its range.
    await expect(chart(card)).toHaveAccessibleName(new RegExp(monthYear(horizonMonth, 'long')));
    await expect(chart(card)).toHaveAccessibleName(new RegExp(escaped(euros(figures.netWorthMinor))));
    // The legend: the summary's only list.
    await expect(card.getByRole('listitem')).toHaveText(['Actual', 'Forecast', 'Likely range', 'Planned event']);
  });

  test('a horizon from the toggle is saved and read with the trend accounts and the counted buckets', async ({ page }) => {
    const reads = forecastReads(page);
    const api = await mockApi(page, forecastApi({ today }).handlers);
    await page.goto('/forecast');
    await expect(summary(page)).toBeVisible();

    await horizon(page).getByRole('radio', { name: '24 months' }).click();
    await expect
      .poll(() => api.writes.map(({ method, path, body }) => ({ request: `${method} ${path}`, body })))
      .toEqual([{ request: 'PUT /api/preferences/views/forecast', body: { panelOpen: true, horizon: 24 } }]);
    await expect
      .poll(() => reads)
      .toContainEqual({ months: '24', accounts: defaultTrendAccounts, investments: 'true', liabilities: 'true' });

    const card = summary(page, 24);
    await expect(card.getByRole('heading', { name: 'Net worth in 24 months', level: 2 })).toBeVisible();
    const horizonMonth = fixtureForecast(24, today).months.at(-1)?.month ?? '';
    await expect(card.getByText(`by ${monthYear(horizonMonth, 'long')}`, { exact: true })).toBeVisible();
    await expect(horizon(page).getByRole('radio', { name: '24 months' })).toHaveAttribute('aria-checked', 'true');
    await expect(horizon(page).getByRole('radio', { name: '12 months' })).toHaveAttribute('aria-checked', 'false');
  });

  test('too little history shows how many complete months the forecast needs', async ({ page }) => {
    await mockApi(page, { ...forecastApi({ today }).handlers, 'GET /api/forecast': () => ok(fixtureNotEnoughHistory) });
    await page.goto('/forecast');

    await expect(main(page).getByRole('heading', { name: 'Not enough history yet', level: 2 })).toBeVisible();
    await expect(
      main(page).getByText('The forecast needs 2 complete months of bookings on your accounts. You have 1.', { exact: true }),
    ).toBeVisible();
    await expect(main(page).getByRole('heading', { name: 'Net worth in 12 months' })).toHaveCount(0);
    await expect(horizon(page)).toHaveCount(0);
  });

  test('trend accounts the forecast cannot read show the unavailable state and send no forecast read', async ({ page }) => {
    const reads = forecastReads(page);
    const viewedAccount = fixtureSharedGroup.items[0]?.id ?? '';
    const defaultRead = defaultMockApi['GET /api/preferences/views/:page'];
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      'GET /api/preferences/views/:page': (request: MockRequest) =>
        request.params.page === 'dashboard'
          ? ok({ options: dashboardOptions({ trendAccounts: [viewedAccount] }) })
          : (defaultRead?.(request) ?? ok(null)),
    });
    await page.goto('/forecast');

    await expect(main(page).getByRole('heading', { name: 'No forecast for these accounts', level: 2 })).toBeVisible();
    await expect(
      main(page).getByText(
        "The forecast needs synced accounts you own, in one currency. Change the accounts in the dashboard's month trend.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(main(page).getByRole('heading', { name: 'Net worth in 12 months' })).toHaveCount(0);
    expect(reads).toEqual([]);
  });

  test('a failed forecast read shows the error, and Try again reads again', async ({ page }) => {
    let failing = true;
    const handlers = forecastApi({ today }).handlers;
    const ready = handlers['GET /api/forecast'];
    await mockApi(page, {
      ...handlers,
      'GET /api/forecast': (request: MockRequest) =>
        failing || ready === undefined ? { status: 500, json: { error: 'internalError' } } : ready(request),
    });
    await page.goto('/forecast');

    const failure = main(page).getByText('Forecast could not be loaded', { exact: true });
    // The read retries a server error twice before the page gives up.
    await expect(failure).toBeVisible({ timeout: 10_000 });
    await expect(summary(page)).toHaveCount(0);

    failing = false;
    await main(page).getByRole('button', { name: 'Try again' }).click();
    await expect(summary(page).getByRole('heading', { name: 'Net worth in 12 months' })).toBeVisible();
    await expect(failure).toHaveCount(0);
  });

  test('hidden amounts mask the summary and the chart while the title shows', async ({ page }) => {
    const forecast = fixtureForecast(12, today);
    const horizonMonth = forecast.months.at(-1)?.month ?? '';
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
    });
    await page.goto('/forecast');

    const card = summary(page);
    await expect(card.getByRole('heading', { name: 'Net worth in 12 months', level: 2 })).toBeVisible();
    await expect(card.getByText('••••', { exact: true }).first()).toBeVisible();
    await expect(card.locator('dt')).toHaveCount(4);
    await expect(chart(card)).toHaveAccessibleName(new RegExp(monthYear(horizonMonth, 'long')));
    await expect(card).not.toContainText('€');
    await expect(chart(card)).not.toHaveAccessibleName(/€/);
  });
});
