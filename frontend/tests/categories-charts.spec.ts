import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import { monthDays } from '../src/lib/spending-periods';
import {
  fixtureCategories,
  fixtureEmptyOverview,
  fixtureEntries,
  fixtureManualGroup,
  fixtureMe,
  fixtureOverview,
  fixtureSpendingTotals,
  type OverviewResponse,
  type SpendingResponse,
  type SpendingTotal,
  type ViewOptionsResponse,
} from './support/fixtures';
import { categoryApi, fixtureDefaultLayouts, type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The Categories page's spending charts against the mocked API on a pinned
// 18 Nov 2026: the headline and its period, the four views, the chart options,
// currencies, hidden amounts, sync coverage and the page's branches.

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');
const { locale } = fixtureMe.preferences;

const ok = (json: unknown): MockReply => ({ status: 200, json });

const euros = (minor: string | bigint) => formatAmount(String(minor), 'EUR', locale);
const signedEuros = (minor: bigint) => (minor > 0n ? `+${euros(minor)}` : euros(minor));
const dayMonth = (day: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
/** A period as the page names it: "1–18 November", as the locale writes a range. */
const rangeOf = (from: string, to: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).formatRange(
    new Date(`${from}T00:00:00Z`),
    new Date(`${to}T00:00:00Z`),
  );
/** A share in basis points as the legend shows it: one decimal. */
const percent = (basisPoints: number) =>
  new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(basisPoints / 10_000);
const shareOf = (minor: bigint, total: bigint) => Number((minor * 20_000n + total) / (total * 2n));

const categoryId = (name: string) => {
  const category = fixtureCategories.categories.find((item) => item.name === name);
  if (category === undefined) throw new Error(`No fixture category ${name}.`);
  return category.id;
};

/** What the spending mock answers for a period on the pinned day. */
const totalsOf = (from: string, to: string, pending = false) => fixtureSpendingTotals(fixtureEntries({ from, to }, today), { pending });
/** The spending of a period's totals: the positive EUR totals summed. */
const spentOf = (totals: readonly SpendingTotal[]) =>
  totals
    .filter(({ currency, spentMinor }) => currency === 'EUR' && BigInt(spentMinor) > 0n)
    .reduce((sum, { spentMinor }) => sum + BigInt(spentMinor), 0n);
const spentIn = (totals: readonly SpendingTotal[], id: string | null) =>
  BigInt(totals.find((total) => total.categoryId === id && !total.pending)?.spentMinor ?? '0');

const november = totalsOf('2026-11-01', '2026-11-30');
const novemberSpent = spentOf(november);
const novemberUncategorized = spentIn(november, null);

const main = (page: Page) => page.getByRole('main');
const chartsCard = (page: Page) => main(page).getByRole('region', { name: 'Where the money went' });
const tabPanel = (card: Locator, name: string) => card.getByRole('tabpanel', { name });
const legend = (card: Locator) => tabPanel(card, 'Share').getByRole('listitem');

const categoriesOptions = (changes: Partial<{ groupSmallShares: boolean; includePending: boolean }>): ViewOptionsResponse => ({
  options: { panelOpen: true, groupSmallShares: true, includePending: false, layout: null, ...changes },
  defaultLayout: fixtureDefaultLayouts.categories,
});

/** The card description that names the period's total: "€1,866.05 spent from 1–18 November". */
const spentLine = (card: Locator, amount: string, from: string, to: string) =>
  card.getByText(`${amount} spent from ${rangeOf(from, to)}`, { exact: true });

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

/** The spending route of a fresh category mock, with `change` applied to its answer for the request. */
function spendingWith(change: (totals: SpendingTotal[], request: MockRequest) => SpendingTotal[]) {
  const handler = categoryApi({ today }).handlers['GET /api/spending'];
  if (handler === undefined) throw new Error('The category mock answers GET /api/spending.');
  return async (request: MockRequest): Promise<MockReply> => {
    const reply = await handler(request);
    if (reply.status !== 200) return reply;
    const answer = reply.json as SpendingResponse;
    return ok({ ...answer, totals: change([...answer.totals], request) } satisfies SpendingResponse);
  };
}

const viewOptionsWith = (options: ViewOptionsResponse) => (request: MockRequest) =>
  request.params.page === 'categories' ? ok(options) : { status: 404, json: { error: 'notFound' } };

test.describe('spending charts', () => {
  test('the share view shows the headline, the period and a legend', async ({ page }) => {
    await openPage(page);
    const card = chartsCard(page);

    await expect(card.getByRole('heading', { name: 'Where the money went' })).toBeVisible();
    await expect(spentLine(card, euros(novemberSpent), '2026-11-01', today)).toBeVisible();
    // The donut names the total once more in its centre, as the mockup does.
    await expect(tabPanel(card, 'Share').getByText(euros(novemberSpent), { exact: true })).toBeVisible();
    // The button names the month short; the options name it in full.
    const shortMonth = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
      new Date('2026-11-01T00:00:00Z'),
    );
    await expect(card.getByRole('combobox', { name: 'Period' })).toHaveText(shortMonth);
    // Its name carries the period it shows.
    await expect(card.getByRole('combobox', { name: 'Period' })).toHaveAccessibleName(`Period: ${shortMonth}`);

    const items = legend(card);
    const uncategorized = items.filter({ hasText: 'Uncategorized' });
    await expect(uncategorized).toContainText(percent(shareOf(novemberUncategorized, novemberSpent)));
    await expect(uncategorized).toContainText(euros(novemberUncategorized));
    // Subscriptions stays under 3 % and joins Other (groupSmallShares is on by default).
    await expect(items.filter({ hasText: 'Other' })).toHaveCount(1);
    await expect(items.filter({ hasText: 'Subscriptions' })).toHaveCount(0);
    // Transfer is never spending.
    await expect(items.filter({ hasText: 'Transfer' })).toHaveCount(0);
  });

  test('each view names the largest category and the total', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    await openPage(page);
    const card = chartsCard(page);
    const total = euros(novemberSpent);

    const share = tabPanel(card, 'Share').getByRole('img').first();
    await expect(share).toHaveAttribute('aria-label', new RegExp(`Uncategorized.*${literal(total)}`));

    await card.getByRole('tab', { name: 'Ranking' }).click();
    const ranking = tabPanel(card, 'Ranking').getByRole('list').first();
    await expect(ranking).toHaveAttribute('aria-label', new RegExp(`Uncategorized.*${literal(total)}`));

    await card.getByRole('tab', { name: 'Over time' }).click();
    // Six months up to November; June to September start before the accounts' first read (16 Sep).
    const months = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
    const sixMonths = months.reduce((sum, month) => {
      const { from, to } = monthDays(month);
      return sum + spentOf(totalsOf(from, to));
    }, 0n);
    const time = tabPanel(card, 'Over time').getByRole('img').first();
    await expect(time).toHaveAttribute('aria-label', new RegExp(`Uncategorized.*${literal(euros(sixMonths))}`));
    // June to August hold no synced day, September only its later half (from 15 Sep).
    await expect(tabPanel(card, 'Over time').getByText('Not synced', { exact: true })).toHaveCount(3);
    await expect(tabPanel(card, 'Over time').getByText('Partly synced', { exact: true })).toHaveCount(1);

    await card.getByRole('tab', { name: 'Map' }).click();
    const map = tabPanel(card, 'Map').getByRole('img').first();
    await expect(map).toHaveAttribute('aria-label', new RegExp(`Uncategorized.*${literal(total)}`));
    await expect(tabPanel(card, 'Map').getByText('Uncategorized', { exact: true })).toBeVisible();
    // Every view draws under the page's CSP.
    expect(violations).toEqual([]);
  });

  test('the ranking compares with the same days of the month before', async ({ page }) => {
    // October 1 to 18: Housing higher, Groceries absent, Transport equal, Eating out and Uncategorized lower.
    const october: SpendingTotal[] = [
      { currency: 'EUR', categoryId: categoryId('Housing'), pending: false, spentMinor: '20000', count: 2 },
      {
        currency: 'EUR',
        categoryId: categoryId('Transport'),
        pending: false,
        spentMinor: String(spentIn(november, categoryId('Transport'))),
        count: 3,
      },
      { currency: 'EUR', categoryId: categoryId('Eating out'), pending: false, spentMinor: '5720', count: 3 },
      { currency: 'EUR', categoryId: null, pending: false, spentMinor: '94795', count: 4 },
    ];
    await openPage(page, {
      'GET /api/spending': spendingWith((totals, { query }) =>
        query.from === '2026-10-01' && query.to === '2026-10-18' ? october : totals,
      ),
    });
    const card = chartsCard(page);
    await card.getByRole('tab', { name: 'Ranking' }).click();
    const rows = tabPanel(card, 'Ranking').getByRole('listitem');

    await expect(rows.first()).toContainText('Uncategorized');
    await expect(rows.filter({ hasText: 'Groceries' })).toContainText('new');
    await expect(rows.filter({ hasText: 'Transport' })).toContainText('no change');
    const housing = rows.filter({ hasText: 'Housing' });
    await expect(housing).toContainText(signedEuros(spentIn(november, categoryId('Housing')) - 20000n));
    await expect(housing.locator('svg.lucide-arrow-down-right')).toBeVisible();
    const eatingOut = rows.filter({ hasText: 'Eating out' });
    await expect(eatingOut).toContainText(signedEuros(spentIn(november, categoryId('Eating out')) - 5720n));
    await expect(eatingOut.locator('svg.lucide-arrow-up-right')).toBeVisible();
  });

  test('a category with more refunds than purchases is income, never a slice', async ({ page }) => {
    const eatingOut = categoryId('Eating out');
    await openPage(page, {
      'GET /api/spending': spendingWith((totals) =>
        totals.map((total) => (total.categoryId === eatingOut ? { ...total, spentMinor: '-5000' } : total)),
      ),
    });
    const card = chartsCard(page);
    const spent = novemberSpent - spentIn(november, eatingOut);

    await expect(spentLine(card, euros(spent), '2026-11-01', today)).toBeVisible();
    await expect(legend(card).filter({ hasText: 'Uncategorized' })).toContainText(percent(shareOf(novemberUncategorized, spent)));
    await expect(legend(card).filter({ hasText: 'Eating out' })).toHaveCount(0);

    await card.getByRole('tab', { name: 'Ranking' }).click();
    const rows = tabPanel(card, 'Ranking').getByRole('listitem');
    // Income comes after the spending, with a plus sign.
    const income = rows.last();
    await expect(income).toContainText('Eating out');
    await expect(income.getByText(signedEuros(5000n), { exact: true })).toHaveClass(/text-positive/);
  });

  test('another period changes the label and the figures', async ({ page }) => {
    await openPage(page);
    const card = chartsCard(page);
    await expect(spentLine(card, euros(novemberSpent), '2026-11-01', today)).toBeVisible();

    await card.getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'October 2026' }).click();
    await expect(spentLine(card, euros(spentOf(totalsOf('2026-10-01', '2026-10-31'))), '2026-10-01', '2026-10-31')).toBeVisible();
  });

  test('a custom range takes at most 366 days', async ({ page }) => {
    await openPage(page);
    const card = chartsCard(page);
    await card.getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'Custom range' }).click();

    const range = page.getByRole('dialog', { name: 'Custom range' });
    await range.getByLabel('From').fill('2025-01-01');
    await range.getByLabel('To').fill(today);
    await range.getByRole('button', { name: 'Apply' }).click();
    await expect(range.getByText('Choose at most 366 days.', { exact: true })).toBeVisible();

    await range.getByLabel('From').fill('2026-11-05');
    await range.getByRole('button', { name: 'Apply' }).click();
    await expect(range).toHaveCount(0);
    await expect(spentLine(card, euros(spentOf(totalsOf('2026-11-05', today))), '2026-11-05', today)).toBeVisible();
  });

  test('a custom range refuses a start after the end and an empty day at the field', async ({ page }) => {
    await openPage(page);
    const card = chartsCard(page);
    await card.getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'Custom range' }).click();

    const range = page.getByRole('dialog', { name: 'Custom range' });
    const from = range.getByLabel('From');
    const to = range.getByLabel('To');
    await from.fill('2026-11-20');
    await to.fill('2026-11-10');
    await range.getByRole('button', { name: 'Apply' }).click();
    const order = range.getByText('Choose a start day before the end day.', { exact: true });
    await expect(order).toBeVisible();
    await expect(to).toHaveAttribute('aria-invalid', 'true');
    await expect(to).toHaveAccessibleDescription('Choose a start day before the end day.');
    await expect(range.getByText('Choose at most 366 days.', { exact: true })).toHaveCount(0);

    await from.fill('');
    await range.getByRole('button', { name: 'Apply' }).click();
    await expect(range.getByText('Choose both days.', { exact: true })).toBeVisible();
    await expect(from).toHaveAttribute('aria-invalid', 'true');
    await expect(order).toHaveCount(0);
    // Nothing was applied: the period stays November.
    await expect(spentLine(card, euros(novemberSpent), '2026-11-01', today)).toBeVisible();
  });

  test('the text alternatives name the largest slice even when it is Pending', async ({ page }) => {
    const pendingMinor = novemberSpent * 2n;
    await openPage(page, {
      'GET /api/preferences/views/:page': viewOptionsWith(categoriesOptions({ includePending: true })),
      'GET /api/spending': spendingWith((totals, request) =>
        request.query.from === '2026-11-01' && request.query.pending === 'true'
          ? [
              ...totals.filter((total) => !total.pending),
              { currency: 'EUR', categoryId: null, pending: true, spentMinor: pendingMinor.toString(), count: 1 },
            ]
          : totals,
      ),
    });
    const card = chartsCard(page);
    const total = novemberSpent + pendingMinor;
    const largest = new RegExp(`: Pending is the largest at ${literal(percent(shareOf(pendingMinor, total)))}\\.`);
    await expect(legend(card).filter({ hasText: 'Pending' })).toContainText(euros(pendingMinor));
    await expect(tabPanel(card, 'Share').getByRole('img').first()).toHaveAttribute('aria-label', largest);

    await card.getByRole('tab', { name: 'Ranking' }).click();
    await expect(tabPanel(card, 'Ranking').getByRole('list').first()).toHaveAttribute(
      'aria-label',
      new RegExp(`largest first: Pending at ${literal(euros(pendingMinor))}\\.`),
    );

    await card.getByRole('tab', { name: 'Map' }).click();
    await expect(tabPanel(card, 'Map').getByRole('img').first()).toHaveAttribute('aria-label', largest);
  });

  test('a period with only income keeps Ranking and says nothing was spent', async ({ page }) => {
    const groceries = categoryId('Groceries');
    await openPage(page, {
      'GET /api/spending': () =>
        ok({
          totals: [{ currency: 'EUR', categoryId: groceries, pending: false, spentMinor: '-5000', count: 1 }],
          uncategorizedIncome: [],
        } satisfies SpendingResponse),
    });
    const card = chartsCard(page);
    const nothing = `Nothing spent from ${rangeOf('2026-11-01', today)}`;
    // The card description and the Share panel's empty heading both say it.
    await expect(card.getByText(nothing, { exact: true })).toHaveCount(2);
    await expect(card.getByRole('tab', { name: 'Share' })).toBeVisible();
    await expect(tabPanel(card, 'Share').getByRole('heading', { name: nothing })).toBeVisible();

    await card.getByRole('tab', { name: 'Ranking' }).click();
    const income = tabPanel(card, 'Ranking').getByRole('listitem');
    await expect(income).toHaveCount(1);
    await expect(income).toContainText('Groceries');
    await expect(income.getByText(signedEuros(5000n), { exact: true })).toHaveClass(/text-positive/);

    await card.getByRole('tab', { name: 'Over time' }).click();
    await expect(tabPanel(card, 'Over time').getByRole('heading', { name: nothing })).toBeVisible();
    await card.getByRole('tab', { name: 'Map' }).click();
    await expect(tabPanel(card, 'Map').getByRole('heading', { name: nothing })).toBeVisible();
  });

  test('small shares stay apart when grouping is off', async ({ page }) => {
    await openPage(page, { 'GET /api/preferences/views/:page': viewOptionsWith(categoriesOptions({ groupSmallShares: false })) });
    const items = legend(chartsCard(page));
    await expect(items.filter({ hasText: 'Subscriptions' })).toHaveCount(1);
    await expect(items.filter({ hasText: 'Other' })).toHaveCount(0);
  });

  test('pending entries show as one Pending entry', async ({ page }) => {
    await openPage(page, { 'GET /api/preferences/views/:page': viewOptionsWith(categoriesOptions({ includePending: true })) });
    const card = chartsCard(page);
    const pending = spentOf(totalsOf('2026-11-01', '2026-11-30', true)) - novemberSpent;
    await expect(legend(card).filter({ hasText: 'Pending' })).toContainText(euros(pending));
    await expect(spentLine(card, euros(novemberSpent + pending), '2026-11-01', today)).toBeVisible();
  });

  test('two currencies offer a currency choice', async ({ page }) => {
    const usd: SpendingTotal = { currency: 'USD', categoryId: categoryId('Groceries'), pending: false, spentMinor: '5000', count: 1 };
    await openPage(page, { 'GET /api/spending': spendingWith((totals) => [...totals, usd]) });
    const card = chartsCard(page);
    const currency = card.getByRole('combobox', { name: 'Currency' });
    // The currency with the larger spending comes first.
    await expect(currency).toHaveText('EUR');
    await expect(currency).toHaveAccessibleName('Currency: EUR');
    await expect(spentLine(card, euros(novemberSpent), '2026-11-01', today)).toBeVisible();

    await currency.click();
    await page.getByRole('option', { name: 'USD' }).click();
    await expect(spentLine(card, formatAmount('5000', 'USD', locale), '2026-11-01', today)).toBeVisible();
    await expect(currency).toHaveAccessibleName('Currency: USD');
    await expect(legend(card)).toHaveCount(1);
  });

  test('one currency offers no currency choice', async ({ page }) => {
    await openPage(page);
    const card = chartsCard(page);
    await expect(card.getByRole('combobox', { name: 'Period' })).toBeVisible();
    await expect(card.getByRole('combobox', { name: 'Currency' })).toHaveCount(0);
  });

  test('hide amounts masks the total and the legend but keeps the shares', async ({ page }) => {
    await openPage(page, { 'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }) });
    const card = chartsCard(page);
    const uncategorized = legend(card).filter({ hasText: 'Uncategorized' });
    await expect(uncategorized).toContainText(percent(shareOf(novemberUncategorized, novemberSpent)));
    await expect(uncategorized).toContainText('••••');
    await expect(spentLine(card, '••••', '2026-11-01', today)).toBeVisible();
    await expect(tabPanel(card, 'Share').getByText('••••', { exact: true }).first()).toBeVisible();
    await expect(card).not.toContainText('€');
  });
});

test.describe('sync coverage', () => {
  const monthName = (month: string) =>
    new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));

  test('over time marks months without a synced day, partly synced months and synced months apart', async ({ page }) => {
    await openPage(page);
    const card = chartsCard(page);
    await card.getByRole('tab', { name: 'Over time' }).click();
    const panel = tabPanel(card, 'Over time');
    const segments = (month: string) => panel.locator(`[data-segment][data-month="${month}"]`);

    // October is synced throughout: solid segments and its total under its name.
    await expect(segments('2026-10').first()).toBeAttached();
    await expect(panel.locator('[data-segment][data-month="2026-10"][data-partial]')).toHaveCount(0);
    const { from, to } = monthDays('2026-10');
    // November spends the same lines to date, so both synced months read the same total.
    await expect(panel.getByText(euros(spentOf(totalsOf(from, to))), { exact: true })).toHaveCount(2);
    // September is synced from the 15th: every segment is an outline, and it says so.
    await expect(segments('2026-09').first()).toBeAttached();
    await expect(panel.locator('[data-segment][data-month="2026-09"]:not([data-partial])')).toHaveCount(0);
    await expect(panel.getByText('Partly synced', { exact: true })).toHaveCount(1);
    // June to August have no synced day: no column, only the note.
    for (const month of ['2026-06', '2026-07', '2026-08']) await expect(segments(month)).toHaveCount(0);
    await expect(panel.getByText('Not synced', { exact: true })).toHaveCount(3);
    await expect(panel.getByRole('img').first()).toHaveAttribute(
      'aria-label',
      new RegExp(`${monthName('2026-09')} is only partly synced\\.$`),
    );
  });

  test('the text alternative names every partly synced month', async ({ page }) => {
    await openPage(page, { 'GET /api/overview': () => ok(overviewCovering('2026-06-15', '2026-11-16')) });
    const card = chartsCard(page);
    await card.getByRole('tab', { name: 'Over time' }).click();
    const months = new Intl.ListFormat(locale, { type: 'conjunction' }).format([monthName('2026-06'), monthName('2026-11')]);
    await expect(tabPanel(card, 'Over time').getByRole('img').first()).toHaveAttribute(
      'aria-label',
      new RegExp(`${literal(months)} are only partly synced\\.$`),
    );
  });

  test('a period past the last sync says which days count', async ({ page }) => {
    await openPage(page, { 'GET /api/overview': () => ok(overviewCovering('2026-08-20', '2026-11-16')) });
    const card = chartsCard(page);
    await expect(spentLine(card, euros(novemberSpent), '2026-11-01', today)).toBeVisible();
    await expect(
      card.getByText(`Synced from ${dayMonth('2026-08-20')} to ${dayMonth('2026-11-16')}. Totals cover only those days.`, { exact: true }),
    ).toBeVisible();
  });

  test('nothing spent in a period past the last sync is not yet known', async ({ page }) => {
    await openPage(page, {
      'GET /api/overview': () => ok(overviewCovering('2026-08-20', '2026-11-16')),
      'GET /api/spending': () => ok({ totals: [], uncategorizedIncome: [] } satisfies SpendingResponse),
    });
    const card = chartsCard(page);
    await expect(card.getByText(`Bookings after ${dayMonth('2026-11-16')} are not synced yet`, { exact: true })).toBeVisible();
    await expect(card.getByText(/^Nothing spent/)).toHaveCount(0);
  });

  test('nothing spent in a synced period says so', async ({ page }) => {
    await openPage(page, { 'GET /api/spending': () => ok({ totals: [], uncategorizedIncome: [] } satisfies SpendingResponse) });
    const card = chartsCard(page);
    await expect(card.getByText(`Nothing spent from ${rangeOf('2026-11-01', today)}`, { exact: true })).toBeVisible();
    await expect(card.getByText(/Totals cover only those days/)).toHaveCount(0);
  });
});

test.describe('page branches', () => {
  test('no visible item shows the first run', async ({ page }) => {
    await openPage(page, { 'GET /api/overview': () => ok(fixtureEmptyOverview), 'GET /api/bank-logins': () => ok({ logins: [] }) });
    await expect(main(page).getByRole('heading', { name: 'No bank connected yet' })).toBeVisible();
    await expect(chartsCard(page)).toHaveCount(0);
    await main(page).getByRole('button', { name: 'Add bank' }).click();
    await expect(page.getByRole('dialog', { name: 'Add a bank' })).toBeVisible();
  });

  test('items without an own bank account point to the bank settings', async ({ page }) => {
    await openPage(page, {
      'GET /api/overview': () => ok({ ...fixtureEmptyOverview, manual: [fixtureManualGroup] } satisfies OverviewResponse),
    });
    const card = chartsCard(page);
    await expect(card.getByText('No bank accounts of your own', { exact: true })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Banks and sync' })).toHaveAttribute('href', '/settings/banks');
    await expect(card.getByRole('tab')).toHaveCount(0);
  });

  test('a failed read shows the error, and Try again reads again', async ({ page }) => {
    let failing = true;
    const spending = spendingWith((totals) => totals);
    await openPage(page, {
      'GET /api/spending': (request) => (failing ? { status: 500, json: { error: 'internalError' } } : spending(request)),
    });
    const card = chartsCard(page);
    const failure = card.getByText('Spending could not be loaded', { exact: true });
    // The read retries a server error twice before the card gives up.
    await expect(failure).toBeVisible({ timeout: 10_000 });

    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(spentLine(card, euros(novemberSpent), '2026-11-01', today)).toBeVisible();
    await expect(failure).toHaveCount(0);
  });
});

/** `text` as a literal inside a regular expression. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
