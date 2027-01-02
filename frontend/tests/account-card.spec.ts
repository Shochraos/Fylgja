import { expect, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import type { CardLayout } from '../src/lib/view-options';
import {
  fixtureBookingAccounts,
  fixtureCashBalance,
  fixtureEmptyCashBalance,
  fixtureFlatCashBalance,
  fixtureLoginGroup,
  fixtureMe,
  fixtureOverview,
  fixtureTransactions,
  type OverviewBankGroup,
  type OverviewResponse,
  type TransactionEntry,
  type TransactionsResponse,
} from './support/fixtures';
import { laidOut } from './support/laid-out';
import { fixtureDefaultLayouts, type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';
import { cardOf, overlapping, sentLayout, storedViews, viewWrites } from './support/stored-views';

// The dashboard's Account card against the mocked API: one owned bank account
// with the overview's balance, this month's balance line and its newest
// entries; added through Add card's account picker, switched by Change
// account, and its size setting how many entries it asks for.

const now = new Date('2026-12-14T10:00:00+01:00');
const month = '2026-12';

const [everyday, savings, joint] = fixtureBookingAccounts;
if (everyday === undefined || savings === undefined || joint === undefined) throw new Error('The fixture lists three booking accounts.');

const main = (page: Page) => page.getByRole('main');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const toolbar = (page: Page) => main(page).getByRole('region', { name: 'Editing layout' });
const liveRegion = (page: Page) => toolbar(page).getByRole('status');
const accountRegion = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true });
const optionsButton = (page: Page, name: string) => main(page).getByRole('button', { name: `${name} options`, exact: true });
/** A grid card by its id; in edit mode its content is inert, so it is found by markup rather than by role. */
const gridCard = (page: Page, id: string) => main(page).locator(`[data-card-id="${id}"]`);
/** The entry rows of a grid card, by markup: the chart's day ruler is a list too. */
const entryRows = (page: Page, id: string) => gridCard(page, id).locator('li[aria-labelledby]');

/** An Account card for `account` at the top of the default dashboard. */
function layoutWith(...cards: { readonly account: string; readonly step?: number; readonly h?: number }[]): CardLayout {
  const added = cards.map((card, index) => ({
    id: `account-${index + 1}`,
    type: 'account' as const,
    x: index % 2 === 0 ? 0 : 5,
    y: Math.floor(index / 2),
    w: 5,
    step: 1,
    ...card,
  }));
  const rows = Math.ceil(added.length / 2);
  const { cards: defaults, narrow } = fixtureDefaultLayouts.dashboard;
  return {
    cards: [...added, ...defaults.map((card) => ({ ...card, y: card.y + rows }))],
    narrow: [...added.map(({ id }) => id), ...narrow],
  };
}

/** `count` booked entries of `account`, newest first, one a day from 12 December back. */
function accountEntries(account: { readonly id: string; readonly displayName: string }, count: number): TransactionEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const day = `2026-12-${String(12 - (index % 12)).padStart(2, '0')}`;
    return {
      kind: 'booked',
      account,
      id: `${account.id.slice(0, 8)}-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      bookingDate: day,
      valueDate: day,
      amountMinor: String(-1000 - index),
      currency: 'EUR',
      description: `${account.displayName} entry ${index + 1}`,
      counterparty: null,
      bankReference: null,
      categoryId: null,
      categorySource: null,
      suggestedCategoryId: null,
      goal: null,
    };
  });
}

const ok = (json: unknown): MockReply => ({ status: 200, json });

interface AccountReads {
  readonly handlers: MockApi;
  /** Every `GET /api/transactions` and `GET /api/cash-balance` that named accounts, in order. */
  readonly requests: MockRequest[];
}

/**
 * The per-account reads: each owned account lists twelve entries, of which the read answers `limit`, and has a flat
 * balance this month that differs from the overview's, so a card that took its balance from this read shows.
 * Without `accounts` they answer the dashboard's own reads.
 */
function accountReads(entries: (id: string) => TransactionEntry[] = (id) => byId(id)): AccountReads {
  const requests: MockRequest[] = [];
  return {
    requests,
    handlers: {
      'GET /api/transactions': (request) => {
        if (request.query.accounts === undefined) return ok(fixtureTransactions);
        requests.push(request);
        const listed = entries(request.query.accounts).slice(0, Number(request.query.limit ?? '10'));
        return ok({
          transactions: listed,
          uncategorized: 0,
          counts: { all: listed.length, uncategorized: listed.length, automatic: 0, pending: 0 },
        } satisfies TransactionsResponse);
      },
      'GET /api/cash-balance': (request) => {
        const asked = request.query.month ?? month;
        if (request.query.accounts === undefined) return ok(fixtureCashBalance(asked));
        requests.push(request);
        return ok(fixtureFlatCashBalance(asked, '777700'));
      },
    },
  };
}

function byId(id: string): TransactionEntry[] {
  const account = fixtureBookingAccounts.find((item) => item.id === id);
  return account === undefined ? [] : accountEntries(account, 12);
}

const transactionReads = (reads: AccountReads) => reads.requests.filter(({ path }) => path === '/api/transactions');

async function openDashboard(page: Page, overrides: MockApi = {}, width = 1440) {
  await page.clock.setFixedTime(now);
  const api = await mockApi(page, overrides);
  await page.setViewportSize({ width, height: 1600 });
  await page.goto('/');
  await expect(main(page).getByRole('region', { name: 'Net worth' })).toBeVisible();
  return api;
}

async function startEditing(page: Page) {
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(toolbar(page)).toBeVisible();
}

test('Add card adds an Account card for a chosen owned account, which shows its balance, month line and ten entries', async ({ page }) => {
  const reads = accountReads();
  const api = await openDashboard(page, { ...storedViews(), ...reads.handlers });
  await startEditing(page);
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: 'Account', exact: true }).click();

  const picker = page.getByRole('dialog', { name: 'Choose an account' });
  await expect(picker.getByRole('radio')).toHaveCount(3);
  for (const name of ['Alpha Everyday Account', 'Alpha Savings Account', 'Alpha Joint Account']) {
    await expect(picker.getByRole('radio', { name })).toBeVisible();
  }
  // The viewed holiday account and the manual accounts have no reads the card could show.
  for (const name of ['Beta Holiday Account', 'Alpha Broker', 'Alpha Savings Box']) {
    await expect(picker.getByRole('radio', { name })).toHaveCount(0);
  }
  await picker.getByRole('radio', { name: 'Alpha Everyday Account' }).check();
  await picker.getByRole('button', { name: 'Add', exact: true }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(liveRegion(page)).toHaveText('Alpha Everyday Account added.');
  await toolbar(page).getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(cardOf(layout, 'account-1')).toEqual({ id: 'account-1', type: 'account', account: everyday.id, x: 0, y: 0, w: 5, step: 1, h: 21 });
  expect(layout?.narrow[0]).toBe('account-1');
  expect(overlapping(layout)).toBe(false);

  const card = accountRegion(page, 'Alpha Everyday Account');
  await expect(card.getByRole('heading', { level: 2, name: 'Alpha Everyday Account' })).toBeVisible();
  // The overview's balance of the account, as the banks card shows it, not the balance read's.
  await expect(card.getByText('€1,284.50', { exact: true })).toBeVisible();
  await expect(main(page).getByRole('region', { name: 'Banks and accounts' }).getByText('€1,284.50', { exact: true })).toBeVisible();
  await expect(card.getByText('€7,777.00', { exact: true })).toHaveCount(0);
  await expect(card.getByRole('img', { name: /^Alpha Everyday Account in December 2026/ })).toBeVisible();
  await expect(card.getByRole('listitem')).toHaveCount(10);
  await expect(card.getByRole('listitem').first()).toContainText('Alpha Everyday Account entry 1');
  await expect(card.getByRole('link', { name: 'All transactions' })).toHaveAttribute('href', '/categories');

  const transactions = transactionReads(reads).at(-1);
  expect(transactions?.query).toEqual({ accounts: everyday.id, limit: '10' });
  const balance = reads.requests.find(({ path }) => path === '/api/cash-balance');
  expect(balance?.query).toEqual({ accounts: everyday.id, month });
});

test('the picker leaves out accounts already on a card, and Add card leaves out Account once every account has one', async ({ page }) => {
  const reads = accountReads();
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: everyday.id }, { account: savings.id }) }),
    ...reads.handlers,
  });
  await expect(accountRegion(page, 'Alpha Savings Account')).toBeVisible();
  await startEditing(page);
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: 'Account', exact: true }).click();

  const picker = page.getByRole('dialog', { name: 'Choose an account' });
  await expect(picker.getByRole('radio')).toHaveCount(1);
  await expect(picker.getByRole('radio', { name: 'Alpha Joint Account' })).toBeVisible();
  await picker.getByRole('radio', { name: 'Alpha Joint Account' }).check();
  await picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(liveRegion(page)).toHaveText('Alpha Joint Account added.');

  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a card' });
  await expect(dialog.getByRole('button', { name: /^Net worth\s?On the page$/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^Account/ })).toHaveCount(0);
});

test('the size steps ask for 3, 5 and 10 entries, and a set height for 10', async ({ page }) => {
  for (const [size, count] of [
    [{ step: 0 }, 3],
    [{ step: 1 }, 5],
    [{ step: 2 }, 10],
    [{ step: 0, h: 12 }, 10],
  ] as const) {
    const reads = accountReads();
    await openDashboard(page, { ...storedViews({ dashboard: layoutWith({ account: everyday.id, ...size }) }), ...reads.handlers });
    await expect(accountRegion(page, 'Alpha Everyday Account').getByRole('listitem')).toHaveCount(count);
    expect(transactionReads(reads).map(({ query }) => query.limit)).toEqual([String(count)]);
  }
});

test('Change account switches the card to another owned account that no card shows', async ({ page }) => {
  const reads = accountReads();
  const api = await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: everyday.id }, { account: joint.id }) }),
    ...reads.handlers,
  });
  await expect(accountRegion(page, 'Alpha Everyday Account').getByRole('listitem')).toHaveCount(5);
  await startEditing(page);
  await optionsButton(page, 'Alpha Everyday Account').click();
  // Delete stands apart from Change account.
  await expect(page.getByRole('menu').locator('[role="separator"]:has(+ [role="menuitem"]:last-child)')).toHaveCount(1);
  await page.getByRole('menuitem', { name: 'Change account' }).click();

  const picker = page.getByRole('dialog', { name: 'Choose an account' });
  await expect(picker.getByRole('radio')).toHaveCount(1);
  await picker.getByRole('radio', { name: 'Alpha Savings Account' }).check();
  await picker.getByRole('button', { name: 'Show', exact: true }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(liveRegion(page)).toHaveText('Alpha Everyday Account changed to Alpha Savings Account.');
  await expect(optionsButton(page, 'Alpha Savings Account')).toBeFocused();
  await expect(gridCard(page, 'account-1').locator('h2')).toHaveText('Alpha Savings Account');
  await expect(entryRows(page, 'account-1').first()).toContainText('Alpha Savings Account entry 1');

  await toolbar(page).getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(cardOf(layout, 'account-1').account).toBe(savings.id);
  expect(cardOf(layout, 'account-2').account).toBe(joint.id);
});

test('the month line runs on at the current balance from the last read day through today', async ({ page }) => {
  const cash = fixtureCashBalance(month, '2026-12-11');
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: everyday.id }) }),
    ...accountReads().handlers,
    'GET /api/cash-balance': () => ok(cash),
  });
  const card = accountRegion(page, 'Alpha Everyday Account');
  const [cell, plot] = await laidOut(card.locator('li[aria-current="date"]'), card.getByRole('img'));
  for (const daysAgo of [3, 2, 1, 0]) {
    await page.mouse.move(cell.x - daysAgo * cell.width + cell.width / 4, plot.y + plot.height / 3);
    const tooltip = card.locator('.recharts-tooltip-wrapper');
    await expect(tooltip).toContainText(`${14 - daysAgo} Dec`);
    await expect(tooltip).toContainText(`Balance${formatAmount(cash.current?.amountMinor ?? '', 'EUR', 'en-DE')}`);
  }
});

test('with amounts hidden the balance is masked', async ({ page }) => {
  const reads = accountReads();
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: everyday.id }) }),
    ...reads.handlers,
    'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
  });
  const card = accountRegion(page, 'Alpha Everyday Account');
  await expect(card.getByRole('listitem')).toHaveCount(5);
  await expect(card.getByText('••••').first()).toBeVisible();
  await expect(card.getByText('€1,284.50')).toHaveCount(0);
});

test('a failed read shows the error, and Try again reads again', async ({ page }) => {
  const reads = accountReads();
  const list = reads.handlers['GET /api/transactions'];
  let failing = true;
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: everyday.id }) }),
    ...reads.handlers,
    'GET /api/transactions': (request) =>
      request.query.accounts !== undefined && failing ? { status: 500, json: { error: 'unexpectedError' } } : (list?.(request) ?? ok(null)),
  });
  const card = accountRegion(page, 'Alpha Everyday Account');
  await expect(card.getByRole('alert')).toContainText('Account could not be loaded');

  failing = false;
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(card.getByRole('listitem')).toHaveCount(5);
  await expect(card.getByRole('alert')).toHaveCount(0);
});

test('at 10 Account cards Add card no longer lists Account, while Change account still offers the free account', async ({ page }) => {
  const group = fixtureLoginGroup();
  const [first] = group.items;
  if (first?.kind !== 'account') throw new Error('The login group starts with an account.');
  // Eight more owned accounts, for eleven in all.
  const extra = Array.from({ length: 8 }, (_, index) => ({
    ...first,
    id: `e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a0${index + 1}`,
    displayName: `Alpha Extra Account ${index + 1}`,
  }));
  const banks: OverviewBankGroup[] = [{ ...group, items: [...group.items, ...extra] }, ...fixtureOverview.banks.slice(1)];
  const shown = [everyday.id, savings.id, ...extra.map(({ id }) => id)];
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith(...shown.map((account) => ({ account }))) }),
    ...accountReads().handlers,
    'GET /api/overview': () => ok({ ...fixtureOverview, banks } satisfies OverviewResponse),
  });
  await expect(gridCard(page, 'account-10')).toBeVisible();
  await startEditing(page);

  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a card' });
  await expect(dialog.getByRole('button', { name: /^Net worth\s?On the page$/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Account', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // The closing dialog gives the focus back a moment later, which would close a menu opened before that.
  await expect(toolbar(page).getByRole('button', { name: 'Add card' })).toBeFocused();

  await optionsButton(page, 'Alpha Everyday Account').click();
  await page.getByRole('menuitem', { name: 'Change account' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose an account' });
  await expect(picker.getByRole('radio')).toHaveCount(1);
  await expect(picker.getByRole('radio', { name: 'Alpha Joint Account' })).toBeVisible();
});

test('an account that goes away while the menu of its card is open leaves the focus on the toolbar', async ({ page }) => {
  const group = fixtureLoginGroup();
  const without = [{ ...group, items: group.items.filter(({ id }) => id !== everyday.id) }, ...fixtureOverview.banks.slice(1)];
  let gone = false;
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: everyday.id }) }),
    ...accountReads().handlers,
    'GET /api/overview': () => ok(gone ? ({ ...fixtureOverview, banks: without } satisfies OverviewResponse) : fixtureOverview),
  });
  await expect(gridCard(page, 'account-1')).toBeVisible();
  await startEditing(page);
  await optionsButton(page, 'Alpha Everyday Account').click();
  await expect(page.getByRole('menu')).toBeVisible();

  // The page reads the overview again when its window comes back to the front.
  gone = true;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(gridCard(page, 'account-1')).toHaveCount(0);
  await expect(toolbar(page).getByRole('button', { name: 'Add card' })).toBeFocused();
});

test('an account not synced yet says so, and a synced one without entries has none yet', async ({ page }) => {
  const group = fixtureLoginGroup();
  const [first] = group.items;
  if (first?.kind !== 'account') throw new Error('The login group starts with an account.');
  const freshId = 'e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b';
  const fresh = {
    ...first,
    id: freshId,
    displayName: 'Alpha New Account',
    balance: null,
    monthChange: null,
    through: null,
    coveredFrom: null,
    lastCompleteSync: null,
  };
  const banks: OverviewBankGroup[] = [{ ...group, items: [...group.items, fresh] }, ...fixtureOverview.banks.slice(1)];
  const overview: OverviewResponse = { ...fixtureOverview, banks };
  const reads = accountReads(() => []);
  const balance = reads.handlers['GET /api/cash-balance'];
  await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: freshId }, { account: savings.id }) }),
    ...reads.handlers,
    'GET /api/overview': () => ok(overview),
    'GET /api/cash-balance': (request) =>
      request.query.accounts === freshId ? ok(fixtureEmptyCashBalance(request.query.month ?? month)) : (balance?.(request) ?? ok(null)),
  });

  await expect(accountRegion(page, 'Alpha New Account').getByText('Not synced yet.', { exact: true })).toBeVisible();
  await expect(accountRegion(page, 'Alpha New Account').getByRole('img')).toHaveCount(0);
  await expect(accountRegion(page, 'Alpha Savings Account').getByText('No transactions yet.', { exact: true })).toBeVisible();
});

test('a stored Account card whose account left the overview shows nothing, and Done drops it', async ({ page }) => {
  const reads = accountReads();
  const gone = 'f0e1d2c3-b4a5-4697-8879-6a5b4c3d2e1f';
  const api = await openDashboard(page, {
    ...storedViews({ dashboard: layoutWith({ account: gone }, { account: everyday.id }) }),
    ...reads.handlers,
  });
  await expect(accountRegion(page, 'Alpha Everyday Account').getByRole('listitem')).toHaveCount(5);
  expect(reads.requests.some(({ query }) => query.accounts === gone)).toBe(false);

  await startEditing(page);
  // Done saves only after an edit.
  await optionsButton(page, 'Alpha Everyday Account').click();
  await page.getByRole('menuitem', { name: 'Taller' }).click();
  await expect(liveRegion(page)).toHaveText(/^Alpha Everyday Account is \d+ rows high\.$/);
  await toolbar(page).getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(layout?.cards.some((card) => card.account === gone)).toBe(false);
  expect(layout?.narrow).not.toContain('account-1');
  expect(overlapping(layout)).toBe(false);
});
