import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import type { DashboardViewOptions, ForecastViewOptions } from '../src/lib/view-options';
import {
  type ForecastDaysResponse,
  type ForecastEntry,
  fixtureAssumptions,
  fixtureCodeGroup,
  fixtureForecast,
  fixtureForecastDays,
  fixtureLoginGroup,
  fixtureMe,
  fixtureNotEnoughHistory,
  fixtureSharedGroup,
} from './support/fixtures';
import { defaultMockApi, fixtureDefaultLayouts, forecastApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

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
      // The horizon's lowest cash falls below the warning, which screen readers hear too.
      `${euros(figures.lowestCash.amountMinor)}, below your warning`,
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
    await expect(card.locator('dt')).toHaveCount(4);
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

/** A projected day's screen-reader sentence: each entry with its kind. */
function daySentence({ day, cashMinor, entries }: ReadyDay, lowest: boolean): string {
  const spoken =
    entries.length === 0
      ? 'no scheduled payments'
      : entries.map((entry) => `${entry.name}, ${kindLabels[entry.kind]} ${signedEuros(entry.amountMinor)}`).join(', ');
  return `${dayMonth(day)}: ${spoken}. Projected cash ${euros(cashMinor ?? '0')}.${lowest ? ' Lowest cash balance of the month.' : ''}`;
}

const monthGrid = (page: Page) => main(page).getByRole('region', { name: 'Month by month' });
const tiles = (page: Page) => monthGrid(page).getByRole('button');
/** The calendar card: the region with the month pager. */
const calendar = (page: Page) =>
  main(page)
    .getByRole('region')
    .filter({ has: page.getByRole('button', { name: 'Previous month' }) });
const calendarTitle = (page: Page, month: string) => calendar(page).getByRole('heading', { name: monthYear(month, 'long'), level: 2 });
/** The calendar cell whose screen-reader text is `text`. */
const dayCell = (page: Page, text: string) =>
  calendar(page)
    .getByRole('list', { name: /\d{4}$/ })
    .getByRole('listitem')
    .filter({ has: page.getByText(text, { exact: true }) });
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

  test('a tile picks the calendar month and reads its days; previous and next stay within the listed months', async ({ page }) => {
    const months = fixtureForecast(12, today).months.map(({ month }) => month);
    const [current = '', second = '', third = ''] = months;
    const last = months.at(-1) ?? '';
    const days = daysApi();
    await mockApi(page, { ...forecastApi({ today }).handlers, ...days.handlers });
    await page.goto('/forecast');

    const previous = calendar(page).getByRole('button', { name: 'Previous month', exact: true });
    const next = calendar(page).getByRole('button', { name: 'Next month', exact: true });
    await expect(calendarTitle(page, current)).toBeVisible();
    await expect(previous).toHaveAttribute('aria-disabled', 'true');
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

  test('the lowest day carries the warning icon and its sentence, and days through today show no cash', async ({ page }) => {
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
    const lowCell = dayCell(page, daySentence(lowestDay, true));
    await expect(lowCell).toHaveCount(1);
    await expect(warningIcon(lowCell)).toBeVisible();
    const otherCell = dayCell(page, daySentence(otherDay, false));
    await expect(otherCell).toHaveCount(1);
    await expect(warningIcon(otherCell)).toHaveCount(0);
    await expect(dayCell(page, '30 November, outside this month')).toHaveCount(1);

    // Days on and before today: their number and nothing else.
    await expect(otherCell).toContainText('€');
    for (const day of ['2026-12-14', today]) {
      const cell = dayCell(page, dayMonth(day));
      await expect(cell).toHaveCount(1);
      await expect(cell).not.toContainText('€');
    }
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
    const projected = answer.days.filter(({ booked }) => !booked);
    const listed = projected.flatMap(({ day, cashMinor, entries }) =>
      entries.map((entry) => ({ entry, cashMinor: cashMinor ?? '0', day })),
    );
    expect(listed.map(({ entry }) => entry.kind)).toEqual(['payment', 'transfer', 'planned', 'income']);

    // Narrower than @5xl: the agenda repeats every entry.
    const agendaHeading = calendar(page).getByRole('heading', { name: `Scheduled in ${monthName(month)}`, level: 3 });
    await expect(agendaHeading).toBeVisible();
    const agenda = calendar(page).getByRole('list', { name: `Scheduled in ${monthName(month)}` });
    await expect(agenda.getByRole('listitem')).toHaveCount(listed.length);
    for (const [index, { entry, cashMinor, day }] of listed.entries()) {
      const row = agenda.getByRole('listitem').nth(index);
      await expect(row.getByRole('img', { name: kinds[entry.kind], exact: true })).toBeVisible();
      await expect(row).toContainText(intlDay(day, { weekday: 'short' }));
      await expect(row).toContainText(entry.name);
      await expect(row).toContainText(`Cash after: ${euros(cashMinor)}`);
      await expect(row).toContainText(signedEuros(entry.amountMinor));
    }

    // From @5xl: chips with the name, the amount and the kind icon, and no agenda.
    await page.setViewportSize({ width: 1920, height: 1080 });
    const grid = calendar(page).getByRole('list', { name: monthYear(month, 'long') });
    await expect(agendaHeading).toBeHidden();
    for (const { entry } of listed) {
      await expect(grid.getByRole('img', { name: kinds[entry.kind], exact: true, includeHidden: true })).toBeVisible();
      await expect(grid.getByText(signedEuros(entry.amountMinor), { exact: true })).toBeVisible();
    }
    // The chips are hidden from screen readers, so each day's sentence names every entry's kind.
    for (const day of projected.filter(({ entries }) => entries.length > 0)) {
      await expect(dayCell(page, daySentence(day, day.day === answer.lowest?.day))).toHaveCount(1);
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
    await expect(dayCell(page, `${dayMonth(projected.day)}: no scheduled payments. Projected cash ••••.`)).toHaveCount(1);
    const agenda = calendar(page).getByRole('list', { name: `Scheduled in ${monthName(month)}` });
    await expect(calendar(page).getByRole('heading', { name: `Scheduled in ${monthName(month)}`, level: 3 })).toBeVisible();
    await expect(agenda.getByRole('listitem').first()).toContainText('Salary');
    await expect(agenda.getByRole('listitem').first()).toContainText('Cash after: ••••');
    await expect(calendar(page)).not.toContainText('€');
  });
});
