import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount, formatDay, formatRelative } from '../src/lib/format';
import type { DashboardViewOptions } from '../src/lib/view-options';
import { bankApi, newLoginId } from './support/bank-api';
import {
  type BankLogin,
  type CashBalanceResponse,
  type ForecastDaysResponse,
  type ForecastEntry,
  type ForecastUpcomingResponse,
  fixtureCashBalance,
  fixtureCodeGroup,
  fixtureDepotId,
  fixtureEmptyCashBalance,
  fixtureEmptyOverview,
  fixtureFlatCashBalance,
  fixtureForecastDays,
  fixtureForecastUpcoming,
  fixtureListing,
  fixtureLogin,
  fixtureLoginGroup,
  fixtureLoginLabel,
  fixtureManualBank,
  fixtureManualGroup,
  fixtureMe,
  fixtureNetWorthHistory,
  fixtureNotEnoughHistory,
  fixtureOverview,
  fixtureSavingsBoxId,
  fixtureSharedGroup,
  fixtureTransactions,
  type OverviewBankGroup,
  type OverviewResponse,
  type TransactionsResponse,
  type ViewOptionsResponse,
} from './support/fixtures';
import { laidOut } from './support/laid-out';
import { fixtureDashboardLayoutWithout, fixtureDefaultLayouts, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The dashboard against the mocked API: the page-level states (loading, first
// run) and how it follows bank runs. The cards' own behaviour is tested per card.

const ok = (json: unknown): MockReply => ({ status: 200, json });

const main = (page: Page) => page.getByRole('main');
const loadingCards = (page: Page) => main(page).getByRole('status', { name: /, loading$/ });
const firstRunHeading = (page: Page) => page.getByRole('heading', { name: 'No bank connected yet' });

/** Serves `overview` and counts how often the page reads it. */
function countedOverview(overview: OverviewResponse) {
  let reads = 0;
  return {
    reads: () => reads,
    handler: (): MockReply => {
      reads += 1;
      return ok(overview);
    },
  };
}

test.describe('first run', () => {
  test('the first run shows one empty state with Add bank', async ({ page }) => {
    await mockApi(page, {
      'GET /api/bank-logins': () => ok({ logins: [] }),
      'GET /api/overview': () => ok(fixtureEmptyOverview),
    });
    await page.goto('/');

    await expect(firstRunHeading(page)).toBeVisible();
    // The empty state stands in for every card: no card heading is left.
    await expect(main(page).getByRole('heading')).toHaveText(['No bank connected yet']);
    await expect(loadingCards(page)).toHaveCount(0);

    await main(page).getByRole('button', { name: 'Add bank' }).click();
    await expect(page.getByRole('dialog', { name: 'Add a bank' })).toBeVisible();
  });

  test('a co-owner without a login is not in the first run', async ({ page }) => {
    const overview = countedOverview({ ...fixtureEmptyOverview, banks: [fixtureCodeGroup] });
    await mockApi(page, { 'GET /api/bank-logins': () => ok({ logins: [] }), 'GET /api/overview': overview.handler });
    await page.goto('/');

    await expect.poll(() => overview.reads()).toBeGreaterThan(0);
    await expect(loadingCards(page)).toHaveCount(0);
    await expect(firstRunHeading(page)).toHaveCount(0);
  });
});

test('a finished run refreshes the dashboard', async ({ page }) => {
  const run = { ended: false, loginReads: 0 };
  const overview = countedOverview(fixtureOverview);
  await mockApi(page, {
    'GET /api/bank-logins': () => {
      run.loginReads += 1;
      return ok({ logins: [fixtureLogin(run.ended ? 'synced' : 'syncing')] });
    },
    'GET /api/overview': overview.handler,
  });
  await page.goto('/');
  await expect(loadingCards(page)).toHaveCount(0);

  // The list polls while the run goes; the figures stay as they are until it ends.
  await expect.poll(() => run.loginReads, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  expect(overview.reads()).toBe(1);

  run.ended = true;
  await expect.poll(() => overview.reads(), { timeout: 10_000 }).toBe(2);
});

test('two option changes before the page renders again keep both', async ({ page }) => {
  const mocked = await mockApi(page);
  await page.goto('/');

  const settings = page.getByRole('complementary', { name: 'Page settings' });
  const compare = settings.getByRole('switch', { name: 'Compare with last month', exact: true });
  const weekends = settings.getByRole('switch', { name: 'Shade weekends', exact: true });
  await expect(weekends).toBeChecked();
  // Both clicks run in one task, so the page cannot render between them.
  const second = await weekends.elementHandle();
  await compare.evaluate((first, other) => {
    (first as HTMLElement).click();
    (other as HTMLElement | null)?.click();
  }, second);

  await expect.poll(() => mocked.writes.length).toBe(2);
  expect(mocked.writes.at(-1)?.body).toMatchObject({ showPreviousMonth: true, shadeWeekends: false });
  await expect(compare).toBeChecked();
  await expect(weekends).not.toBeChecked();
});

// Tuesday 15 December 2026, 11:00 in Berlin.
const now = new Date('2026-12-15T10:00:00Z');
const today = '2026-12-15';
const locale = 'en-DE';
const euros = (minor: string) => formatAmount(minor, 'EUR', locale);
/** A change as the cards show it: a plus sign when it rises. */
const signedEuros = (minor: string) => (BigInt(minor) > 0n ? `+${euros(minor)}` : euros(minor));
const minus = (left: string, right: string) => String(BigInt(left) - BigInt(right));
const day = (iso: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(iso));

const dashboardOptions = (changes: Partial<DashboardViewOptions> = {}): ViewOptionsResponse => ({
  options: {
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
  },
  defaultLayout: fixtureDefaultLayouts.dashboard,
});

const hiddenAmountsMe = () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } });

test.describe('month trend', () => {
  const trendCard = (page: Page) => main(page).getByRole('region', { name: /^Cash balance in / });
  const chart = (card: Locator) => card.getByRole('img', { name: /^Cash balance in / });
  const projectionLine = (card: Locator) => card.locator('[data-series="projection"][stroke-dasharray="4 4"]').first();
  const previousMonth = (card: Locator) => card.getByRole('button', { name: /^Previous month/ });
  const nextMonth = (card: Locator) => card.getByRole('button', { name: /^Next month/ });

  /** Answers `cash(month)` for the requested month and records which months the page asked for. */
  function cashBalance(cash: (month: string) => CashBalanceResponse = (month) => fixtureCashBalance(month, today)) {
    const months: string[] = [];
    return {
      months,
      handler: ({ query }: MockRequest): MockReply => {
        const month = query.month ?? today.slice(0, 7);
        months.push(month);
        return ok(cash(month));
      },
    };
  }

  /** The fixture's balance on `day`, seen on the test's today. */
  const balanceOn = (day: string) => fixtureCashBalance(day.slice(0, 7), today).days.find((entry) => entry.day === day)?.amountMinor ?? '';
  /** Today's balance: what the overview's default trend accounts hold. */
  const todayBalance = fixtureCashBalance('2026-12', today).current?.amountMinor ?? '';

  const projection = (card: Locator) => card.locator('[data-series="projection"]');
  const forecastDays = fixtureForecastDays('2026-12', today);
  /** The fixture forecast's lowest day of December after today. */
  const projectedLow = (forecastDays.status === 'ready' ? forecastDays.lowest : null) ?? { day: '', amountMinor: '0' };
  const salary = euros('210000');
  const [everydayItem] = fixtureLoginGroup().items;
  const [jointItem] = fixtureCodeGroup.items;
  const everydayId = everydayItem?.id ?? '';
  /** The trend's default accounts as the overview lists them: the owned checking accounts. */
  const defaultTrendAccounts = [everydayId, jointItem?.id ?? ''].join(',');
  const viewedAccountId = fixtureSharedGroup.items[0]?.id ?? '';

  /** Answers the forecast reads for the test's today and records each request as `days <month> <accounts>` or `upcoming <accounts>`. */
  function forecastReads(
    days: (month: string) => ForecastDaysResponse = (month) => fixtureForecastDays(month, today),
    upcoming: () => ForecastUpcomingResponse = () => fixtureForecastUpcoming(today),
  ) {
    const requests: string[] = [];
    return {
      requests,
      handlers: {
        'GET /api/forecast/days': ({ query }: MockRequest): MockReply => {
          requests.push(`days ${query.month} ${query.accounts}`);
          return ok(days(query.month ?? ''));
        },
        'GET /api/forecast/upcoming': ({ query }: MockRequest): MockReply => {
          requests.push(`upcoming ${query.accounts}`);
          return ok(upcoming());
        },
      },
    };
  }

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test("the trend shows today's balance and two figures", async ({ page }) => {
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance().handler,
      'GET /api/preferences/views/:page': () => ok(dashboardOptions({ showProjection: false })),
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.getByRole('heading', { name: 'Cash balance in December 2026' })).toBeAttached();
    const headline = card.getByText(euros(todayBalance), { exact: true });
    await expect(headline).toBeVisible();
    // The decimals stand apart from the whole units.
    await expect(headline.locator('span')).toHaveText(euros(todayBalance).slice(-3));
    await expect(card.locator('dt')).toHaveText(['Since 1 Dec', `Versus ${day('2026-11-15')}`]);
    // Today's balance against the end of November, then against 15 November.
    await expect(card.locator('dd').first()).toHaveText(signedEuros(minus(todayBalance, balanceOn('2026-11-30'))));
    await expect(card.locator('dd').last()).toHaveText(signedEuros(minus(todayBalance, balanceOn('2026-11-15'))));
  });

  test('a past month shows its month-end balance and one figure', async ({ page }) => {
    const cash = cashBalance();
    await mockApi(page, { 'GET /api/cash-balance': cash.handler });
    await page.goto('/');

    const card = trendCard(page);
    await expect(nextMonth(card)).toHaveAttribute('aria-disabled', 'true');
    await previousMonth(card).click();

    await expect(card.getByRole('heading', { name: 'Cash balance in November 2026' })).toBeAttached();
    // The balance on 30 November, and the change from the end of October.
    await expect(card.getByText(euros(balanceOn('2026-11-30')), { exact: true })).toBeVisible();
    expect(cash.months).toContain('2026-11');
    await expect(card.locator('dt')).toHaveText(['Over November']);
    await expect(card.locator('dd')).toHaveText([signedEuros(minus(balanceOn('2026-11-30'), balanceOn('2026-10-31')))]);
    await expect(nextMonth(card)).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('the month picker lists the last 36 months', async ({ page }) => {
    const cash = cashBalance();
    await mockApi(page, { 'GET /api/cash-balance': cash.handler });
    await page.goto('/');

    const card = trendCard(page);
    await card.getByRole('button', { name: 'December 2026' }).click();
    const picker = page.getByRole('dialog', { name: 'Choose a month' });
    const months = picker.getByRole('button', { name: /^[A-Z][a-z]+ \d{4}$/, disabled: false });

    const listed: string[] = [];
    for (const year of ['2026', '2025', '2024']) {
      await expect(picker.getByText(year, { exact: true })).toBeVisible();
      listed.push(...(await months.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? ''))));
      if (year !== '2024') await picker.getByRole('button', { name: 'Previous year' }).click();
    }
    await expect(picker.getByRole('button', { name: 'Previous year' })).toHaveAttribute('aria-disabled', 'true');
    expect(listed).toHaveLength(36);
    expect(listed).toContain('January 2024');
    expect(listed).toContain('December 2026');

    await picker.getByRole('button', { name: 'January 2024' }).click();
    await expect(card.getByRole('heading', { name: 'Cash balance in January 2024' })).toBeAttached();
    await expect.poll(() => cash.months).toContain('2024-01');
    await expect(previousMonth(card)).toHaveAttribute('aria-disabled', 'true');
  });

  test('a month without data says it is not synced', async ({ page }) => {
    const login = fixtureLogin('synced');
    let syncs = 0;
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance((month) => fixtureEmptyCashBalance(month)).handler,
      'POST /api/bank-logins/:id/sync': ({ params }) => {
        syncs += 1;
        expect(params.id).toBe(login.id);
        return { status: 202, json: fixtureLogin('syncing') };
      },
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.getByText('No balance for December 2026 yet.')).toBeVisible();
    await expect(chart(card)).toHaveCount(0);
    await card.getByRole('button', { name: 'Sync now' }).click();
    await expect.poll(() => syncs).toBe(1);
    // The login now syncs, so the card offers nothing more to start.
    await expect(card.getByRole('button', { name: 'Sync now' })).toHaveCount(0);

    // A sync never reaches back to a past month: no action there.
    await previousMonth(card).click();
    await expect(card.getByText('No balance for November 2026 yet.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Sync now' })).toHaveCount(0);
    expect(syncs).toBe(1);
  });

  test('Sync now for two logins starts both, shows the first failure and reads a running login again', async ({ page }) => {
    const first = fixtureLogin('synced');
    const second: BankLogin = { ...first, id: '6e3f9a25-8b4c-4d7e-9f0a-1b2c3d4e5f60', label: 'Beta Household Banking' };
    const firstGroup = fixtureLoginGroup();
    const [everyday] = firstGroup.items;
    if (everyday?.kind !== 'account') throw new Error('The fixture login group starts with an account.');
    const secondGroup: OverviewBankGroup = {
      ...firstGroup,
      id: second.id,
      items: [{ ...everyday, id: '1f2a3b4c-5d6e-4f7a-8b9c-0d1e2f3a4b5c', displayName: 'Beta Everyday Account' }],
    };
    const posts: string[] = [];
    let loginReads = 0;
    await mockApi(page, {
      'GET /api/bank-logins': () => {
        loginReads += 1;
        return ok({ logins: [first, second] });
      },
      'GET /api/overview': () => ok({ ...fixtureOverview, banks: [firstGroup, secondGroup] }),
      'GET /api/cash-balance': cashBalance((month) => fixtureEmptyCashBalance(month)).handler,
      'POST /api/bank-logins/:id/sync': ({ params }) => {
        posts.push(params.id ?? '');
        return params.id === first.id
          ? { status: 500, json: { error: 'internalError' } }
          : { status: 409, json: { error: 'runInProgress' } };
      },
    });
    await page.goto('/');

    const card = trendCard(page);
    const syncNow = card.getByRole('button', { name: 'Sync now' });
    await expect(syncNow).toBeVisible();
    const readsBefore = loginReads;
    await syncNow.click();
    // Both starts failed: the first failure shows, and the run the list does not know yet makes it read again.
    await expect(card.getByText(messageFor('internalError'), { exact: true })).toBeVisible();
    await expect.poll(() => loginReads).toBeGreaterThan(readsBefore);
    expect(new Set(posts)).toEqual(new Set([first.id, second.id]));
    expect(posts).toHaveLength(2);
  });

  test('an unchanged month says so', async ({ page }) => {
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance((month) =>
        month === '2026-11' ? fixtureFlatCashBalance(month, '150000') : fixtureCashBalance(month, today),
      ).handler,
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(chart(card)).toBeVisible();
    await expect(card.getByText(/^The balance did not change/)).toHaveCount(0);
    await previousMonth(card).click();

    await expect(card.getByText('The balance did not change in November 2026.')).toBeVisible();
    await expect(card.getByText(/^No balance for/)).toHaveCount(0);
    await expect(chart(card)).toBeVisible();
  });

  test('a gap before yesterday says synced through', async ({ page }) => {
    await mockApi(page, { 'GET /api/cash-balance': cashBalance((month) => fixtureCashBalance(month, '2026-12-10')).handler });
    await page.goto('/');

    const card = trendCard(page);
    // A sync on 10 December reads through the 9th; its balance is observed on the 10th.
    await expect(card.getByText(`Synced through ${day('2026-12-09')}.`)).toBeVisible();
    await expect(card.getByText(`as of ${day('2026-12-10')}`)).toBeVisible();
    await expect(
      card.getByText(euros(fixtureCashBalance('2026-12', '2026-12-10').current?.amountMinor ?? ''), { exact: true }),
    ).toBeVisible();
    await expect(chart(card)).toBeVisible();
  });

  test('no trend accounts offers the page settings', async ({ page }) => {
    const mocked = await mockApi(page, {
      'GET /api/cash-balance': cashBalance((month) => fixtureEmptyCashBalance(month, null)).handler,
      'GET /api/preferences/views/:page': () => ok(dashboardOptions({ panelOpen: false })),
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.getByText('Choose accounts for the trend in the page settings.')).toBeVisible();
    await expect(card.getByText(/^No balance for/)).toHaveCount(0);
    const settings = page.getByRole('complementary', { name: 'Page settings' });
    await expect(settings).toHaveCount(0);

    // Docked from 1280 px: the panel shows and stays shown.
    await card.getByRole('button', { name: 'Open page settings' }).click();
    await expect(settings).toBeVisible();
    await expect.poll(() => mocked.writes.map(({ body }) => (body as { panelOpen?: boolean }).panelOpen)).toEqual([true]);

    // Below 1280 px the panel is a sheet.
    await page.setViewportSize({ width: 390, height: 844 });
    await card.getByRole('button', { name: 'Open page settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Page settings' })).toBeVisible();
  });

  test('the chart states its finding', async ({ page }) => {
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler });
    await page.goto('/');

    const finding = chart(trendCard(page));
    await expect(finding).toHaveAccessibleName(/Cash balance in .+ on .+, (up|down) .+ since 1 /);
    await expect(finding).toHaveAccessibleName(
      `Cash balance in December 2026: ${euros(todayBalance)} on ${day(today)}, down ${euros(minus(balanceOn('2026-11-30'), todayBalance))} since 1 Dec.`,
    );
  });

  test('the today line, dot and tag sit on the ruler day', async ({ page }) => {
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler });
    await page.goto('/');

    const card = trendCard(page);
    const line = card.locator('[data-marker="today"]:not(circle)');
    const cell = card.locator('li[aria-current="date"]');
    /** Whether the today line's x lies within the today cell of the ruler. */
    const lineInCell = async () => {
      const [lineBox, cellBox] = await Promise.all([line.boundingBox(), cell.boundingBox()]);
      if (lineBox === null || cellBox === null) return false;
      const x = lineBox.x + lineBox.width / 2;
      return x >= cellBox.x && x <= cellBox.x + cellBox.width;
    };
    for (const [width, height] of [
      [390, 844],
      [820, 1180],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect.poll(lineInCell, { message: `${width} px` }).toBe(true);
      await expect(card.locator('circle[data-marker="today"]')).toBeAttached();
    }

    // The tag names today's balance from 42rem of the page's width.
    await expect(card.getByText(`Today ${euros(todayBalance)}`, { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(card.getByText(`Today ${euros(todayBalance)}`, { exact: true })).toBeHidden();
  });

  test("today's column holds the headline balance, where the balance line, the Today marker and the projection meet", async ({ page }) => {
    // The fixture answers as the server does: reads end yesterday, so today's day is `null` and only `current` has it.
    expect(fixtureCashBalance('2026-12', today).days.find((entry) => entry.day === today)?.amountMinor).toBeNull();
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler, ...forecastReads().handlers });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const card = trendCard(page);
    const todayCell = card.locator('li[aria-current="date"]');
    await expect(card.locator('circle[data-marker="today"]')).toBeAttached();
    await expect(card.getByText(`Today ${euros(todayBalance)}`, { exact: true })).toBeVisible();
    const [dashed, cell, plot] = await laidOut(projectionLine(card), todayCell, chart(card));
    const balanceEnd = await card
      .locator('[data-series="balance"]')
      .evaluateAll((parts) => Math.max(...parts.map((part) => part.getBoundingClientRect().right)));
    // The balance runs through the end of today's column, and the projection starts at its start.
    expect(Math.abs(balanceEnd - (cell.x + cell.width))).toBeLessThanOrEqual(2);
    expect(Math.abs(dashed.x - cell.x)).toBeLessThanOrEqual(2);

    await page.mouse.move(cell.x + cell.width / 4, plot.y + plot.height / 3);
    const tooltip = card.locator('.recharts-tooltip-wrapper');
    await expect(tooltip).toContainText(day(today));
    await expect(tooltip).toContainText(`Balance${euros(todayBalance)}`);
  });

  /** Points at the column `daysBeforeToday` left of today's in the chart of `card`, and answers its tooltip. */
  async function pointAtColumn(page: Page, card: Locator, daysBeforeToday: number): Promise<Locator> {
    const [cell, plot] = await laidOut(card.locator('li[aria-current="date"]'), chart(card));
    await page.mouse.move(cell.x - daysBeforeToday * cell.width + cell.width / 4, plot.y + plot.height / 3);
    return card.locator('.recharts-tooltip-wrapper');
  }

  for (const { name, seenOn, synced, filled } of [
    { name: 'yesterday', seenOn: '2026-12-15', synced: '2026-12-14', filled: ['2026-12-14', '2026-12-15'] },
    {
      name: 'three days ago',
      seenOn: '2026-12-15',
      synced: '2026-12-12',
      filled: ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15'],
    },
    {
      name: 'on 1 January, seen on the 3rd',
      seenOn: '2027-01-03',
      synced: '2027-01-01',
      filled: ['2027-01-01', '2027-01-02', '2027-01-03'],
    },
  ]) {
    test(`after a last sync ${name}, every day since holds the headline balance`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(`${seenOn}T10:00:00Z`));
      const cash = fixtureCashBalance(seenOn.slice(0, 7), synced);
      await mockApi(page, {
        'GET /api/cash-balance': cashBalance((month) => fixtureCashBalance(month, synced)).handler,
        ...forecastReads(
          (month) => fixtureForecastDays(month, seenOn),
          () => fixtureForecastUpcoming(seenOn),
        ).handlers,
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/');

      const card = trendCard(page);
      const current = euros(cash.current?.amountMinor ?? '');
      const lastRead = [...cash.previousDays, ...cash.days].filter(({ amountMinor }) => amountMinor !== null).at(-1)?.day ?? '';
      // The card still says how old the figure is.
      await expect(card.getByText(`Synced through ${formatDay(lastRead, locale, seenOn)}.`)).toBeVisible();
      await expect(card.getByText(`as of ${day(synced)}`)).toBeVisible();
      await expect(card.getByText(`Today ${current}`, { exact: true })).toBeVisible();
      for (const [index, iso] of filled.entries()) {
        const tooltip = await pointAtColumn(page, card, filled.length - 1 - index);
        await expect(tooltip).toContainText(day(iso));
        await expect(tooltip).toContainText(`Balance${current}`);
      }
      const [dashed, cell] = await laidOut(projectionLine(card), card.locator('li[aria-current="date"]'));
      expect(Math.abs(dashed.x - cell.x)).toBeLessThanOrEqual(2);
    });
  }

  test('days before the first read and the unread end of a past month stay empty', async ({ page }) => {
    /** The fixture's month with only the days from 5 November through 20 November and from 5 December on read. */
    const partlyRead = (month: string): CashBalanceResponse => {
      const cash = fixtureCashBalance(month, '2026-12-12');
      const read = (iso: string) => iso >= '2026-12-05' || (iso >= '2026-11-05' && iso <= '2026-11-20');
      const keep = (days: CashBalanceResponse['days']) => days.map((entry) => (read(entry.day) ? entry : { ...entry, amountMinor: null }));
      return { ...cash, days: keep(cash.days), previousDays: keep(cash.previousDays) };
    };
    await mockApi(page, { 'GET /api/cash-balance': cashBalance(partlyRead).handler, ...forecastReads().handlers });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const card = trendCard(page);
    /** The left and right edge of the balance line, in columns of the day ruler. */
    const drawnColumns = async () => {
      const [first] = await laidOut(card.locator('ol li, ul li').filter({ hasText: /^1$/ }).first());
      const edges = await card.locator('[data-series="balance"]').evaluateAll((parts) => {
        const boxes = parts.map((part) => part.getBoundingClientRect());
        return [Math.min(...boxes.map(({ left }) => left)), Math.max(...boxes.map(({ right }) => right))];
      });
      return edges.map((edge) => Math.round((edge - first.x) / first.width));
    };
    await expect(chart(card)).toBeVisible();
    await expect.poll(drawnColumns).toEqual([4, 15]);

    await previousMonth(card).click();
    await expect(card.getByRole('heading', { name: 'Cash balance in November 2026' })).toBeAttached();
    await expect.poll(drawnColumns).toEqual([4, 20]);
  });

  test("on the 1st, before any read day of the month, today's column still draws the headline balance", async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    const cash = fixtureCashBalance('2026-12', '2026-12-01');
    expect(cash.days.every((entry) => entry.amountMinor === null)).toBe(true);
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance((month) => fixtureCashBalance(month, '2026-12-01')).handler,
      ...forecastReads(
        (month) => fixtureForecastDays(month, '2026-12-01'),
        () => fixtureForecastUpcoming('2026-12-01'),
      ).handlers,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const card = trendCard(page);
    const current = cash.current?.amountMinor ?? '';
    await expect(card.getByText(/^No balance for/)).toHaveCount(0);
    await expect(card.getByText(/^Synced through/)).toHaveCount(0);
    await expect(card.getByText(euros(current), { exact: true })).toBeVisible();
    await expect(card.getByText(`Today ${euros(current)}`, { exact: true })).toBeVisible();
    const [dashed, cell] = await laidOut(projectionLine(card), card.locator('li[aria-current="date"]'));
    expect(Math.abs(dashed.x - cell.x)).toBeLessThanOrEqual(2);
  });

  test('a month whose last read ended before the month before did still says it is not synced', async ({ page }) => {
    // Read through 19 November: December has no read day and November does not end on a read day.
    await mockApi(page, { 'GET /api/cash-balance': cashBalance((month) => fixtureCashBalance(month, '2026-11-20')).handler });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.getByText('No balance for December 2026 yet.')).toBeVisible();
    await expect(chart(card)).toHaveCount(0);
  });

  test('the comparison with last month is off by default, and its switch shows it and saves it', async ({ page }) => {
    const mocked = await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.locator('[data-series="previous"]')).toHaveCount(0);
    await expect(card.getByText('November', { exact: true })).toHaveCount(0);

    const settings = page.getByRole('complementary', { name: 'Page settings' });
    const compare = settings.getByRole('switch', { name: 'Compare with last month', exact: true });
    await expect(compare).not.toBeChecked();
    await compare.click();
    await expect(card.locator('[data-series="previous"]').first()).toBeAttached();
    await expect.poll(() => mocked.writes.map(({ body }) => (body as { showPreviousMonth?: boolean }).showPreviousMonth)).toEqual([true]);
  });

  test('compare and weekend switches change the chart', async ({ page }) => {
    let options = dashboardOptions({ showPreviousMonth: true });
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance().handler,
      'GET /api/preferences/views/:page': () => ok(options),
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.locator('[data-series="previous"]').first()).toBeAttached();
    await expect(card.locator('[data-marker="weekend"]').first()).toBeAttached();
    await expect(card.locator('[data-marker="today"]').first()).toBeAttached();

    options = dashboardOptions({ showPreviousMonth: false, shadeWeekends: false });
    await page.reload();
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.locator('[data-series="previous"]')).toHaveCount(0);
    await expect(card.locator('[data-marker="weekend"]')).toHaveCount(0);
  });

  test('the projection runs dashed from today to the month end with the projected low and the next income', async ({ page }) => {
    const forecast = forecastReads();
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler, ...forecast.handlers });
    // Wide enough for the chart's tags.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const card = trendCard(page);
    const dashed = projectionLine(card);
    await expect(dashed).toBeAttached();
    await expect(card.getByText('Projection', { exact: true })).toBeVisible();
    await expect(card.locator('dt')).toHaveText([
      'Since 1 Dec',
      `Versus ${day('2026-11-15')}`,
      `Projected low, ${day(projectedLow.day)}`,
      'Next income, in 12 days',
    ]);
    await expect(card.locator('dd').nth(2)).toHaveText(euros(projectedLow.amountMinor));
    await expect(card.locator('dd').nth(3)).toHaveText(`+${salary}`);
    await expect(card.getByText(`Low ${euros(projectedLow.amountMinor)}`, { exact: true })).toBeVisible();
    await expect(card.getByText(`Salary +${salary}`, { exact: true })).toBeVisible();

    // The dashed line starts at the left edge of today's column and ends at the month end.
    const [line, todayCell, lastCell] = await laidOut(dashed, card.locator('li[aria-current="date"]'), card.locator('li').last());
    expect(Math.abs(line.x - todayCell.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(line.x + line.width - (lastCell.x + lastCell.width))).toBeLessThanOrEqual(2);
    expect(new Set(forecast.requests)).toEqual(new Set([`days 2026-12 ${defaultTrendAccounts}`, `upcoming ${defaultTrendAccounts}`]));
  });

  test('the next income says tomorrow, and without one its figure goes', async ({ page }) => {
    const upcoming = fixtureForecastUpcoming(today);
    if (upcoming.status !== 'ready' || upcoming.nextIncome === null) throw new Error('The fixture forecast has a next income.');
    let next: ForecastUpcomingResponse = { ...upcoming, nextIncome: { ...upcoming.nextIncome, day: '2026-12-16' } };
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler, ...forecastReads(undefined, () => next).handlers });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.locator('dt').last()).toHaveText('Next income, tomorrow');
    await expect(card.locator('dd').last()).toHaveText(`+${salary}`);

    next = { ...upcoming, nextIncome: null };
    await page.reload();
    await expect(card.locator('dt')).toHaveText(['Since 1 Dec', `Versus ${day('2026-11-15')}`, `Projected low, ${day(projectedLow.day)}`]);
    await expect(projection(card).first()).toBeAttached();
  });

  test('the projection switch hides the projection and its figures and saves', async ({ page }) => {
    const mocked = await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler, ...forecastReads().handlers });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const card = trendCard(page);
    await expect(projection(card).first()).toBeAttached();
    await expect(card.getByText(`Low ${euros(projectedLow.amountMinor)}`, { exact: true })).toBeVisible();
    const settings = page.getByRole('complementary', { name: 'Page settings' });
    const control = settings.getByRole('switch', { name: 'Show projection', exact: true });
    await expect(control).toBeChecked();
    await expect(control).toHaveAccessibleDescription('Dashed line up to the month end');
    await control.click();

    await expect.poll(() => mocked.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['PUT /api/preferences/views/dashboard']);
    expect(mocked.writes[0]?.body).toMatchObject({ showProjection: false, showPreviousMonth: false });
    await expect(control).not.toBeChecked();
    await expect(card.locator('dt')).toHaveText(['Since 1 Dec', `Versus ${day('2026-11-15')}`]);
    await expect(projection(card)).toHaveCount(0);
    await expect(card.getByText(/^Low /)).toHaveCount(0);
    await expect(card.getByText(/^Salary /)).toHaveCount(0);
    await expect(card.getByText('Projection', { exact: true })).toHaveCount(0);
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
  });

  test('not enough history says so and draws no projection', async ({ page }) => {
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance().handler,
      ...forecastReads(
        () => fixtureNotEnoughHistory,
        () => fixtureNotEnoughHistory,
      ).handlers,
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.locator('dt')).toHaveText(['Since 1 Dec', `Versus ${day('2026-11-15')}`, 'Projection']);
    await expect(card.locator('dd').last()).toHaveText('Not enough history yet');
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(projection(card)).toHaveCount(0);
  });

  test('a past month shows no projection and asks for no forecast', async ({ page }) => {
    const forecast = forecastReads();
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler, ...forecast.handlers });
    await page.goto('/');

    const card = trendCard(page);
    await expect(projection(card).first()).toBeAttached();
    await expect.poll(() => forecast.requests.length).toBe(2);
    await previousMonth(card).click();

    await expect(card.getByRole('heading', { name: 'Cash balance in November 2026' })).toBeAttached();
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(projection(card)).toHaveCount(0);
    await expect(card.locator('dt')).toHaveText(['Over November']);
    expect(forecast.requests).toHaveLength(2);
    expect(forecast.requests.some((request) => request.includes('2026-11'))).toBe(false);
  });

  test('a trend with a viewed or a detached account asks for no forecast', async ({ page }) => {
    const forecast = forecastReads();
    const loginGroup = fixtureLoginGroup();
    const detached: OverviewResponse = {
      ...fixtureOverview,
      banks: [
        {
          ...loginGroup,
          items: loginGroup.items.map((item) => (item.id === everydayId && item.kind === 'account' ? { ...item, synced: false } : item)),
        },
        fixtureCodeGroup,
      ],
    };
    let options = dashboardOptions({ trendAccounts: [everydayId, viewedAccountId] });
    let overview = fixtureOverview;
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance().handler,
      'GET /api/preferences/views/:page': () => ok(options),
      'GET /api/overview': () => ok(overview),
      ...forecast.handlers,
    });
    await page.goto('/');

    const card = trendCard(page);
    const twoFigures = ['Since 1 Dec', `Versus ${day('2026-11-15')}`];
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.locator('dt')).toHaveText(twoFigures);
    await expect(projection(card)).toHaveCount(0);

    options = dashboardOptions({ trendAccounts: [everydayId] });
    overview = detached;
    await page.reload();
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.locator('dt')).toHaveText(twoFigures);
    await expect(projection(card)).toHaveCount(0);
    expect(forecast.requests).toEqual([]);

    // The same account while a login syncs it: the forecast reads it alone.
    overview = fixtureOverview;
    await page.reload();
    await expect(projection(card).first()).toBeAttached();
    expect(new Set(forecast.requests)).toEqual(new Set([`days 2026-12 ${everydayId}`, `upcoming ${everydayId}`]));
  });

  test('hide amounts masks the trend', async ({ page }) => {
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance().handler,
      'GET /api/auth/me': hiddenAmountsMe,
      ...forecastReads().handlers,
    });
    // Wide enough for the today tag.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(projection(card).first()).toBeAttached();
    // The headline, the two changes, the projected low and the next income.
    await expect(card.getByText('••••', { exact: true })).toHaveCount(5);
    const name = (await chart(card).getAttribute('aria-label')) ?? '';
    expect(name).toBe(`Cash balance in December 2026 on ${day(today)}, down since 1 Dec.`);
    await expect(card.getByText('Today', { exact: true })).toBeVisible();
    await expect(card.getByText('Low', { exact: true })).toBeVisible();
    await expect(card.getByText('Salary', { exact: true })).toBeVisible();
    // No axis value, and a tooltip that shows but names no amount.
    await chart(card).hover();
    const tooltip = card.locator('.recharts-tooltip-wrapper');
    await expect(tooltip.getByText('Balance', { exact: true })).toBeVisible();
    await expect(tooltip.getByText('••••', { exact: true }).first()).toBeVisible();
    expect((await card.locator('svg text').allTextContents()).filter((text) => /\d/.test(text))).toEqual([]);
    await expect(card).not.toContainText('€');
  });
});

test.describe('net worth', () => {
  const netWorthCard = (page: Page) => main(page).getByRole('region', { name: 'Net worth' });
  const history = (card: Locator) => card.getByRole('img', { name: /^Net worth history/ });
  const [eurTotal] = fixtureOverview.netWorth.totals;

  /** The fixture overview with `changes` applied to its net worth. */
  const withNetWorth = (changes: Partial<OverviewResponse['netWorth']>): OverviewResponse => ({
    ...fixtureOverview,
    netWorth: { ...fixtureOverview.netWorth, ...changes },
  });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test('the card shows the total, its change and the breakdown', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const card = netWorthCard(page);
    await expect(card.getByRole('heading', { name: 'Net worth', level: 2 })).toBeVisible();
    await expect(card.getByText(euros('6495535'), { exact: true })).toBeVisible();
    await expect(card.getByText(`+${euros('19715')}`, { exact: true })).toBeVisible();
    await expect(card.getByText(`since ${day('2026-11-30')}`, { exact: true })).toBeVisible();

    // Assets with their share; no credit card or other bucket in the fixture.
    await expect(card.locator('dt')).toHaveText(['Cash', 'Savings', 'Investments']);
    const percent = new Intl.NumberFormat(locale, { style: 'percent' });
    for (const [share, amount] of [
      [7, '470450'],
      [27, '1750000'],
      [66, '4275085'],
    ] as const) {
      await expect(card.getByText(percent.format(share / 100), { exact: true })).toBeVisible();
      await expect(card.getByText(euros(amount), { exact: true })).toBeVisible();
    }
  });

  test('two currencies show two totals', async ({ page }) => {
    const dollars = (minor: string) => formatAmount(minor, 'USD', locale);
    if (eurTotal === undefined) throw new Error('The fixture overview has a EUR total.');
    await mockApi(page, {
      'GET /api/overview': () =>
        ok(
          withNetWorth({
            totals: [
              eurTotal,
              {
                currency: 'USD',
                total: { amountMinor: '250000', currency: 'USD' },
                afterPending: null,
                changeSinceMonthEnd: null,
                split: {
                  cash: { amountMinor: '250000', currency: 'USD' },
                  savings: null,
                  investments: null,
                  liabilities: null,
                  other: null,
                },
              },
            ],
          }),
        ),
    });
    await page.goto('/');

    const card = netWorthCard(page);
    const totals = card.getByRole('list', { name: 'Totals' }).getByRole('listitem');
    await expect(totals).toHaveCount(2);
    await expect(totals.first()).toContainText(euros('6495535'));
    await expect(totals.last()).toContainText(dollars('250000'));
    // The dollar total has no change since the month end.
    await expect(totals.last()).not.toContainText('since');
  });

  test('history drops months before the first sync and mutes partial months', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const card = netWorthCard(page);
    // Thirteen points, two before the first sync: eleven bars, two of them partial.
    await expect(card.locator('[data-bar]')).toHaveCount(11);
    await expect(card.locator('[data-partial]')).toHaveCount(2);
    // Today's bar alone stands out from the past months.
    await expect(card.locator('[data-current]')).toHaveCount(1);
    await expect(card.locator('[data-bar]').last()).toHaveAttribute('data-current', '');
    // The change runs from the first month with every item counted, 31 March, not from February.
    await expect(history(card)).toHaveAccessibleName(
      `Net worth history: up ${euros('1253735')} from ${day('2026-03-31')} to ${day('2026-12-14')}.`,
    );

    await card.locator('[data-partial]').first().hover();
    await expect(card.getByText('Not every item counted')).toBeVisible();
  });

  test('missing items are named', async ({ page }) => {
    await mockApi(page, {
      'GET /api/overview': () => ok(withNetWorth({ missing: [fixtureSavingsBoxId, fixtureDepotId] })),
    });
    await page.goto('/');

    await expect(netWorthCard(page).getByText('Not counted: Alpha Savings Box and Alpha Depot, no balance yet.')).toBeVisible();
  });

  test('paid-in and gain show only when every depot reports them', async ({ page }) => {
    let overview = fixtureOverview;
    await mockApi(page, { 'GET /api/overview': () => ok(overview) });
    await page.goto('/');

    // The bank depot and the manual broker together.
    const card = netWorthCard(page);
    await expect(card.getByText(`${euros('3500000')} paid in`)).toBeVisible();
    await expect(card.getByText(`+${euros('775085')} gain`)).toBeVisible();

    const [group, ...rest] = fixtureOverview.banks;
    if (group === undefined) throw new Error('The fixture overview has a bank group.');
    overview = {
      ...fixtureOverview,
      banks: [
        { ...group, items: group.items.map((item) => (item.kind === 'depot' ? { ...item, paidIn: null, gain: null } : item)) },
        ...rest,
      ],
    };
    await page.reload();
    await expect(card.getByText(euros('4275085'), { exact: true })).toBeVisible();
    await expect(card.getByText(/paid in/)).toHaveCount(0);
    await expect(card.getByText(/ gain$/)).toHaveCount(0);
  });

  test('the allocation bar states its shares', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    await expect(netWorthCard(page).getByRole('img', { name: /Assets: \d+ percent cash/ })).toHaveAccessibleName(
      'Assets: 7 percent cash, 27 percent savings, 66 percent investments',
    );
  });

  test('count investments off sends investments=false', async ({ page }) => {
    const reads: { path: string; query: Readonly<Record<string, string>> }[] = [];
    const recorded =
      (reply: MockReply) =>
      ({ path, query }: MockRequest): MockReply => {
        reads.push({ path, query });
        return reply;
      };
    await mockApi(page, {
      'GET /api/preferences/views/:page': () => ok(dashboardOptions({ countInvestments: false, history: 'all' })),
      'GET /api/overview': recorded(ok(fixtureOverview)),
      'GET /api/net-worth/history': recorded(ok(fixtureNetWorthHistory)),
    });
    await page.goto('/');
    await expect(netWorthCard(page).locator('[data-bar]').first()).toBeAttached();

    const overviewRead = reads.find(({ path }) => path === '/api/overview');
    const historyRead = reads.find(({ path }) => path === '/api/net-worth/history');
    expect(overviewRead?.query).toEqual({ investments: 'false', liabilities: 'true' });
    expect(historyRead?.query).toEqual({ months: '36', investments: 'false', liabilities: 'true' });
  });

  test('hide amounts masks the net worth card', async ({ page }) => {
    await mockApi(page, { 'GET /api/auth/me': hiddenAmountsMe });
    await page.goto('/');

    const card = netWorthCard(page);
    await expect(card.locator('[data-bar]').first()).toBeAttached();
    // Total, change, three buckets, paid-in and gain.
    await expect(card.getByText(/••••/)).toHaveCount(7);
    await expect(history(card)).toHaveAccessibleName(`Net worth history: up from ${day('2026-03-31')} to ${day('2026-12-14')}.`);
    // Shares are not amounts, so they stay.
    await expect(card.getByRole('img', { name: /^Assets: / })).toHaveAccessibleName(
      'Assets: 7 percent cash, 27 percent savings, 66 percent investments',
    );
    await card.locator('[data-partial]').first().hover();
    await expect(card.getByText('Not every item counted')).toBeVisible();
    expect((await card.locator('svg text').allTextContents()).filter((text) => /\d/.test(text))).toEqual([]);
    await expect(card).not.toContainText('€');
  });
});

test.describe('banks and accounts', () => {
  const banksCard = (page: Page) => main(page).getByRole('region', { name: 'Banks and accounts' });
  const group = (card: Locator, name: string) => card.getByRole('region', { name, exact: true });
  const item = (scope: Locator, name: string) => scope.getByRole('listitem', { name, exact: true });
  const relative = (instant: string) => formatRelative(instant, now, locale);
  const [loginGroup, codeGroup] = fixtureOverview.banks;
  if (loginGroup === undefined || codeGroup === undefined) throw new Error('The fixture overview has two bank groups.');

  /** The fixture overview with `banks` in place of its bank groups. */
  const withBanks = (banks: OverviewBankGroup[]): OverviewResponse => ({ ...fixtureOverview, banks });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test("a held login's group shows its state, subtotal and items", async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const card = banksCard(page);
    await expect(card.getByRole('heading', { name: 'Banks and accounts', level: 2 })).toBeVisible();
    const held = group(card, fixtureLoginLabel);
    await expect(held.getByText(`Synced ${relative('2026-12-14T05:00:40.000Z')}`)).toBeVisible();
    await expect(held.getByText(euros('3221660'), { exact: true })).toBeVisible();
    await expect(held.getByRole('listitem')).toHaveCount(3);

    const everyday = item(held, 'Alpha Everyday Account');
    await expect(everyday).toContainText('Checking · ••3000');
    await expect(everyday).toContainText(euros('128450'));
    await expect(everyday).toContainText(`${euros('-41210')} this month`);
    const depot = item(held, 'Alpha Depot');
    await expect(depot).toContainText('Depot · ••1234');
    await expect(depot).toContainText(euros('1843210'));
    await expect(depot).toContainText(`+${euros('343210')} gain`);
    // Changes take the tone of the other cards' changes.
    await expect(everyday.getByText(`${euros('-41210')} this month`)).toHaveClass(/\btext-negative\b/);
    await expect(depot.getByText(`+${euros('343210')} gain`)).toHaveClass(/\btext-positive\b/);
    await expect(held.getByRole('button')).toHaveText(['Sync now']);
  });

  test('a long account name wraps on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page);
    await page.goto('/');

    const title = item(banksCard(page), 'Alpha Everyday Account').locator('[data-slot="item-title"]');
    await expect(title).toHaveText('Alpha Everyday Account');
    // Nothing of the name is cut off.
    expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  test('approval needed shows the warning notice and opens the ING sign-in dialog', async ({ page }) => {
    await mockApi(page, {
      'GET /api/bank-logins': () => ok({ logins: [fixtureLogin('approvalNeeded')] }),
      'GET /api/overview': () => ok(withBanks([fixtureLoginGroup('approvalNeeded'), codeGroup])),
    });
    await page.goto('/');

    const held = group(banksCard(page), fixtureLoginLabel);
    await expect(held.getByText('Approval needed', { exact: true })).toBeVisible();
    const notice = held.getByRole('status').filter({ hasText: `${fixtureLoginLabel} is waiting for your approval` });
    await expect(notice).toBeVisible();
    // The primary action sits in the notice, not beside the subtotal.
    await expect(held.getByRole('button')).toHaveText(['Sign in to ING']);
    await notice.getByRole('button', { name: 'Sign in to ING' }).click();
    await expect(page.getByRole('dialog', { name: 'Sign in to ING' })).toBeVisible();
  });

  test("Sync now on a group posts once and the header's sync state changes with the card's", async ({ page }) => {
    const bank = bankApi([fixtureLogin('synced')]);
    let posts = 0;
    const startSync = bank.handlers['POST /api/bank-logins/:id/sync'];
    if (startSync === undefined) throw new Error('The bank mock starts syncs.');
    await mockApi(page, {
      ...bank.handlers,
      'POST /api/bank-logins/:id/sync': (request) => {
        posts += 1;
        return startSync(request);
      },
    });
    await page.goto('/');

    const held = group(banksCard(page), fixtureLoginLabel);
    const header = page.getByRole('button', { name: /^Sync: / });
    await expect(header).toHaveAccessibleName('Sync: Bank synced');
    await expect(held.getByText(/^Synced /)).toBeVisible();

    await held.getByRole('button', { name: 'Sync now' }).click();
    // The run's answer reaches the list both read: the header and the badge change together.
    await expect(header).toHaveAccessibleName('Sync: Syncing');
    await expect(held.getByText('Syncing', { exact: true })).toBeVisible();
    // A running login offers no action, so nothing more can be sent.
    await expect(held.getByRole('button')).toHaveCount(0);
    expect(posts).toBe(1);
    expect(bank.logins()[0]?.run).not.toBeNull();
  });

  test('a group without a held login has a label, a read-only badge and no action', async ({ page }) => {
    const otherBank: OverviewBankGroup = { ...codeGroup, id: null, login: null, bankCode: '12030000', lastCompleteSync: null };
    const unheld: OverviewBankGroup = {
      id: '8a9b0c1d-2e3f-4a5b-9c6d-7e8f9a0b1c2d',
      login: null,
      lastCompleteSync: null,
      subtotals: [],
      items: [],
    };
    await mockApi(page, {
      'GET /api/bank-logins': () => ok({ logins: [] }),
      'GET /api/overview': () => ok(withBanks([codeGroup, otherBank, unheld])),
    });
    await page.goto('/');

    const card = banksCard(page);
    const ing = group(card, 'ING');
    await expect(ing.getByText(`Synced ${relative('2026-12-13T05:10:00.000Z')}`)).toBeVisible();
    // The subtotal and its one account's balance.
    await expect(ing.getByText(euros('342000'), { exact: true })).toHaveCount(2);
    await expect(item(ing, 'Alpha Joint Account')).toBeVisible();
    await expect(group(card, 'Bank 12030000').getByText('Never synced')).toBeVisible();
    await expect(group(card, 'Bank login').getByText('Never synced')).toBeVisible();
    // Only the login's holder can sync it: no group offers an action.
    for (const name of ['ING', 'Bank 12030000', 'Bank login']) await expect(group(card, name).getByRole('button')).toHaveCount(0);
  });

  test('manual groups offer Update balances', async ({ page }) => {
    const overview = countedOverview(fixtureOverview);
    let historyReads = 0;
    await mockApi(page, {
      'GET /api/overview': overview.handler,
      'GET /api/net-worth/history': () => {
        historyReads += 1;
        return ok(fixtureNetWorthHistory);
      },
      'PUT /api/manual-banks/:id/balances': () => ({ status: 204 }),
    });
    await page.goto('/');

    const manual = group(banksCard(page), fixtureManualBank.name);
    await expect(manual.getByText('Manual', { exact: true })).toBeVisible();
    await expect(manual.getByText(euros('2931875'), { exact: true })).toBeVisible();
    await expect(item(manual, 'Alpha Broker')).toContainText(`+${euros('431875')} gain`);
    await expect(item(manual, 'Alpha Savings Box')).toContainText(`${euros('0')} this month`);

    await manual.getByRole('button', { name: 'Update balances' }).click();
    const dialog = page.getByRole('dialog', { name: 'Update balances' });
    await expect(dialog).toBeVisible();
    await expect.poll(() => historyReads).toBe(1);
    const reads = overview.reads();
    // Cancel saves nothing, so it reads nothing.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // A saved balance reads the figures again: the totals and the net-worth history, which count manual accounts.
    await manual.getByRole('button', { name: 'Update balances' }).click();
    await dialog.getByLabel('Alpha Savings Box', { exact: true }).fill('5,000');
    await dialog.getByRole('button', { name: 'Save balances' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => historyReads).toBe(2);
    await expect.poll(() => overview.reads()).toBe(reads + 1);
  });

  test('shared items sit under Shared with you', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const shared = group(banksCard(page), 'Shared with you');
    await expect(shared.getByText('Testperson Beta', { exact: true })).toBeVisible();
    await expect(item(shared, 'Beta Holiday Account')).toContainText('Savings · ••9890');
    await expect(shared.getByRole('button')).toHaveCount(0);
  });

  test('an old balance says as of its day', async ({ page }) => {
    // 23:30 UTC on the 14th is already the 15th in Berlin: today, so no day is named.
    const lateObserved = '2026-12-14T23:30:00.000Z';
    await mockApi(page, {
      'GET /api/overview': () =>
        ok(
          withBanks([
            {
              ...loginGroup,
              items: loginGroup.items.map((entry) =>
                entry.kind === 'account' && entry.accountKind === 'checking' && entry.balance !== null
                  ? { ...entry, balance: { ...entry.balance, observedAt: lateObserved } }
                  : entry,
              ),
            },
            codeGroup,
          ]),
        ),
    });
    await page.goto('/');

    const held = group(banksCard(page), fixtureLoginLabel);
    await expect(item(held, 'Alpha Savings Account')).toContainText(`as of ${day('2026-12-14')}`);
    await expect(item(held, 'Alpha Depot')).toContainText(`as of ${day('2026-12-12')}`);
    await expect(item(held, 'Alpha Everyday Account')).toContainText(euros('128450'));
    await expect(item(held, 'Alpha Everyday Account')).not.toContainText('as of');
  });

  test('an uncounted item says Not counted', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const card = banksCard(page);
    await expect(item(card, 'Beta Holiday Account').getByText('Not counted', { exact: true })).toBeVisible();
    await expect(item(card, 'Alpha Everyday Account')).toBeVisible();
    await expect(item(card, 'Alpha Everyday Account').getByText('Not counted')).toHaveCount(0);
  });

  test('Add bank opens the Add bank dialog then Choose accounts', async ({ page }) => {
    const bank = bankApi([fixtureLogin('synced')]);
    const mocked = await mockApi(page, bank.handlers);
    await page.goto('/');

    await banksCard(page).getByRole('button', { name: 'Add bank' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a bank' });
    await dialog.getByLabel('Login name', { exact: true }).fill('alpha-household-7');
    await dialog.getByLabel('PIN', { exact: true }).fill('Qx7-lantern-Zebra');
    await dialog.getByRole('button', { name: 'Connect bank' }).click();

    await expect(page.getByRole('dialog', { name: 'Choose accounts' })).toBeVisible();
    expect(mocked.writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /api/bank-logins',
      `POST /api/bank-logins/${newLoginId}/listing`,
    ]);
  });

  test('tracking in Choose accounts reads the dashboard again before the dialog closes', async ({ page }) => {
    const login = fixtureLogin('noItems');
    const bank = bankApi([login], { [login.id]: fixtureListing });
    const overview = countedOverview(fixtureOverview);
    await mockApi(page, { ...bank.handlers, 'GET /api/overview': overview.handler });
    await page.goto('/');

    await group(banksCard(page), fixtureLoginLabel).getByRole('button', { name: 'Choose accounts' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose accounts' });
    await expect(dialog).toBeVisible();
    await bank.finishRun(login.id);
    const savings = dialog.getByRole('listitem', { name: 'DE02 1203 0000 0000 2020 51', exact: true });
    await expect(savings).toBeVisible({ timeout: 10_000 });
    // The finished listing read the figures once more; count from there.
    await expect.poll(() => overview.reads()).toBe(2);

    await savings.getByRole('checkbox').click();
    await expect(dialog.getByRole('listitem', { name: 'Savings account ···2051', exact: true }).getByRole('checkbox')).toBeChecked();
    await expect.poll(() => overview.reads()).toBe(3);
    await expect(dialog).toBeVisible();
  });

  test('hide amounts masks balances and subtotals', async ({ page }) => {
    await mockApi(page, { 'GET /api/auth/me': hiddenAmountsMe });
    await page.goto('/');

    const card = banksCard(page);
    await expect(item(card, 'Alpha Everyday Account')).toBeVisible();
    // Subtotals of the login (1), the joint account (1) and the manual bank (1); a balance and a figure
    // for each of its 3 + 1 + 2 + 1 items.
    await expect(card.getByText(/••••/)).toHaveCount(17);
    await expect(card).not.toContainText('€');
    await expect(card).not.toContainText('+');
    // Masked numbers stay: they are not amounts.
    await expect(item(card, 'Alpha Everyday Account')).toContainText('Checking · ••3000');
  });
});

test.describe('recent transactions', () => {
  const recentCard = (page: Page) => main(page).getByRole('region', { name: 'Recent transactions' });
  const netWorthHeading = (page: Page) => main(page).getByRole('heading', { name: 'Net worth', level: 2 });
  const noTransactions: TransactionsResponse = {
    transactions: [],
    uncategorized: 0,
    counts: { all: 0, uncategorized: 0, automatic: 0, pending: 0 },
  };

  /** Serves `answer` and counts how often the page reads it. */
  function countedTransactions(answer: TransactionsResponse = fixtureTransactions) {
    let reads = 0;
    return {
      reads: () => reads,
      handler: (): MockReply => {
        reads += 1;
        return ok(answer);
      },
    };
  }

  /** `group` with no complete sync on the group or any of its items. */
  const neverSynced = (group: OverviewBankGroup): OverviewBankGroup => ({
    ...group,
    lastCompleteSync: null,
    items: group.items.map((entry) => ({ ...entry, lastCompleteSync: null })),
  });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test('five rows with pending first on their day', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const rows = recentCard(page).getByRole('listitem');
    await expect(rows).toHaveCount(5);
    // The answer's order: both pending entries count on today, so they stand before every booking.
    await expect(rows.locator('[data-slot="item-title"]')).toHaveText([
      'Testshop Online',
      'No description',
      'Testmarkt Filiale 12',
      'Transfer from Alpha Savings Account',
      'Rent December',
    ]);
    // A no-break space keeps each dot with the part before it.
    await expect(rows.locator('[data-slot="item-description"]')).toHaveText([
      /^14 Dec\u00a0· /,
      /^12 Dec\u00a0· /,
      /^12 Dec\u00a0· /,
      /^11 Dec\u00a0· /,
      /^10 Dec\u00a0· /,
    ]);
    for (const [index, pending] of [true, true, false, false, false].entries()) {
      await expect(rows.nth(index).getByText('Pending', { exact: true })).toHaveCount(pending ? 1 : 0);
    }
  });

  test('a row reads day, account and category', async ({ page }) => {
    const [first, second, groceries, transfer, rent] = fixtureTransactions.transactions;
    if (first === undefined || second === undefined || groceries === undefined || transfer === undefined || rent === undefined)
      throw new Error('The fixture lists five entries.');
    // A booking of another owned account in another currency keeps its own account and currency.
    const joint = { id: 'c4d5e6f7-8a9b-4c0d-9e2f-3a4b5c6d7e8f', displayName: 'Alpha Joint Account' };
    const travel = { ...groceries, account: joint, currency: 'CHF' };
    await mockApi(page, {
      'GET /api/transactions': () => ok({ ...fixtureTransactions, transactions: [first, second, travel, transfer, rent] }),
    });
    await page.goto('/');

    const rows = recentCard(page).getByRole('listitem');
    const meta = (index: number) => rows.nth(index).locator('[data-slot="item-description"]');
    // Pending entries cannot carry a category, so their line names none.
    await expect(meta(0)).toHaveText('14 Dec · Alpha Everyday Account');
    await expect(rows.nth(1).locator('[data-slot="item-title"]')).toHaveText('No description');
    await expect(rows.nth(1)).toContainText(euros('-1250'));
    await expect(meta(2)).toHaveText('12 Dec · Alpha Joint Account · Groceries');
    await expect(rows.nth(2)).toContainText(formatAmount('-6418', 'CHF', locale));
    // Transfer is named as the categories answer names it; a rising amount carries its plus sign.
    await expect(meta(3)).toHaveText('11 Dec · Alpha Everyday Account · Transfer');
    await expect(rows.nth(3)).toContainText(`+${euros('50000')}`);
    await expect(meta(4)).toHaveText('10 Dec · Alpha Everyday Account · No category');
    await expect(rows.nth(4)).toContainText(euros('-89000'));
  });

  test('the category count links to Categories', async ({ page }) => {
    let uncategorized = 7;
    await mockApi(page, { 'GET /api/transactions': () => ok({ ...fixtureTransactions, uncategorized }) });
    await page.goto('/');

    const card = recentCard(page);
    await expect(card.getByText('7 still need a category', { exact: true })).toBeVisible();
    await card.getByRole('link', { name: 'Categorize' }).click();
    await expect(page).toHaveURL(/\/categories$/);

    // Nothing left to categorise: neither the count nor the link.
    uncategorized = 0;
    await page.goto('/');
    await expect(card.getByRole('listitem')).toHaveCount(5);
    await expect(card.getByText(/still need a category/)).toHaveCount(0);
    await expect(card.getByRole('link', { name: 'Categorize' })).toHaveCount(0);
  });

  test('a failed read shows the error, and Try again reads again', async ({ page }) => {
    let failing = true;
    await mockApi(page, {
      'GET /api/transactions': () => (failing ? { status: 500, json: { error: 'internalError' } } : ok(fixtureTransactions)),
    });
    await page.goto('/');

    const card = recentCard(page);
    const failure = card.getByText('Recent transactions could not be loaded', { exact: true });
    // The read retries a server error twice before the card gives up.
    await expect(failure).toBeVisible({ timeout: 10_000 });
    await expect(card.getByRole('listitem')).toHaveCount(0);

    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card.getByRole('listitem')).toHaveCount(5);
    await expect(failure).toHaveCount(0);
  });

  test('no entries before any complete sync says Not synced yet.', async ({ page }) => {
    const [loginGroup, codeGroup] = fixtureOverview.banks;
    if (loginGroup === undefined || codeGroup === undefined) throw new Error('The fixture overview has two bank groups.');
    await mockApi(page, {
      'GET /api/overview': () => ok({ ...fixtureOverview, banks: [neverSynced(loginGroup), neverSynced(codeGroup)] }),
      'GET /api/transactions': () => ok(noTransactions),
    });
    await page.goto('/');

    const card = recentCard(page);
    await expect(card.getByText('Not synced yet.', { exact: true })).toBeVisible();
    await expect(card.getByText('No transactions yet.')).toHaveCount(0);
  });

  test('no entries after a sync says No transactions yet.', async ({ page }) => {
    await mockApi(page, { 'GET /api/transactions': () => ok(noTransactions) });
    await page.goto('/');

    const card = recentCard(page);
    await expect(card.getByText('No transactions yet.', { exact: true })).toBeVisible();
    await expect(card.getByText('Not synced yet.')).toHaveCount(0);
  });

  test('only view-only shares hide the card', async ({ page }) => {
    // A manual account has no bookings either: only an owned bank account shows the card.
    const transactions = countedTransactions();
    await mockApi(page, {
      'GET /api/bank-logins': () => ok({ logins: [] }),
      'GET /api/overview': () => ok({ ...fixtureEmptyOverview, manual: [fixtureManualGroup], shared: [fixtureSharedGroup] }),
      'GET /api/transactions': transactions.handler,
    });
    await page.goto('/');

    await expect(netWorthHeading(page)).toBeVisible();
    await expect(loadingCards(page)).toHaveCount(0);
    await expect(recentCard(page)).toHaveCount(0);
    expect(transactions.reads()).toBe(0);
  });

  test('a stored layout without the card hides it and reads nothing for it', async ({ page }) => {
    const transactions = countedTransactions();
    await mockApi(page, {
      'GET /api/preferences/views/:page': () => ok(dashboardOptions({ layout: fixtureDashboardLayoutWithout('recentTransactions') })),
      'GET /api/transactions': transactions.handler,
    });
    await page.goto('/');

    await expect(netWorthHeading(page)).toBeVisible();
    await expect(loadingCards(page)).toHaveCount(0);
    await expect(recentCard(page)).toHaveCount(0);
    expect(transactions.reads()).toBe(0);
  });

  test('hide amounts masks the rows', async ({ page }) => {
    await mockApi(page, { 'GET /api/auth/me': hiddenAmountsMe });
    await page.goto('/');

    const card = recentCard(page);
    await expect(card.getByRole('listitem')).toHaveCount(5);
    await expect(card.getByText('••••', { exact: true })).toHaveCount(5);
    await expect(card).not.toContainText('€');
    await expect(card).not.toContainText('+');
    // The count is not an amount: it stays.
    await expect(card.getByText('7 still need a category', { exact: true })).toBeVisible();
  });
});

test.describe('coming up', () => {
  const comingUpCard = (page: Page) => main(page).getByRole('region', { name: 'Coming up' });
  const rows = (card: Locator) => card.getByRole('listitem');
  const [everydayItem] = fixtureLoginGroup().items;
  const [jointItem] = fixtureCodeGroup.items;
  const everydayId = everydayItem?.id ?? '';
  const jointId = jointItem?.id ?? '';
  const viewedAccountId = fixtureSharedGroup.items[0]?.id ?? '';
  const month = (iso: string) => new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(new Date(iso));

  const entry = (day: string, kind: ForecastEntry['kind'], name: string, amountMinor: string, accountId: string | null): ForecastEntry => ({
    day,
    kind,
    name,
    amountMinor,
    accountId,
    sourceId: `0d1e2f3a-4b5c-4d6e-8f7a-${day.replaceAll('-', '').padStart(12, '0')}`,
  });

  /** Five entries in the API's order: payments, income, a transfer and a planned event, the last one next year. */
  const upcoming: Extract<ForecastUpcomingResponse, { status: 'ready' }> = {
    status: 'ready',
    currency: 'EUR',
    entries: [
      entry('2026-12-17', 'payment', 'Internet', '-3999', everydayId),
      entry('2026-12-27', 'income', 'Salary', '210000', everydayId),
      entry('2026-12-30', 'transfer', 'Savings plan', '-40000', jointId),
      entry('2026-12-31', 'planned', 'Car insurance', '-48000', null),
      entry('2027-01-01', 'payment', 'Rent', '-115000', everydayId),
    ],
    nextIncome: entry('2026-12-27', 'income', 'Salary', '210000', everydayId),
  };

  /** Answers `answer` and records the `accounts` of each upcoming request. */
  function upcomingReads(answer: () => MockReply = () => ok(upcoming)) {
    const requests: (string | undefined)[] = [];
    return {
      requests,
      handler: ({ query }: MockRequest): MockReply => {
        requests.push(query.accounts);
        return answer();
      },
    };
  }

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test('five rows read date, name, account and amount in the order the forecast answers', async ({ page }) => {
    const reads = upcomingReads();
    await mockApi(page, { 'GET /api/forecast/upcoming': reads.handler });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(card.getByText('From your monthly payments', { exact: true })).toBeVisible();
    await expect(rows(card)).toHaveCount(5);
    await expect(rows(card).locator('[data-slot="item-title"]')).toHaveText([
      'Internet',
      'Salary',
      'Savings plan',
      'Car insurance',
      'Rent',
    ]);
    // The cash account's name, or Planned for a planned event.
    await expect(rows(card).locator('[data-slot="item-description"]')).toHaveText([
      'Alpha Everyday Account',
      'Alpha Everyday Account',
      'Alpha Joint Account',
      'Planned',
      'Alpha Everyday Account',
    ]);
    const days = ['2026-12-17', '2026-12-27', '2026-12-30', '2026-12-31', '2027-01-01'];
    for (const [index, iso] of days.entries()) {
      const date = rows(card).nth(index).locator('time');
      await expect(date).toHaveAttribute('datetime', iso);
      await expect(date).toHaveText(`${month(iso)}${Number(iso.slice(8))}`);
    }
    for (const [index, minor] of ['-3999', '210000', '-40000', '-48000', '-115000'].entries()) {
      await expect(rows(card).nth(index).locator('[data-slot="item-actions"]')).toHaveText(signedEuros(minor));
    }
    // The default trend accounts are the owned checking accounts, so the card asks for both.
    expect(reads.requests.at(-1)?.split(',').sort()).toEqual([everydayId, jointId].sort());
  });

  test('the Forecast link opens the forecast', async ({ page }) => {
    await mockApi(page);
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(rows(card)).toHaveCount(5);
    await card.getByRole('link', { name: 'Forecast' }).click();
    await expect(page).toHaveURL(/\/forecast$/);
  });

  test('too little history says Not enough history yet', async ({ page }) => {
    await mockApi(page, { 'GET /api/forecast/upcoming': () => ok(fixtureNotEnoughHistory) });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(card.getByText('Not enough history yet', { exact: true })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Forecast' })).toBeVisible();
    await expect(rows(card)).toHaveCount(0);
  });

  test('no entries say Nothing expected', async ({ page }) => {
    await mockApi(page, { 'GET /api/forecast/upcoming': () => ok({ ...upcoming, entries: [], nextIncome: null }) });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(card.getByText('Nothing expected', { exact: true })).toBeVisible();
    await expect(rows(card)).toHaveCount(0);
    await expect(card.getByText('Not enough history yet')).toHaveCount(0);
  });

  test('a trend account the forecast cannot read says Not enough history yet and asks for nothing', async ({ page }) => {
    const reads = upcomingReads();
    await mockApi(page, {
      'GET /api/preferences/views/:page': () => ok(dashboardOptions({ trendAccounts: [everydayId, viewedAccountId] })),
      'GET /api/forecast/upcoming': reads.handler,
    });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(card.getByText('Not enough history yet', { exact: true })).toBeVisible();
    await expect(rows(card)).toHaveCount(0);
    expect(reads.requests).toEqual([]);
  });

  test('default trend accounts in two currencies say Not enough history yet and ask for nothing', async ({ page }) => {
    const reads = upcomingReads();
    const dollars: OverviewResponse = {
      ...fixtureOverview,
      banks: [
        fixtureLoginGroup(),
        { ...fixtureCodeGroup, items: fixtureCodeGroup.items.map((item) => (item.id === jointId ? { ...item, currency: 'USD' } : item)) },
      ],
    };
    await mockApi(page, { 'GET /api/overview': () => ok(dollars), 'GET /api/forecast/upcoming': reads.handler });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(card.getByText('Not enough history yet', { exact: true })).toBeVisible();
    await expect(rows(card)).toHaveCount(0);
    expect(reads.requests).toEqual([]);
  });

  test('a failed read shows the error, and Try again reads again', async ({ page }) => {
    let failing = true;
    await mockApi(page, {
      'GET /api/forecast/upcoming': () => (failing ? { status: 500, json: { error: 'internalError' } } : ok(upcoming)),
    });
    await page.goto('/');

    const card = comingUpCard(page);
    const failure = card.getByText('Coming up could not be loaded', { exact: true });
    // The read retries a server error twice before the card gives up.
    await expect(failure).toBeVisible({ timeout: 10_000 });
    await expect(rows(card)).toHaveCount(0);

    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(rows(card)).toHaveCount(5);
    await expect(failure).toHaveCount(0);
  });

  test('a stored layout without Coming up hides the card and keeps Recent transactions', async ({ page }) => {
    await mockApi(page, {
      'GET /api/preferences/views/:page': () => ok(dashboardOptions({ layout: fixtureDashboardLayoutWithout('comingUp') })),
    });
    await page.goto('/');

    await expect(main(page).getByRole('region', { name: 'Recent transactions' })).toBeVisible();
    await expect(comingUpCard(page)).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Page settings' }).getByRole('switch', { name: 'Coming up' })).toHaveCount(0);
  });

  test('a long name stays inside the card on a phone', async ({ page }) => {
    const long = 'Yearly membership fee of the regional sports and leisure association';
    await mockApi(page, {
      'GET /api/forecast/upcoming': () =>
        ok({ ...upcoming, entries: upcoming.entries.map((item, index) => (index === 0 ? { ...item, name: long } : item)) }),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(rows(card)).toHaveCount(5);
    await expect(rows(card).first().locator('[data-slot="item-title"]')).toHaveText(long);
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('beside a taller bank list Coming up sits one card gap below Net worth', async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const trend = main(page).getByRole('region', { name: /^Cash balance in / });
    const netWorth = main(page).getByRole('region', { name: 'Net worth' });
    const banks = main(page).getByRole('region', { name: 'Banks and accounts' });
    const card = comingUpCard(page);
    await expect(rows(card)).toHaveCount(5);
    await expect(trend.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(netWorth.getByRole('img', { name: /^Net worth history/ })).toBeVisible();
    await expect(loadingCards(page)).toHaveCount(0);

    const edges = async (region: Locator) => {
      const box = await region.boundingBox();
      if (box === null) throw new Error('A dashboard card has no box.');
      return { top: box.y, bottom: box.y + box.height };
    };
    const trendBox = await edges(trend);
    const netWorthBox = await edges(netWorth);
    const comingUpBox = await edges(card);
    // The fixture's bank list is taller than Net worth and Coming up together, so their column has height to spare.
    expect((await edges(banks)).bottom).toBeGreaterThan(comingUpBox.bottom);
    const trendGap = netWorthBox.top - trendBox.bottom;
    expect(trendGap).toBeGreaterThan(0);
    expect(Math.abs(comingUpBox.top - netWorthBox.bottom - trendGap)).toBeLessThan(1);
  });

  test('hide amounts masks the amounts', async ({ page }) => {
    await mockApi(page, { 'GET /api/auth/me': hiddenAmountsMe, 'GET /api/forecast/upcoming': () => ok(upcoming) });
    await page.goto('/');

    const card = comingUpCard(page);
    await expect(rows(card)).toHaveCount(5);
    await expect(card.getByText('••••', { exact: true })).toHaveCount(5);
    await expect(card).not.toContainText('€');
    await expect(card).not.toContainText('+');
  });
});
