import { expect, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import type { CardLayout } from '../src/lib/view-options';
import {
  fixtureCashBalance,
  fixtureFlatCashBalance,
  fixtureLoginGroup,
  fixtureMe,
  fixtureOverview,
  type OverviewResponse,
} from './support/fixtures';
import { fixtureDefaultLayouts, type MockApi, type MockReply, mockApi } from './support/mock-api';
import { storedViews } from './support/stored-views';

// The balances after pending entries against the mocked API: a muted line under
// the Cash balance, Net worth and Account card headlines, and a parenthesised
// figure after the balance in the account's row, each only while something is
// pending.

const now = new Date('2026-12-14T10:00:00+01:00');
const month = '2026-12';
const locale = 'en-DE';
const pendingMinor = -6000n;

const group = fixtureLoginGroup();

/** The login group's first item: an account read at least once. */
function readAccount() {
  const [item] = group.items;
  if (item?.kind !== 'account' || item.balance === null) throw new Error('The login group starts with a read account.');
  return { ...item, balance: item.balance };
}

const everyday = readAccount();
const [eurTotal] = fixtureOverview.netWorth.totals;
if (eurTotal === undefined) throw new Error('The overview has a EUR total.');
const cashNow = fixtureCashBalance(month, '2026-12-14').current;
if (cashNow === null) throw new Error('The cash balance has a current figure.');

const eur = (minor: bigint) => ({ amountMinor: minor.toString(), currency: 'EUR' });
const shown = (minor: bigint) => formatAmount(minor.toString(), 'EUR', locale);
const accountAfter = BigInt(everyday.balance.amountMinor) + pendingMinor;
const totalAfter = BigInt(eurTotal.total.amountMinor) + pendingMinor;
const cashAfter = BigInt(cashNow.amountMinor) + pendingMinor;

/** The overview with one pending payment on the everyday account. */
const pendingOverview: OverviewResponse = {
  ...fixtureOverview,
  banks: fixtureOverview.banks.map((bank, index) =>
    index === 0
      ? { ...group, items: group.items.map((item) => (item.id === everyday.id ? { ...everyday, afterPending: eur(accountAfter) } : item)) }
      : bank,
  ),
  netWorth: {
    ...fixtureOverview.netWorth,
    totals: [{ ...eurTotal, afterPending: eur(totalAfter) }, ...fixtureOverview.netWorth.totals.slice(1)],
  },
};

/** The default dashboard with an Account card for the everyday account on top. */
function withAccountCard(): CardLayout {
  const { cards, narrow } = fixtureDefaultLayouts.dashboard;
  return {
    cards: [
      { id: 'account-1', type: 'account', x: 0, y: 0, w: 5, step: 1, account: everyday.id },
      ...cards.map((card) => ({ ...card, y: card.y + 1 })),
    ],
    narrow: ['account-1', ...narrow],
  };
}

const ok = (json: unknown): MockReply => ({ status: 200, json });

/** Reads with a pending payment: the overview's account and total, and the trend's current figure in every month. */
const pendingReads: MockApi = {
  'GET /api/overview': () => ok(pendingOverview),
  'GET /api/cash-balance': (request) => {
    const asked = request.query.month ?? month;
    if (request.query.accounts !== undefined) return ok(fixtureFlatCashBalance(asked, everyday.balance.amountMinor));
    const cash = fixtureCashBalance(asked, '2026-12-14');
    return ok({ ...cash, current: { ...cashNow, afterPendingMinor: cashAfter.toString() } });
  },
};

const main = (page: Page) => page.getByRole('main');
const region = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true });
const trendCard = (page: Page, name = 'December 2026') => region(page, `Cash balance in ${name}`);
const accountRow = (page: Page) => region(page, 'Banks and accounts').getByRole('listitem', { name: everyday.displayName, exact: true });

async function openDashboard(page: Page, overrides: MockApi, width = 1440) {
  await page.clock.setFixedTime(now);
  await mockApi(page, { ...storedViews({ dashboard: withAccountCard() }), ...overrides });
  await page.setViewportSize({ width, height: 1600 });
  await page.goto('/');
  await expect(region(page, 'Net worth')).toBeVisible();
  await expect(region(page, everyday.displayName).getByRole('listitem').first()).toBeVisible();
}

test('with a pending payment the cash balance, net worth and Account card show the balance after pending, and the row shows it in parentheses', async ({
  page,
}) => {
  await openDashboard(page, pendingReads);
  await expect(trendCard(page).getByText(`${shown(cashAfter)} after pending`, { exact: true })).toBeVisible();
  await expect(region(page, 'Net worth').getByText(`${shown(totalAfter)} after pending`, { exact: true })).toBeVisible();
  await expect(region(page, everyday.displayName).getByText(`${shown(accountAfter)} after pending`, { exact: true })).toBeVisible();
  const row = accountRow(page);
  await expect(row.getByText(`(${shown(accountAfter)})`, { exact: true })).toBeVisible();
  await expect(row.getByText(`${shown(accountAfter)} after pending`)).toBeAttached();
  // Only the everyday account has something pending.
  await expect(main(page).getByText(/after pending/)).toHaveCount(4);
});

test('without pending entries no figure after pending appears', async ({ page }) => {
  await openDashboard(page, {});
  await expect(trendCard(page).getByText(/^Since /)).toBeVisible();
  await expect(main(page).getByText(/after pending/)).toHaveCount(0);
  await expect(accountRow(page).getByText(/\(/)).toHaveCount(0);
});

test('a past month on the Cash balance card leaves the figure after pending out', async ({ page }) => {
  await openDashboard(page, pendingReads);
  await expect(trendCard(page).getByText(/after pending/)).toHaveCount(1);
  await trendCard(page)
    .getByRole('button', { name: /^Previous month/ })
    .click();
  const november = trendCard(page, 'November 2026');
  await expect(november.getByText(/^Over /)).toBeVisible();
  await expect(november.getByText(/after pending/)).toHaveCount(0);
});

test('with amounts hidden every figure after pending is masked', async ({ page }) => {
  await openDashboard(page, {
    ...pendingReads,
    'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
  });
  await expect(main(page).getByText('•••• after pending')).toHaveCount(4);
  await expect(accountRow(page).getByText('(••••)', { exact: true })).toBeVisible();
  for (const minor of [cashAfter, totalAfter, accountAfter]) await expect(main(page).getByText(shown(minor))).toHaveCount(0);
});

test('at 390 px the lines and the row fit without horizontal overflow', async ({ page }) => {
  await openDashboard(page, pendingReads, 390);
  await expect(accountRow(page).getByText(`(${shown(accountAfter)})`, { exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});
