import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import type { DashboardViewOptions, ForecastViewOptions } from '../src/lib/view-options';
import {
  type ForecastDaysResponse,
  type ForecastEntry,
  fixtureAssumptions,
  fixtureBookingAccounts,
  fixtureCodeGroup,
  fixtureForecast,
  fixtureForecastDays,
  fixtureLoginGroup,
  fixtureMe,
  fixtureNotEnoughHistory,
  fixtureSharedGroup,
} from './support/fixtures';
import {
  categoryApi,
  defaultMockApi,
  fixtureDefaultLayouts,
  forecastApi,
  type MockReply,
  type MockRequest,
  mockApi,
} from './support/mock-api';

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
        return ok({ options: store.options, defaultLayout: fixtureDefaultLayouts.forecast });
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
  const stored = storedForecastOptions({ panelOpen: true, horizon: 12, calendarEntries: 'recurring', layout: null });
  const api = await mockApi(page, stored.handlers);
  await page.goto('/forecast');
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => stored.store.reads).toBeGreaterThan(0);

  await panelToggle(page).click();
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(() => api.writes.map(({ method, path, body }) => ({ request: `${method} ${path}`, body })))
    .toEqual([
      {
        request: 'PUT /api/preferences/views/forecast',
        body: { panelOpen: false, horizon: 12, calendarEntries: 'recurring', layout: null },
      },
    ]);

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
  showPreviousMonth: false,
  shadeWeekends: true,
  countInvestments: true,
  subtractCreditCards: true,
  history: '12m',
  layout: null,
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

  test('the summary shows the forecast at the horizon, its change, the stats and the chart', async ({ page }) => {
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
      'Cash history',
      'Average miss after 30 days',
    ]);
    await expect(card.locator('dd')).toHaveText([
      `${compactEuros(figures.lowMinor)} to ${compactEuros(figures.highMinor)}`,
      signedEuros(figures.savedPerMonthMinor),
      signedEuros(figures.investmentGrowthMinor),
      // The horizon's lowest cash falls below the warning, which screen readers hear too.
      `${euros(figures.lowestCash.amountMinor)}, below your warning`,
      '3 months',
      euros('18000'),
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
      .toEqual([
        {
          request: 'PUT /api/preferences/views/forecast',
          body: { panelOpen: true, horizon: 24, calendarEntries: 'recurring', layout: null },
        },
      ]);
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
          ? ok({ options: dashboardOptions({ trendAccounts: [viewedAccount] }), defaultLayout: fixtureDefaultLayouts.dashboard })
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
      ...forecastApi({ today, assumptions: { ...fixtureAssumptions(today), investmentReturn: '-2.5' } }).handlers,
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
    });
    await page.goto('/forecast');

    const card = summary(page);
    await expect(card.getByRole('heading', { name: 'Net worth in 12 months', level: 2 })).toBeVisible();
    // A falling return reads with a true minus.
    await expect(
      card.getByText('Estimate if you keep spending like in the last 3 months with a \u22122.5 % return a year', { exact: true }),
    ).toBeVisible();
    await expect(card.getByText('••••', { exact: true }).first()).toBeVisible();
    await expect(card.locator('dt')).toHaveCount(6);
    await expect(chart(card)).toHaveAccessibleName(new RegExp(monthYear(horizonMonth, 'long')));
    await expect(card).not.toContainText('€');
    await expect(chart(card)).not.toHaveAccessibleName(/€/);
  });
});

type ReadyDays = Extract<ForecastDaysResponse, { status: 'ready' }>;
type ReadyDay = ReadyDays['days'][number];

/** The fixture's days of `month` seen on the pinned day. */
function readyDays(month: string): ReadyDays {
  const answer = fixtureForecastDays(month, today);
  if (answer.status !== 'ready') throw new Error('The fixture days are always ready.');
  return answer;
}

/** `GET /api/forecast/days` from the pinned day, changed by `change`, recording the months it was asked for. */
function daysApi(change: (answer: ReadyDays) => ReadyDays = (answer) => answer) {
  const months: string[] = [];
  return {
    months,
    handlers: {
      'GET /api/forecast/days': ({ query }: MockRequest) => {
        const month = query.month ?? '';
        months.push(month);
        return ok(change(readyDays(month)));
      },
    },
  };
}

const intlDay = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
/** `"17 December"`. */
const dayMonth = (day: string) => intlDay(day, { day: 'numeric', month: 'long' });
/** `"December"`. */
const monthName = (month: string) => intlDay(`${month}-01`, { month: 'long' });

/** The legend's label of each entry kind. */
const kindLabels: Record<ReadyDay['entries'][number]['kind'], string> = {
  income: 'Income',
  payment: 'Recurring payment',
  transfer: 'Transfer to your own account',
  planned: 'Planned event',
  other: 'Other booking',
};

type EntriesMode = ForecastViewOptions['calendarEntries'];

/** The entries of a day that the calendar shows under `mode`. */
const entriesIn = (day: ReadyDay, mode: EntriesMode) => day.entries.filter(({ kind }) => mode === 'all' || kind !== 'other');

/** The name of a day's button: the entries its cell names, each with its kind, and its balance or projected cash. */
function daySentence(day: ReadyDay, lowest: boolean, mode: EntriesMode = 'recurring'): string {
  const entries = entriesIn(day, mode);
  const named = entries.length > 3 ? entries.slice(0, 2) : entries;
  const parts = named.map((entry) => `${entry.name}, ${kindLabels[entry.kind]} ${signedEuros(entry.amountMinor)}`);
  if (named.length < entries.length) parts.push(`and ${entries.length - named.length} more`);
  const none = !day.booked ? 'no scheduled payments' : mode === 'all' ? 'no entries' : 'no recurring entries';
  const cash = day.cashMinor === null ? 'No balance for this day' : `${day.booked ? 'Balance' : 'Projected cash'} ${euros(day.cashMinor)}`;
  return `${dayMonth(day.day)}: ${parts.join(', ') || none}. ${cash}.${lowest ? ' Lowest cash balance of the month.' : ''}`;
}

const monthGrid = (page: Page) => main(page).getByRole('region', { name: 'Month by month' });
const tiles = (page: Page) => monthGrid(page).getByRole('button');
/** The calendar card: the region with the month pager. */
const calendar = (page: Page) =>
  main(page)
    .getByRole('region')
    .filter({ has: page.getByRole('button', { name: 'Previous month' }) });
const calendarTitle = (page: Page, month: string) => calendar(page).getByRole('heading', { name: monthYear(month, 'long'), level: 2 });
const dayGrid = (page: Page) => calendar(page).getByRole('list', { name: /\d{4}$/ });
/** The button of the day whose sentence is `name`. */
const dayButton = (page: Page, name: string) => dayGrid(page).getByRole('button', { name, exact: true });
const entriesSwitch = (page: Page) => calendar(page).getByRole('radiogroup', { name: 'Calendar entries' });
const agendaOf = (page: Page, month: string) => calendar(page).getByRole('list', { name: `Entries in ${monthName(month)}` });
/** The legend: the calendar's list that explains the marks. */
const legend = (page: Page) => calendar(page).getByRole('list').filter({ hasText: 'Lowest cash of the month' });
/** The chips and the dots of a day. */
const chips = (day: Locator) => day.locator('[data-slot="day-chip"]');
const dots = (day: Locator) => day.locator('[data-slot="day-dot"]');
const warningIcon = (scope: Locator) => scope.locator('svg.lucide-triangle-alert');

test.describe('month grid and calendar', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test('one tile per listed month, the current one pressed, with its figures, its low and its planned events', async ({ page }) => {
    const forecast = fixtureForecast(12, today);
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers });
    await page.goto('/forecast');

    const grid = monthGrid(page);
    await expect(grid.getByRole('heading', { name: 'Month by month', level: 2 })).toBeVisible();
    await expect(
      grid.getByText('Net worth at each month end, the change in that month and the lowest cash balance. Pick a month to see its days.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(tiles(page)).toHaveCount(13);
    await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'true');
    await expect(grid.getByRole('button', { pressed: true })).toHaveCount(1);
    for (const [index, month] of forecast.months.entries()) {
      const tile = tiles(page).nth(index);
      await expect(tile).toContainText(intlDay(`${month.month}-01`, { month: 'short' }));
      await expect(tile).toContainText(month.month.slice(0, 4));
      await expect(tile).toContainText(euros(month.netWorthMinor));
      await expect(tile).toContainText(signedEuros(month.changeMinor));
      await expect(tile).toContainText(`Low ${euros(month.cashLow.amountMinor)}`);
    }

    // The month whose low falls below the warning carries the warning icon; the others do not.
    const warned = forecast.months.findIndex(({ belowWarning }) => belowWarning);
    const calm = forecast.months.findIndex(({ belowWarning }) => !belowWarning);
    expect(warned).toBeGreaterThanOrEqual(0);
    await expect(warningIcon(tiles(page).nth(warned))).toBeVisible();
    await expect(tiles(page).nth(warned)).toHaveAccessibleName(
      new RegExp(`Low ${escaped(euros(forecast.months[warned]?.cashLow.amountMinor ?? '0'))}, below your warning`),
    );
    await expect(tiles(page).nth(calm)).toContainText('Low ');
    await expect(tiles(page).nth(calm)).toHaveAccessibleName(/Low /);
    await expect(tiles(page).nth(calm)).not.toHaveAccessibleName(/below your warning/);
    await expect(warningIcon(tiles(page).nth(calm))).toHaveCount(0);

    // A month with a planned event says so to screen readers; one without says nothing.
    const planned = forecast.months.findIndex(({ plannedEvents }) => plannedEvents > 0);
    const plain = forecast.months.findIndex(({ plannedEvents }) => plannedEvents === 0);
    const count = forecast.months[planned]?.plannedEvents ?? 0;
    await expect(tiles(page).nth(planned)).toHaveAccessibleName(new RegExp(count === 1 ? '1 planned event' : `${count} planned events`));
    await expect(tiles(page).nth(plain)).toHaveAccessibleName(/Low /);
    await expect(tiles(page).nth(plain)).not.toHaveAccessibleName(/planned event/);
  });

  test('a tile picks the calendar month and reads its days; next stops at the last listed month', async ({ page }) => {
    const months = fixtureForecast(12, today).months.map(({ month }) => month);
    const [current = '', second = '', third = ''] = months;
    const last = months.at(-1) ?? '';
    const days = daysApi();
    await mockApi(page, { ...forecastApi({ today }).handlers, ...days.handlers });
    await page.goto('/forecast');

    const previous = calendar(page).getByRole('button', { name: 'Previous month', exact: true });
    const next = calendar(page).getByRole('button', { name: 'Next month', exact: true });
    await expect(calendarTitle(page, current)).toBeVisible();
    await expect(next).not.toHaveAttribute('aria-disabled');

    await tiles(page).nth(2).click();
    await expect(calendarTitle(page, third)).toBeVisible();
    await expect(tiles(page).nth(2)).toHaveAttribute('aria-pressed', 'true');
    await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => days.months).toContain(third);

    await previous.click();
    await expect(calendarTitle(page, second)).toBeVisible();
    await expect(tiles(page).nth(1)).toHaveAttribute('aria-pressed', 'true');

    await tiles(page).last().click();
    await expect(calendarTitle(page, last)).toBeVisible();
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await expect(previous).not.toHaveAttribute('aria-disabled');
    // An inactive button stays focusable and clickable, and does nothing.
    await next.click({ force: true });
    await expect(calendarTitle(page, last)).toBeVisible();
    expect(days.months.filter((month) => month > last)).toEqual([]);
  });

  test('previous leads through the past months to the first covered one, each with its balances, and next leads back', async ({ page }) => {
    const { firstMonth, months } = fixtureForecast(12, today);
    const current = months[0]?.month ?? '';
    const days = daysApi();
    await mockApi(page, { ...forecastApi({ today }).handlers, ...days.handlers });
    await page.goto('/forecast');

    const previous = calendar(page).getByRole('button', { name: 'Previous month', exact: true });
    const next = calendar(page).getByRole('button', { name: 'Next month', exact: true });
    await expect(calendarTitle(page, current)).toBeVisible();
    const past = ['2026-11', '2026-10', '2026-09'];
    expect(past.at(-1)).toBe(firstMonth);
    for (const month of past) {
      await expect(previous).not.toHaveAttribute('aria-disabled');
      await previous.click();
      await expect(calendarTitle(page, month)).toBeVisible();
      const answer = readyDays(month);
      const { lowest, startMinor } = answer;
      const end = answer.days.at(-1)?.cashMinor ?? '';
      await expect(
        calendar(page).getByText(
          `Started at ${euros(startMinor ?? '')}, lowest ${euros(lowest?.amountMinor ?? '')} on ${dayMonth(lowest?.day ?? '')}, ended at ${euros(end)}`,
          { exact: true },
        ),
      ).toBeVisible();
      for (const day of answer.days) await expect(dayButton(page, daySentence(day, day.day === lowest?.day))).toHaveCount(1);
      await expect(monthGrid(page).getByRole('button', { pressed: true })).toHaveCount(0);
    }
    await expect(previous).toHaveAttribute('aria-disabled', 'true');
    await previous.click({ force: true });
    await expect(calendarTitle(page, firstMonth)).toBeVisible();

    for (const month of ['2026-10', '2026-11', current]) {
      await next.click();
      await expect(calendarTitle(page, month)).toBeVisible();
    }
    await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'true');
    expect(days.months.filter((month) => month < firstMonth)).toEqual([]);
  });

  test('days without a balance say so, and the header leaves out what is unknown', async ({ page }) => {
    const from =
      (firstKnown: string) =>
      (answer: ReadyDays): ReadyDays => {
        const days = answer.days.map((day) => (day.day < firstKnown ? { ...day, cashMinor: null } : day));
        return { ...answer, startMinor: null, days, lowest: days.at(-1)?.cashMinor === null ? null : answer.lowest };
      };
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      'GET /api/forecast/days': ({ query }: MockRequest) => ok(from('2026-10-16')(readyDays(query.month ?? ''))),
    });
    await page.goto('/forecast');
    const previous = calendar(page).getByRole('button', { name: 'Previous month', exact: true });
    await previous.click();
    await previous.click();
    await expect(calendarTitle(page, '2026-10')).toBeVisible();
    const october = readyDays('2026-10');
    await expect(
      calendar(page).getByText(
        `Lowest ${euros(october.lowest?.amountMinor ?? '')} on ${dayMonth(october.lowest?.day ?? '')}, ended at ${euros(october.days.at(-1)?.cashMinor ?? '')}`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(dayButton(page, '14 October: no recurring entries. No balance for this day.')).toHaveCount(1);
    const rent = agendaOf(page, '2026-10').getByRole('listitem').filter({ hasText: 'Rent October' });
    await expect(rent).toBeVisible();
    await expect(rent).not.toContainText('Balance');

    await previous.click();
    await expect(dayButton(page, '14 September: no recurring entries. No balance for this day.')).toBeEnabled();
    await expect(calendar(page).getByText(/Started at|owest €|nded at/)).toHaveCount(0);
  });

  test('the switch adds the other bookings to the days, the legend and the list, and a reload keeps it', async ({ page }) => {
    const stored = storedForecastOptions({ panelOpen: true, horizon: 12, calendarEntries: 'recurring', layout: null });
    const api = await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...stored.handlers });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/forecast');

    // 2 December: a monthly pass (recurring) and groceries (other).
    const second = readyDays('2026-12').days[1];
    if (second === undefined) throw new Error('The fixture month has a second day.');
    const pick = (name: string) => entriesSwitch(page).getByRole('radio', { name, exact: true });
    await expect(pick('Recurring')).toHaveAttribute('aria-checked', 'true');
    const recurring = dayButton(page, daySentence(second, false));
    await expect(chips(recurring)).toHaveText([/Testbahn Monthly Pass/]);
    await expect(legend(page)).toContainText('Booked');
    await expect(legend(page)).toContainText('Expected');
    await expect(legend(page)).not.toContainText('Other booking');

    await pick('All').click();
    const all = dayButton(page, daySentence(second, false, 'all'));
    await expect(chips(all)).toHaveText([/Testbahn Monthly Pass/, /Testmarkt Filiale 3/]);
    await expect(chips(all).nth(1).getByRole('img', { name: 'Other booking', includeHidden: true })).toBeVisible();
    await expect(legend(page)).toContainText('Other booking');
    // Pressing the pressed item keeps it and saves nothing.
    await pick('All').click();
    await expect(pick('All')).toHaveAttribute('aria-checked', 'true');
    expect(api.writes.map(({ body }) => body)).toEqual([{ panelOpen: true, horizon: 12, calendarEntries: 'all', layout: null }]);

    await page.reload();
    await expect(pick('All')).toHaveAttribute('aria-checked', 'true');
    await expect(chips(all)).toHaveCount(2);
  });

  test('a crowded day shows two chips or three dots and how many entries it leaves out', async ({ page }) => {
    const payment = (index: number) => ({
      day: '2026-12-14',
      kind: 'payment' as const,
      name: `Testbill ${index}`,
      amountMinor: '-1000',
      accountId: null,
      sourceId: `bill-${index}`,
    });
    let count = 3;
    const crowd = (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((day) =>
        day.day === '2026-12-14' ? { ...day, entries: Array.from({ length: count }, (_, index) => payment(index)) } : day,
      ),
    });
    const stored = storedForecastOptions({ panelOpen: false, horizon: 12, calendarEntries: 'all', layout: null });
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi(crowd).handlers, ...stored.handlers });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/forecast');

    // Today holds thirteen entries; the day before it three, which just fit.
    const todayCell = dayGrid(page).getByRole('button', { name: /^15 December: / });
    const dayBefore = dayGrid(page).getByRole('button', { name: /^14 December: / });
    await expect(chips(todayCell).locator('visible=true')).toHaveCount(2);
    await expect(todayCell.getByText('+11 more', { exact: true })).toBeVisible();
    await expect(todayCell).toHaveAttribute('aria-current', 'date');
    await expect(chips(dayBefore).locator('visible=true')).toHaveCount(3);
    await expect(dayBefore.getByText(/^\+/)).toHaveCount(0);

    count = 6;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(dots(todayCell).locator('visible=true')).toHaveCount(3);
    await expect(todayCell.getByText('+10', { exact: true })).toBeVisible();
    await expect(dots(dayBefore).locator('visible=true')).toHaveCount(6);
    await expect(dayBefore.getByText('+3', { exact: true })).toHaveCount(0);
  });

  test('the legend explains booked and expected with the marks the days use at each width', async ({ page }) => {
    const bills = ['2026-12-14', '2026-12-18'].map((day) => ({
      day,
      kind: 'payment' as const,
      name: 'Testbill',
      amountMinor: '-1000',
      accountId: null,
      sourceId: day,
    }));
    const withBills = (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((day) => ({ ...day, entries: [...day.entries, ...bills.filter((bill) => bill.day === day.day)] })),
    });
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi(withBills).handlers });
    await page.goto('/forecast');
    const look = (mark: Locator) =>
      mark.evaluate((element) => {
        const { backgroundColor, borderTopStyle, borderTopColor, borderTopWidth, borderTopLeftRadius } = getComputedStyle(element);
        return { backgroundColor, borderTopStyle, borderTopColor, borderTopWidth, borderTopLeftRadius };
      });
    const key = (label: string) =>
      legend(page).getByRole('listitem').filter({ hasText: label }).locator('span').locator('visible=true').first();
    const booked = dayGrid(page).getByRole('button', { name: /^14 December: Testbill/ });
    const expected = dayGrid(page).getByRole('button', { name: /^18 December: Testbill/ });

    for (const { width, marks, outline } of [
      { width: 1440, marks: chips, outline: 'dashed' },
      { width: 390, marks: dots, outline: 'solid' },
    ]) {
      await page.setViewportSize({ width, height: 900 });
      const [filled, hollow] = [marks(booked).locator('visible=true'), marks(expected).locator('visible=true')];
      await expect(filled).toHaveCount(1);
      await expect(hollow).toHaveCount(1);
      expect(await look(key('Booked'))).toEqual(await look(filled));
      expect(await look(key('Expected'))).toEqual(await look(hollow));
      expect((await look(hollow)).borderTopStyle).toBe(outline);
      expect((await look(filled)).backgroundColor).not.toBe((await look(hollow)).backgroundColor);
    }
  });

  test('the list of entries stops at twenty until the user asks for all, and empties with a quiet month', async ({ page }) => {
    const month = today.slice(0, 7);
    const answer = readyDays(month);
    const quiet = (days: ReadyDays): ReadyDays =>
      days.month === '2027-01' ? { ...days, days: days.days.map((day) => ({ ...day, entries: [] })) } : days;
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi(quiet).handlers });
    await page.goto('/forecast');

    const rows = agendaOf(page, month).getByRole('listitem');
    const showAll = calendar(page).getByRole('button', { name: /^Show all/ });
    await expect(calendar(page).getByRole('heading', { name: 'Entries in December', level: 3 })).toBeVisible();
    await expect(rows).toHaveCount(answer.days.flatMap((day) => entriesIn(day, 'recurring')).length);
    await expect(showAll).toHaveCount(0);

    await entriesSwitch(page).getByRole('radio', { name: 'All', exact: true }).click();
    const total = answer.days.flatMap((day) => day.entries).length;
    expect(total).toBeGreaterThan(20);
    await expect(rows).toHaveCount(20);
    await expect(showAll).toHaveText(`Show all ${total} entries`);
    await showAll.focus();
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(total);
    await expect(showAll).toHaveCount(0);
    await expect(rows.nth(20)).toBeFocused();

    await calendar(page).getByRole('button', { name: 'Next month', exact: true }).click();
    await expect(calendar(page).getByText('No entries in January', { exact: true })).toBeVisible();
  });

  test('the lowest day carries the warning icon and its sentence, and days through today show their balance', async ({ page }) => {
    const month = today.slice(0, 7);
    const answer = readyDays(month);
    const figures = fixtureForecast(12, today).months[0];
    const { lowest } = answer;
    if (lowest === null || figures === undefined) throw new Error('The fixture month has a lowest day.');
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers });
    await page.goto('/forecast');

    await expect(calendarTitle(page, month)).toBeVisible();
    await expect(
      calendar(page).getByText(
        `Today ${euros(figures.cashStartMinor)}, lowest ${euros(lowest.amountMinor)} on ${dayMonth(lowest.day)}, ends at ${euros(figures.cashEndMinor)}`,
        { exact: true },
      ),
    ).toBeVisible();

    const lowestDay = answer.days.find(({ day }) => day === lowest.day);
    const otherDay = answer.days.find(({ day, booked }) => !booked && day !== lowest.day);
    if (lowestDay === undefined || otherDay === undefined) throw new Error('The fixture month has projected days.');
    const lowCell = dayButton(page, daySentence(lowestDay, true));
    await expect(lowCell).toHaveCount(1);
    await expect(warningIcon(lowCell)).toBeVisible();
    const otherCell = dayButton(page, daySentence(otherDay, false));
    await expect(otherCell).toHaveCount(1);
    await expect(warningIcon(otherCell)).toHaveCount(0);
    // A day of a neighbour month is no button.
    await expect(dayGrid(page).getByText('30 November, outside this month', { exact: true })).toHaveCount(1);
    await expect(dayGrid(page).getByRole('button')).toHaveCount(31);

    for (const day of answer.days.filter(({ booked }) => booked)) {
      await expect(dayButton(page, daySentence(day, false))).toContainText(euros(day.cashMinor ?? ''));
    }
    await expect(dayGrid(page).locator('[aria-current="date"]')).toHaveCount(1);
  });

  test('each chip and agenda row carries its kind icon with an accessible label', async ({ page }) => {
    const added: ForecastEntry[] = [
      { day: '2026-12-18', kind: 'payment', name: 'Testflat Rent', amountMinor: '-115000', accountId: null, sourceId: 'rent' },
      { day: '2026-12-21', kind: 'transfer', name: 'Depot Savings Plan', amountMinor: '-40000', accountId: null, sourceId: 'plan' },
      { day: '2026-12-23', kind: 'planned', name: 'Testgarage Car Service', amountMinor: '-65000', accountId: null, sourceId: 'car' },
    ];
    const withKinds = (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((day) => ({ ...day, entries: [...added.filter((entry) => entry.day === day.day), ...day.entries] })),
    });
    const month = today.slice(0, 7);
    const answer = withKinds(readyDays(month));
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi(withKinds).handlers });
    await page.goto('/forecast');

    const kinds = kindLabels;
    const listed = answer.days.flatMap((day) =>
      entriesIn(day, 'recurring').map((entry) => ({
        entry,
        cash: `${day.booked ? 'Balance' : 'Cash after'}: ${euros(day.cashMinor ?? '')}`,
        day,
      })),
    );
    expect(listed.filter(({ day }) => !day.booked).map(({ entry }) => entry.kind)).toEqual(['payment', 'transfer', 'planned', 'income']);

    // Narrower than @5xl: the agenda repeats every entry.
    const agendaHeading = calendar(page).getByRole('heading', { name: `Entries in ${monthName(month)}`, level: 3 });
    await expect(agendaHeading).toBeVisible();
    const agenda = agendaOf(page, month);
    await expect(agenda.getByRole('listitem')).toHaveCount(listed.length);
    for (const [index, { entry, cash, day }] of listed.entries()) {
      const row = agenda.getByRole('listitem').nth(index);
      await expect(row.getByRole('img', { name: kinds[entry.kind], exact: true })).toBeVisible();
      await expect(row).toContainText(intlDay(day.day, { weekday: 'short' }));
      await expect(row).toContainText(entry.name);
      await expect(row).toContainText(cash);
      await expect(row).toContainText(signedEuros(entry.amountMinor));
    }

    // From @5xl: chips with the name, the amount and the kind icon, and no agenda.
    await page.setViewportSize({ width: 1920, height: 1080 });
    const grid = calendar(page).getByRole('list', { name: monthYear(month, 'long') });
    await expect(agendaHeading).toBeHidden();
    // The chips are hidden from screen readers, so each day's sentence names every entry's kind.
    for (const { entry, day } of listed) {
      const chip = chips(dayButton(page, daySentence(day, day.day === answer.lowest?.day))).filter({ hasText: entry.name });
      await expect(chip.getByRole('img', { name: kinds[entry.kind], exact: true, includeHidden: true })).toBeVisible();
      await expect(chip.getByText(signedEuros(entry.amountMinor), { exact: true })).toBeVisible();
      // Expected entries stand apart from booked ones without colour.
      await expect(chip).toHaveCSS('border-top-style', day.booked ? 'solid' : 'dashed');
    }
    await expect(grid.getByText(/: Salary, Income \+/)).toHaveCount(1);
  });

  test('a smaller horizon that drops the chosen month returns the calendar to the current month', async ({ page }) => {
    const stored = storedForecastOptions({ panelOpen: true, horizon: 24, calendarEntries: 'recurring', layout: null });
    const days = daysApi();
    await mockApi(page, { ...forecastApi({ today }).handlers, ...days.handlers, ...stored.handlers });
    await page.goto('/forecast');

    const months = fixtureForecast(24, today).months.map(({ month }) => month);
    const current = months[0] ?? '';
    const chosen = months[10] ?? '';
    await expect(tiles(page)).toHaveCount(25);
    await tiles(page).nth(10).click();
    await expect(calendarTitle(page, chosen)).toBeVisible();
    await expect.poll(() => days.months.at(-1)).toBe(chosen);
    const currentReads = days.months.filter((month) => month === current).length;

    await horizon(page).getByRole('radio', { name: '3 months' }).click();
    await expect(tiles(page)).toHaveCount(4);
    await expect(calendarTitle(page, current)).toBeVisible();
    await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => days.months.filter((month) => month === current).length).toBeGreaterThan(currentReads);

    // The choice was reset, not only hidden: a longer horizon keeps the current month.
    await horizon(page).getByRole('radio', { name: '24 months' }).click();
    await expect(tiles(page)).toHaveCount(25);
    await expect(calendarTitle(page, current)).toBeVisible();
    await expect(tiles(page).nth(10)).toHaveAttribute('aria-pressed', 'false');
  });

  test('hidden amounts mask the tiles, the calendar and the agenda while their headings show', async ({ page }) => {
    const month = today.slice(0, 7);
    const answer = readyDays(month);
    const { lowest } = answer;
    const projected = answer.days.find(
      ({ booked, cashMinor, entries }) => !booked && entries.length === 0 && cashMinor !== lowest?.amountMinor,
    );
    if (lowest === null || projected === undefined) throw new Error('The fixture month has projected days.');
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      ...daysApi().handlers,
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
    });
    await page.goto('/forecast');

    const grid = monthGrid(page);
    await expect(grid.getByRole('heading', { name: 'Month by month', level: 2 })).toBeVisible();
    await expect(tiles(page)).toHaveCount(13);
    await expect(tiles(page).first()).toContainText('Low ••••');
    await expect(grid).not.toContainText('€');

    await expect(calendarTitle(page, month)).toBeVisible();
    await expect(
      calendar(page).getByText(`Today ••••, lowest •••• on ${dayMonth(lowest.day)}, ends at ••••`, { exact: true }),
    ).toBeVisible();
    await expect(dayButton(page, `${dayMonth(projected.day)}: no scheduled payments. Projected cash ••••.`)).toHaveCount(1);
    await expect(dayButton(page, `${dayMonth('2026-12-14')}: no recurring entries. Balance ••••.`)).toHaveCount(1);
    const agenda = agendaOf(page, month);
    await expect(agenda.getByRole('listitem').first()).toContainText('Alpha Employer Salary');
    await expect(agenda.getByRole('listitem').first()).toContainText('Balance: ••••');
    await expect(agenda.getByRole('listitem').last()).toContainText('Cash after: ••••');
    await expect(calendar(page)).not.toContainText('€');

    await calendar(page).getByRole('button', { name: 'Previous month', exact: true }).click();
    const lowestBefore = readyDays('2026-11').lowest?.day ?? '';
    await expect(
      calendar(page).getByText(`Started at ••••, lowest •••• on ${dayMonth(lowestBefore)}, ended at ••••`, { exact: true }),
    ).toBeVisible();
    await expect(agendaOf(page, '2026-11').getByRole('listitem').first()).toBeVisible();
    await expect(calendar(page)).not.toContainText('€');

    await dayGrid(page)
      .getByRole('button', { name: /^2 November: / })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Monday, 2 November' });
    await expect(dialog.getByText('Balance at the end of the day ••••', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('listitem').filter({ hasText: 'Testbahn Monthly Pass' })).toContainText('••••');
    await expect(dialog).not.toContainText('€');
  });
});

test.describe('day dialog', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  const dayOf = (day: string): ReadyDay => {
    const found = readyDays(day.slice(0, 7)).days.find((candidate) => candidate.day === day);
    if (found === undefined) throw new Error(`The fixture has no ${day}.`);
    return found;
  };
  const balance = (day: string) => euros(dayOf(day).cashMinor ?? '');
  const concert = { kind: 'planned' as const, name: 'Concert', amountMinor: '-8000', accountId: null, sourceId: 'concert' };
  /** A concert planned on `day`. */
  const withConcert =
    (day: string) =>
    (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((item) => (item.day === day ? { ...item, entries: [...item.entries, { ...concert, day }] } : item)),
    });
  /** The transactions and categories routes on the pinned day, recording what is asked of the first. */
  function transactionsApi(answer?: (request: MockRequest) => MockReply | Promise<MockReply>) {
    const queries: MockRequest['query'][] = [];
    const { handlers } = categoryApi({ today });
    const read = handlers['GET /api/transactions'];
    if (read === undefined) throw new Error('The mock answers the transactions.');
    return {
      queries,
      read,
      handlers: {
        ...handlers,
        'GET /api/transactions': (request: MockRequest) => {
          if (request.query.from !== undefined) queries.push(request.query);
          return (answer ?? read)(request);
        },
      },
    };
  }
  /** The page with the calendar's switch on All. */
  const showingAll = () => storedForecastOptions({ panelOpen: false, horizon: 12, calendarEntries: 'all', layout: null }).handlers;
  const openDay = (page: Page, name: RegExp) => dayGrid(page).getByRole('button', { name }).click();
  const emptyAnswer = { transactions: [], uncategorized: 0, counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 } };

  test('a past day lists its monthly bookings and planned events under Recurring, and every transaction under All', async ({ page }) => {
    const transactions = transactionsApi();
    let forecastAccounts = '';
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      ...transactions.handlers,
      'GET /api/forecast/days': ({ query }: MockRequest) => {
        forecastAccounts = query.accounts ?? '';
        return ok(withConcert('2026-12-02')(readyDays(query.month ?? '')));
      },
    });
    await page.goto('/forecast');
    const cell = dayGrid(page).getByRole('button', { name: /^2 December: / });
    await expect(cell).toBeVisible();
    expect(transactions.queries).toEqual([]);
    await cell.click();

    const dialog = page.getByRole('dialog', { name: 'Wednesday, 2 December' });
    // The balance is that of the whole day in both modes.
    const wholeBalance = dialog.getByText(`Balance at the end of the day ${balance('2026-12-02')}`, { exact: true });
    await expect(wholeBalance).toBeVisible();
    const rows = dialog.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    const pass = rows.filter({ hasText: 'Testbahn Monthly Pass' });
    await expect(pass).toContainText('−€58.00');
    // Every row is of this day, so none names it.
    await expect(pass).not.toContainText('2 Dec');
    await expect(rows.last()).toContainText('Concert');
    await expect(rows.last()).toContainText('−€80.00');
    await expect(rows.last().locator('svg.lucide-flag')).toBeVisible();
    expect(forecastAccounts).not.toBe('');
    expect(transactions.queries).toHaveLength(1);
    expect(transactions.queries[0]).toMatchObject({ from: '2026-12-02', to: '2026-12-02', accounts: forecastAccounts });
    await page.keyboard.press('Escape');
    await expect(cell).toBeFocused();

    await calendar(page).getByRole('radio', { name: 'All', exact: true }).click();
    await cell.click();
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: 'Testmarkt Filiale 3' })).toHaveCount(1);
    await expect(rows.last()).toContainText('Concert');
    await expect(wholeBalance).toBeVisible();
  });

  test('today under Recurring lists neither pending entries nor one-off bookings', async ({ page }) => {
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...transactionsApi().handlers });
    await page.goto('/forecast');
    await openDay(page, /^15 December: /);
    const dialog = page.getByRole('dialog', { name: 'Tuesday, 15 December' });
    await expect(dialog.getByRole('listitem')).toHaveCount(2);
    await expect(dialog.getByRole('listitem', { name: 'Testversicherung Home', exact: true })).toBeVisible();
    await expect(dialog.getByRole('listitem', { name: 'Testwasser Utility', exact: true })).toBeVisible();
    await expect(dialog.getByText('Pending', { exact: true })).toHaveCount(0);
  });

  test('a day with one-off bookings only says under Recurring that none is recurring, and still lists its planned event', async ({
    page,
  }) => {
    const quietToday = (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((day) => (day.day === today ? { ...day, entries: day.entries.filter(({ kind }) => kind === 'other') } : day)),
    });
    const days = daysApi((answer) => quietToday(withConcert('2026-12-04')(answer)));
    await mockApi(page, { ...forecastApi({ today }).handlers, ...days.handlers, ...transactionsApi().handlers });
    await page.goto('/forecast');
    await openDay(page, /^4 December: /);
    const past = page.getByRole('dialog', { name: 'Friday, 4 December' });
    await expect(past.getByText('No recurring transactions on this day.', { exact: true })).toBeVisible();
    await expect(past.getByRole('listitem')).toHaveCount(1);
    await expect(past.getByRole('listitem')).toContainText('Concert');
    await page.keyboard.press('Escape');
    await expect(past).toHaveCount(0);

    await openDay(page, /^15 December: /);
    const current = page.getByRole('dialog', { name: 'Tuesday, 15 December' });
    await expect(current.getByText('No recurring transactions for today yet.', { exact: true })).toBeVisible();
    await expect(current.getByRole('listitem')).toHaveCount(0);
  });

  test('today opens from its count of further entries and lists the pending entries with their badge', async ({ page }) => {
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...transactionsApi().handlers, ...showingAll() });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/forecast');
    await dayGrid(page).getByText('+11 more', { exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Tuesday, 15 December' });
    await expect(dialog.getByText(`Balance today ${balance(today)}`, { exact: true })).toBeVisible();
    const pending = dialog.getByRole('listitem').filter({ has: page.getByText('Pending', { exact: true }) });
    await expect(pending).toHaveCount(2);
    await expect(pending.first()).toContainText('Testshop Online');
    await expect(dialog.getByRole('listitem')).toHaveCount(dayOf(today).entries.length + 2);
  });

  for (const hideAmounts of [false, true]) {
    test(`a booking has the calendar's name and its own description below, amounts ${hideAmounts ? 'hidden' : 'shown'}`, async ({
      page,
    }) => {
      const booking = dayOf(today).entries.find(({ name }) => name === 'Testwasser Utility');
      if (booking === undefined) throw new Error('The fixture books the water bill today.');
      const description = `Invoice 4711 ${'REF0123456789'.repeat(5)}`;
      const named = (answer: ReadyDays): ReadyDays => ({
        ...answer,
        days: answer.days.map((day) => ({
          ...day,
          entries: day.entries.map((entry) => (entry.sourceId === booking.sourceId ? { ...entry, name: 'Testwasser GmbH' } : entry)),
        })),
      });
      const listed = categoryApi({ today }).entries({ from: today, to: today });
      const reserved = `Reserved ${'REF0123456789'.repeat(5)}`;
      const described = listed.map((entry) => {
        if (entry.kind === 'pending') return entry.description === null ? { ...entry, description: reserved } : entry;
        return entry.id === booking.sourceId ? { ...entry, description } : entry;
      });
      const transactions = transactionsApi(() =>
        ok({ transactions: described, uncategorized: 0, counts: { all: described.length, uncategorized: 0, automatic: 0, pending: 2 } }),
      );
      await mockApi(page, {
        ...forecastApi({ today }).handlers,
        ...daysApi(named).handlers,
        ...transactions.handlers,
        ...showingAll(),
        'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts } }),
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/forecast');
      await openDay(page, /^15 December: .*Testwasser GmbH/);

      const dialog = page.getByRole('dialog', { name: 'Tuesday, 15 December' });
      const row = dialog.getByRole('listitem', { name: 'Testwasser GmbH', exact: true });
      await expect(row.locator('[data-slot="item-description"]')).toHaveText(new RegExp(`Housing\\s· ${description}$`));
      await expect(row).toContainText(hideAmounts ? '••••' : signedEuros(booking.amountMinor));
      // A name that is the description stands once, and a pending entry keeps its description.
      const insurance = dialog.getByRole('listitem', { name: 'Testversicherung Home', exact: true });
      await expect(insurance.getByText('Testversicherung Home')).toHaveCount(1);
      await expect(dialog.getByRole('listitem', { name: 'Testshop Online', exact: true })).toContainText('Pending');
      // Long bank text is whole, below the title and as the title.
      const hidden = (text: Locator) => text.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
      expect(await hidden(row.locator('[data-slot="item-description"]'))).toEqual([0, 0]);
      const pending = dialog.getByRole('listitem', { name: reserved, exact: true });
      await expect(pending).toContainText('Pending');
      expect(await hidden(pending.locator('[data-slot="item-title"]'))).toEqual([0, 0]);
      expect(await dialog.getByRole('region', { name: 'Entries' }).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    });
  }

  test('a day after today shows the projected balance and what is scheduled, and reads no transactions', async ({ page }) => {
    const transactions = transactionsApi();
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...transactions.handlers });
    await page.goto('/forecast');

    await openDay(page, /^27 December: /);
    const payday = page.getByRole('dialog', { name: 'Sunday, 27 December' });
    await expect(payday.getByText(`Projected balance ${balance('2026-12-27')}`, { exact: true })).toBeVisible();
    await expect(payday.getByRole('listitem')).toHaveCount(1);
    await expect(payday.getByRole('listitem')).toContainText('Salary');
    await expect(payday.getByRole('listitem')).toContainText('Income');
    await page.keyboard.press('Escape');
    await expect(payday).toHaveCount(0);

    await openDay(page, /^28 December: /);
    const quiet = page.getByRole('dialog', { name: 'Monday, 28 December' });
    await expect(quiet.getByText('Nothing scheduled', { exact: true })).toBeVisible();
    await quiet.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(quiet).toHaveCount(0);

    // A day of another year names it.
    await calendar(page).getByRole('button', { name: 'Next month', exact: true }).click();
    await openDay(page, /^4 January: /);
    await expect(page.getByRole('dialog', { name: 'Monday, 4 January 2027' })).toBeVisible();
    expect(transactions.queries).toEqual([]);
  });

  test('an empty day and a day without a balance each say so, and the second still lists its transactions', async ({ page }) => {
    const unknown = (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((day) => (day.day < '2026-12-10' ? { ...day, cashMinor: null } : day)),
    });
    await mockApi(page, {
      ...forecastApi({ today }).handlers,
      ...daysApi(unknown).handlers,
      ...transactionsApi().handlers,
      ...showingAll(),
    });
    await page.goto('/forecast');

    await openDay(page, /^13 December: /);
    const empty = page.getByRole('dialog', { name: 'Sunday, 13 December' });
    await expect(empty.getByText('No transactions on this day.', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(empty).toHaveCount(0);

    await openDay(page, /^2 December: /);
    const uncovered = page.getByRole('dialog', { name: 'Wednesday, 2 December' });
    await expect(uncovered.getByText('No balance for this day.', { exact: true })).toBeVisible();
    await expect(uncovered.getByRole('listitem')).toHaveCount(2);
    await expect(uncovered).not.toContainText('Balance at the end of the day');
  });

  test('a day without a balance, and today, do not claim that nothing happened when they have no transactions', async ({ page }) => {
    const unknown = (answer: ReadyDays): ReadyDays => ({
      ...answer,
      days: answer.days.map((day) => (day.day === today ? day : { ...day, cashMinor: null })),
    });
    const transactions = transactionsApi(() => ok(emptyAnswer));
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi(unknown).handlers, ...transactions.handlers, ...showingAll() });
    await page.goto('/forecast');
    await openDay(page, /^13 December: /);
    const dialog = page.getByRole('dialog', { name: 'Sunday, 13 December' });
    await expect(dialog.getByText('No balance for this day.', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveCount(0);
    expect(transactions.queries).toHaveLength(1);
    await expect(dialog.getByText('No transactions on this day.')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // Today always has the current balance, whether or not the bank was read today.
    await openDay(page, /^15 December: /);
    const current = page.getByRole('dialog', { name: 'Tuesday, 15 December' });
    await expect(current.getByText(`Balance today ${balance(today)}`, { exact: true })).toBeVisible();
    await expect(current.getByText('No transactions for today yet.', { exact: true })).toBeVisible();
    await expect(current.getByText('No transactions on this day.')).toHaveCount(0);
  });

  test('the dialog shows that it loads, and a failed read offers Try again', async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let refuse = true;
    const transactions = transactionsApi(async (request) => {
      if (request.query.from === undefined) return transactions.read(request);
      await held;
      return refuse ? { status: 400, json: { error: 'invalidRequest' } } : transactions.read(request);
    });
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...transactions.handlers, ...showingAll() });
    await page.goto('/forecast');
    await openDay(page, /^2 December: /);

    const dialog = page.getByRole('dialog', { name: 'Wednesday, 2 December' });
    await expect(dialog.getByRole('status', { name: 'Transactions, loading' })).toBeVisible();
    // The balance is known from the calendar and does not wait.
    await expect(dialog.getByText(`Balance at the end of the day ${balance('2026-12-02')}`, { exact: true })).toBeVisible();
    release();
    await expect(dialog.getByRole('alert')).toContainText('Transactions could not be loaded');
    refuse = false;
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('listitem')).toHaveCount(2);
  });

  test('sixty transactions are all listed and scroll by keyboard, while the title, the balance and Close stay on a phone screen', async ({
    page,
  }) => {
    const [account] = fixtureBookingAccounts;
    const sixty = Array.from({ length: 60 }, (_, index) => ({
      kind: 'booked' as const,
      account,
      id: `sixty-${index}`,
      bookingDate: '2026-12-02',
      valueDate: '2026-12-02',
      amountMinor: '-100',
      currency: 'EUR',
      description: `Testkiosk ${index + 1}`,
      counterparty: null,
      bankReference: null,
      categoryId: null,
      categorySource: null,
      suggestedCategoryId: null,
    }));
    const transactions = transactionsApi(({ query }) => {
      const [size, number] = [Number(query.limit), Number(query.page)];
      return ok({
        transactions: sixty.slice((number - 1) * size, number * size),
        uncategorized: 60,
        counts: { all: 60, uncategorized: 60, automatic: 0, pending: 0 },
      });
    });
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...transactions.handlers, ...showingAll() });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/forecast');
    await openDay(page, /^2 December: /);

    const dialog = page.getByRole('dialog', { name: 'Wednesday, 2 December' });
    await expect(dialog.getByRole('listitem')).toHaveCount(60);
    expect(transactions.queries.map(({ page: number, limit }) => [number, limit])).toEqual([
      ['1', '50'],
      ['2', '50'],
    ]);
    await dialog.getByRole('region', { name: 'Entries' }).focus();
    await page.keyboard.press('End');
    await expect(dialog.getByText('Testkiosk 60', { exact: true })).toBeInViewport();
    await expect(dialog.getByRole('heading', { name: 'Wednesday, 2 December' })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByText(`Balance at the end of the day ${balance('2026-12-02')}`, { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 });
    const fits = await dialog.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return { inside: top >= 0 && bottom <= window.innerHeight, sideways: element.scrollWidth - element.clientWidth };
    });
    expect(fits).toEqual({ inside: true, sideways: 0 });
  });

  test('by keyboard: Tab reaches a day, Enter opens it, Escape closes it and the day has the focus again', async ({ page }) => {
    await mockApi(page, { ...forecastApi({ today }).handlers, ...daysApi().handlers, ...transactionsApi().handlers });
    await page.goto('/forecast');
    await dayGrid(page)
      .getByRole('button', { name: /^1 December: / })
      .focus();
    await page.keyboard.press('Tab');
    const second = dayGrid(page).getByRole('button', { name: /^2 December: / });
    await expect(second).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Wednesday, 2 December' });
    await expect(dialog.getByRole('listitem')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(second).toBeFocused();
  });
});
