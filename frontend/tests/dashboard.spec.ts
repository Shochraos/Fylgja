import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import {
  type CashBalanceResponse,
  fixtureCashBalance,
  fixtureCodeGroup,
  fixtureEmptyCashBalance,
  fixtureEmptyOverview,
  fixtureFlatCashBalance,
  fixtureLogin,
  fixtureMe,
  fixtureOverview,
  type OverviewResponse,
  type ViewOptionsResponse,
} from './support/fixtures';
import { type MockReply, type MockRequest, mockApi } from './support/mock-api';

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

test.describe('month trend', () => {
  // Tuesday 15 December 2026, 11:00 in Berlin.
  const now = new Date('2026-12-15T10:00:00Z');
  const today = '2026-12-15';
  const locale = 'en-DE';
  const euros = (minor: string) => formatAmount(minor, 'EUR', locale);
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(iso));

  const trendCard = (page: Page) => main(page).getByRole('region', { name: /^Cash balance in / });
  const chart = (card: Locator) => card.getByRole('img', { name: /^Cash balance in / });
  const previousMonth = (card: Locator) => card.getByRole('button', { name: /^Previous month/ });
  const nextMonth = (card: Locator) => card.getByRole('button', { name: /^Next month/ });

  const dashboardOptions = (changes: Partial<ViewOptionsResponse['options']> = {}): ViewOptionsResponse => ({
    options: {
      panelOpen: true,
      trendAccounts: null,
      compareLastMonth: true,
      shadeWeekends: true,
      countInvestments: true,
      subtractCreditCards: true,
      history: '12m',
      sections: { recentTransactions: true },
      ...changes,
    },
  });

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

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(now);
  });

  test("the trend shows today's balance and two figures", async ({ page }) => {
    await mockApi(page, { 'GET /api/cash-balance': cashBalance().handler });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.getByRole('heading', { name: 'Cash balance in December 2026' })).toBeAttached();
    await expect(card.getByText(euros('134750'), { exact: true })).toBeVisible();
    await expect(card.locator('dt')).toHaveText(['Since 1 Dec', `Versus ${day('2026-11-15')}`]);
    // Today's balance against the end of November, then against 15 November.
    await expect(card.locator('dd').first()).toHaveText(euros('-272750'));
    await expect(card.locator('dd').last()).toHaveText(euros('0'));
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
    await expect(card.getByText(euros('407500'), { exact: true })).toBeVisible();
    expect(cash.months).toContain('2026-11');
    await expect(card.locator('dt')).toHaveText(['Over November']);
    await expect(card.locator('dd')).toHaveText([`+${euros('5630')}`]);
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
    await expect(card.getByText(`Synced through ${day('2026-12-10')}.`)).toBeVisible();
    await expect(card.getByText(`as of ${day('2026-12-10')}`)).toBeVisible();
    await expect(card.getByText(euros('150500'), { exact: true })).toBeVisible();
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
      `Cash balance in December 2026: ${euros('134750')} on ${day(today)}, down ${euros('272750')} since 1 Dec.`,
    );
  });

  test('compare and weekend switches change the chart', async ({ page }) => {
    let options = dashboardOptions();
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

    options = dashboardOptions({ compareLastMonth: false, shadeWeekends: false });
    await page.reload();
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.locator('[data-series="previous"]')).toHaveCount(0);
    await expect(card.locator('[data-marker="weekend"]')).toHaveCount(0);
  });

  test('hide amounts masks the trend', async ({ page }) => {
    await mockApi(page, {
      'GET /api/cash-balance': cashBalance().handler,
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
    });
    await page.goto('/');

    const card = trendCard(page);
    await expect(card.locator('[data-series="balance"]').first()).toBeAttached();
    await expect(card.getByText('••••', { exact: true })).toHaveCount(3);
    const name = (await chart(card).getAttribute('aria-label')) ?? '';
    expect(name).toBe(`Cash balance in December 2026 on ${day(today)}, down since 1 Dec.`);
    // No axis value, and a tooltip without amounts.
    await chart(card).hover();
    expect((await card.locator('svg text').allTextContents()).filter((text) => /\d/.test(text))).toEqual([]);
    await expect(card).not.toContainText('€');
  });
});
