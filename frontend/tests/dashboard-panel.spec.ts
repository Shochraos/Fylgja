import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import type { DashboardViewOptions } from '../src/lib/view-options';
import {
  type CashBalanceResponse,
  fixtureCashBalance,
  fixtureCodeGroup,
  fixtureCreditCard,
  fixtureCreditCardOverview,
  fixtureEmptyCashBalance,
  fixtureLoginGroup,
  fixtureManualGroup,
  fixtureMe,
  fixtureOverview,
  fixtureSharedGroup,
  type OverviewResponse,
} from './support/fixtures';
import { fixtureDashboardLayoutWithout, fixtureDefaultLayouts, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The dashboard's page settings panel against the mocked API: every control
// saves the whole options object, saves reach the server in click order, a
// failed save rolls back, the trend's account list and Reset this page.

const ok = (json: unknown): MockReply => ({ status: 200, json });

const defaults: DashboardViewOptions = {
  panelOpen: true,
  trendAccounts: null,
  showProjection: true,
  showPreviousMonth: false,
  countInvestments: true,
  subtractCreditCards: true,
  history: '12m',
  layout: null,
};

/** A read answer of the dashboard's options beside its default layout. */
const answer = (options: DashboardViewOptions) => ok({ options, defaultLayout: fixtureDefaultLayouts.dashboard });

type OverviewItem = OverviewResponse['shared'][number]['items'][number];
type BankAccount = Extract<OverviewItem, { kind: 'account' }>;

const loginGroup = fixtureLoginGroup();
const accountsOf = (items: readonly OverviewItem[]) => items.filter((item): item is BankAccount => item.kind === 'account');
const [everyday, savings] = accountsOf(loginGroup.items) as [BankAccount, BankAccount];
const [joint] = accountsOf(fixtureCodeGroup.items) as [BankAccount];

/** A checking account in US dollars beside the fixture login's euro accounts. */
const dollars: BankAccount = {
  ...everyday,
  id: 'e7f8a9b0-1c2d-4e3f-8a4b-5c6d7e8f9a0b',
  displayName: 'Alpha Dollar Account',
  iban: 'DE44500105175407324931',
  currency: 'USD',
  balance: { amountMinor: '250000', currency: 'USD', observedAt: '2026-12-14T05:00:30.000Z' },
  monthChange: { amountMinor: '0', currency: 'USD' },
};

const twoCurrencyOverview: OverviewResponse = {
  ...fixtureOverview,
  banks: [{ ...loginGroup, items: [...loginGroup.items, dollars] }, fixtureCodeGroup],
};

/** The cash balance in the currency of the chosen accounts; no `accounts` answers `currency` for the default. */
function cashBalanceIn(defaultCurrency: string | null) {
  return ({ query }: MockRequest): MockReply => {
    const month = query.month ?? '2026-12';
    const chosen = query.accounts?.split(',');
    const currency = chosen === undefined ? defaultCurrency : chosen.includes(dollars.id) ? 'USD' : 'EUR';
    const answer: CashBalanceResponse =
      currency === null ? fixtureEmptyCashBalance(month, null) : { ...fixtureCashBalance(month), currency };
    return ok(answer);
  };
}

/** Answers the dashboard options the last write left, as the server does. */
function storedOptions(initial: DashboardViewOptions) {
  const store = { options: initial };
  return {
    store,
    handlers: {
      'GET /api/preferences/views/:page': () => answer(store.options),
      'PUT /api/preferences/views/:page': ({ body }: MockRequest) => {
        store.options = body as DashboardViewOptions;
        return ok({ options: store.options });
      },
    },
  };
}

const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const trendList = (page: Page) => panel(page).getByRole('group', { name: 'Accounts in the trend' });
const account = (page: Page, name: string) => trendList(page).getByRole('checkbox', { name, exact: true });
const toggle = (page: Page, name: string) => panel(page).getByRole('switch', { name, exact: true });
const history = (page: Page) => panel(page).getByRole('combobox', { name: /^History/ });
const resetButton = (page: Page) => panel(page).getByRole('button', { name: 'Reset this page' });
const bodies = (writes: readonly MockRequest[]) => writes.map(({ body }) => body);

async function openDashboard(page: Page) {
  await page.goto('/');
  await expect(account(page, everyday.displayName)).toBeVisible();
}

test('each control saves the whole options object', async ({ page }) => {
  const stored = storedOptions(defaults);
  const api = await mockApi(page, { ...stored.handlers, 'GET /api/overview': () => ok(fixtureCreditCardOverview) });
  await openDashboard(page);

  const expected: DashboardViewOptions[] = [];
  let current = defaults;
  async function step(change: Partial<DashboardViewOptions>, act: () => Promise<void>) {
    current = { ...current, ...change };
    expected.push(current);
    await act();
    await expect.poll(() => api.writes.length).toBe(expected.length);
  }

  await step({ trendAccounts: [everyday.id, savings.id, joint.id] }, () => account(page, savings.displayName).click());
  await step({ showPreviousMonth: true }, () => toggle(page, 'Compare with last month').click());
  await step({ showProjection: false }, () => toggle(page, 'Show projection').click());
  await step({ countInvestments: false }, () => toggle(page, 'Count investments').click());
  await step({ subtractCreditCards: false }, () => toggle(page, 'Subtract credit cards').click());
  await step({ history: '24m' }, async () => {
    await history(page).click();
    await page.getByRole('option', { name: 'Last 24 months' }).click();
  });

  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(expected.map(() => 'PUT /api/preferences/views/dashboard'));
  expect(bodies(api.writes)).toEqual(expected);
  await expect(history(page)).toHaveText('Last 24 months');
  // The layout decides which cards show; the panel has no section switches.
  await expect(panel(page).getByRole('region', { name: 'Sections' })).toHaveCount(0);
  await expect(toggle(page, 'Recent transactions')).toHaveCount(0);
  await expect(toggle(page, 'Coming up')).toHaveCount(0);
});

test('a panel switch saves the layout as read: null on a page never edited, a stored layout unchanged', async ({ page }) => {
  const stored = storedOptions(defaults);
  const api = await mockApi(page, stored.handlers);
  await openDashboard(page);

  await toggle(page, 'Show projection').click();
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => api.writes.length).toBe(2);
  expect(api.writes.map(({ body }) => (body as DashboardViewOptions).layout)).toEqual([null, null]);

  const layout = fixtureDashboardLayoutWithout('recentTransactions');
  stored.store.options = { ...defaults, panelOpen: false, layout };
  await page.reload();
  await expect(page.getByRole('main').getByRole('region', { name: 'Coming up' })).toBeVisible();
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(toggle(page, 'Show projection')).toBeChecked();
  await expect(page.getByRole('main').getByRole('region', { name: 'Recent transactions' })).toHaveCount(0);
  await toggle(page, 'Show projection').click();
  await expect.poll(() => api.writes.length).toBe(4);
  expect(bodies(api.writes.slice(2))).toEqual([
    { ...defaults, layout, panelOpen: true },
    { ...defaults, layout, showProjection: false },
  ]);
});

test('two quick changes reach the server in click order', async ({ page }) => {
  let calls = 0;
  let answered = 0;
  // How many saves had answered when each save reached the server.
  const answeredOnArrival: number[] = [];
  const api = await mockApi(page, {
    'PUT /api/preferences/views/:page': async ({ body }) => {
      calls += 1;
      answeredOnArrival.push(answered);
      // The first save answers late; the second must wait for it.
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 500));
      answered += 1;
      return ok({ options: body });
    },
  });
  await openDashboard(page);

  await toggle(page, 'Compare with last month').click();
  await toggle(page, 'Show projection').click();
  await expect.poll(() => answered, { timeout: 5000 }).toBe(2);

  expect(bodies(api.writes)).toEqual([
    { ...defaults, showPreviousMonth: true },
    { ...defaults, showPreviousMonth: true, showProjection: false },
  ]);
  expect(answeredOnArrival).toEqual([0, 1]);
  // Let the page handle the last answer, then read its state once.
  await page.waitForTimeout(300);
  expect(await toggle(page, 'Compare with last month').getAttribute('aria-checked')).toBe('true');
  expect(await toggle(page, 'Show projection').getAttribute('aria-checked')).toBe('false');
});

test('a failed save rolls back to the last confirmed options', async ({ page }) => {
  let calls = 0;
  let reads = 0;
  let refuseFirst = () => {};
  const refused = new Promise<void>((resolve) => {
    refuseFirst = resolve;
  });
  await mockApi(page, {
    // The server is gone after the first read: a reread of the options never answers.
    'GET /api/preferences/views/:page': async () => {
      reads += 1;
      if (reads > 1) await new Promise(() => {});
      return answer(defaults);
    },
    'PUT /api/preferences/views/:page': async () => {
      calls += 1;
      if (calls === 1) await refused;
      return { status: 500, json: { error: 'internalError' } };
    },
  });
  await openDashboard(page);

  await toggle(page, 'Compare with last month').click();
  await toggle(page, 'Show projection').click();
  await expect(toggle(page, 'Show projection')).not.toBeChecked();
  refuseFirst();
  await expect.poll(() => calls, { timeout: 5000 }).toBe(2);

  await expect(toggle(page, 'Compare with last month')).not.toBeChecked();
  await expect(toggle(page, 'Show projection')).toBeChecked();
});

test("the trend list shows the trend's currency only, and every account while it has none", async ({ page }) => {
  const euroAccounts = [everyday, savings, joint, ...accountsOf(fixtureSharedGroup.items)].map(({ displayName }) => displayName);

  // The trend is in euros: the dollar account is not offered.
  await mockApi(page, {
    'GET /api/overview': () => ok(twoCurrencyOverview),
    'GET /api/cash-balance': cashBalanceIn('EUR'),
  });
  await openDashboard(page);
  await expect(trendList(page).getByRole('checkbox')).toHaveCount(euroAccounts.length);
  for (const name of euroAccounts) await expect(account(page, name)).toBeVisible();
  await expect(account(page, dollars.displayName)).toHaveCount(0);
  // The default is the owned checking accounts; each row shows its balance.
  await expect(account(page, everyday.displayName)).toBeChecked();
  await expect(account(page, joint.displayName)).toBeChecked();
  await expect(account(page, savings.displayName)).not.toBeChecked();
  await expect(trendList(page)).toContainText(formatAmount(everyday.balance?.amountMinor ?? '', 'EUR', 'en-DE'));

  // No account in the trend yet: every bank account is offered, and the first one checked sets the currency.
  await page.unrouteAll();
  const stored = storedOptions(defaults);
  const api = await mockApi(page, {
    ...stored.handlers,
    'GET /api/overview': () => ok(twoCurrencyOverview),
    'GET /api/cash-balance': cashBalanceIn(null),
  });
  await openDashboard(page);
  await expect(trendList(page).getByRole('checkbox')).toHaveCount(euroAccounts.length + 1);
  await expect(trendList(page).getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(trendList(page)).toContainText(formatAmount('250000', 'USD', 'en-DE'));

  await account(page, dollars.displayName).click();
  await expect.poll(() => bodies(api.writes)).toEqual([{ ...defaults, trendAccounts: [dollars.id] }]);
  // The only account in dollars is in the trend, so the list has nothing left to choose.
  await expect(trendList(page)).toHaveCount(0);
});

test('default checking accounts in two currencies list every account, and one click recovers the trend', async ({ page }) => {
  const trendCard = page.getByRole('main').getByRole('region', { name: /^Cash balance in / });
  const failure = trendCard.getByText('Cash balance could not be loaded', { exact: true });
  const inCurrency = cashBalanceIn('EUR');
  const stored = storedOptions(defaults);
  // The default trend sums the owned checking accounts, here in EUR and USD: the API refuses it.
  const api = await mockApi(page, {
    ...stored.handlers,
    'GET /api/overview': () => ok(twoCurrencyOverview),
    'GET /api/cash-balance': (request) =>
      request.query.accounts === undefined ? { status: 400, json: { error: 'invalidRequest' } } : inCurrency(request),
  });
  await page.goto('/');
  await expect(failure).toBeVisible();

  // The trend has no currency: both currencies are offered, none checked.
  await expect(account(page, everyday.displayName)).toBeVisible();
  await expect(account(page, dollars.displayName)).toBeVisible();
  await expect(trendList(page).getByRole('checkbox', { checked: true })).toHaveCount(0);

  await account(page, dollars.displayName).click();
  await expect.poll(() => bodies(api.writes)).toEqual([{ ...defaults, trendAccounts: [dollars.id] }]);
  await expect(trendList(page)).toHaveCount(0);
  await expect(failure).toHaveCount(0);
  await expect(trendCard.getByRole('img', { name: /^Cash balance in / })).toBeVisible();
});

test('each net worth switch shows only to a user who owns an account it counts', async ({ page }) => {
  const investments = toggle(page, 'Count investments');
  const creditCards = toggle(page, 'Subtract credit cards');
  const [broker, savingsBox] = fixtureManualGroup.items;
  if (broker === undefined || savingsBox === undefined) throw new Error('The fixture manual bank has two accounts.');
  const depot = loginGroup.items.find((item) => item.kind === 'depot');
  if (depot === undefined) throw new Error('The fixture login has a depot.');
  const [sharedAccount] = fixtureSharedGroup.items;
  if (sharedAccount === undefined) throw new Error('The fixture share has an account.');
  const { sharedBy } = sharedAccount;
  const viewed = { role: 'viewer', sharedBy } as const;
  const plain: OverviewResponse = {
    ...fixtureOverview,
    banks: [{ ...loginGroup, items: [everyday, savings] }],
    manual: [{ ...fixtureManualGroup, items: [savingsBox] }],
  };
  const sharing = (...items: OverviewResponse['shared'][number]['items']): OverviewResponse => ({
    ...plain,
    shared: [{ ...fixtureSharedGroup, items }],
  });
  const manualCard = { ...savingsBox, accountKind: 'creditCard' } as const;

  let overview = plain;
  await mockApi(page, { 'GET /api/overview': () => ok(overview) });
  for (const { name, shown, offered } of [
    { name: 'neither kind', shown: plain, offered: [false, false] },
    {
      name: 'only viewed items',
      shown: sharing({ ...depot, ...viewed }, { ...broker, ...viewed }, { ...fixtureCreditCard, ...viewed }),
      offered: [false, false],
    },
    { name: 'a depot', shown: { ...plain, banks: [{ ...loginGroup, items: [everyday, depot] }] }, offered: [true, false] },
    { name: 'a manual securities account', shown: { ...plain, manual: [fixtureManualGroup] }, offered: [true, false] },
    {
      name: 'a credit card',
      shown: { ...plain, banks: [{ ...loginGroup, items: [everyday, fixtureCreditCard] }] },
      offered: [false, true],
    },
    { name: 'a manual credit card', shown: { ...plain, manual: [{ ...fixtureManualGroup, items: [manualCard] }] }, offered: [false, true] },
    {
      name: 'shared items the user owns',
      shown: sharing({ ...depot, sharedBy }, { ...fixtureCreditCard, sharedBy }),
      offered: [true, true],
    },
  ] satisfies { name: string; shown: OverviewResponse; offered: [boolean, boolean] }[]) {
    await test.step(name, async () => {
      overview = shown;
      await openDashboard(page);
      await expect(investments).toHaveCount(offered[0] ? 1 : 0);
      await expect(creditCards).toHaveCount(offered[1] ? 1 : 0);
    });
  }
});

test('the net worth switches wait for the overview, and a failed read of the changed option keeps them', async ({ page }) => {
  const stored = storedOptions(defaults);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockApi(page, {
    ...stored.handlers,
    'GET /api/overview': async ({ query }) => {
      await held;
      return query.investments === 'false' ? { status: 500, json: { error: 'internalError' } } : ok(fixtureCreditCardOverview);
    },
  });
  await page.goto('/');
  await expect(toggle(page, 'Show projection')).toBeVisible();
  await expect(toggle(page, 'Count investments')).toHaveCount(0);
  await expect(toggle(page, 'Subtract credit cards')).toHaveCount(0);
  release();
  await toggle(page, 'Count investments').click();

  const main = page.getByRole('main');
  await expect(main.getByRole('alert').filter({ hasText: 'Dashboard could not be loaded' })).toBeVisible({ timeout: 15_000 });
  await expect(toggle(page, 'Subtract credit cards')).toBeVisible();
  await toggle(page, 'Count investments').click();
  await expect(main.getByRole('region', { name: 'Net worth', exact: true })).toBeVisible();
});

test('the list of trend accounts goes without an account and while its single account is in the trend', async ({ page }) => {
  const single: OverviewResponse = { ...fixtureOverview, banks: [{ ...loginGroup, items: [everyday] }], shared: [] };
  const stored = storedOptions({ ...defaults, trendAccounts: [everyday.id] });
  let overview = single;
  await mockApi(page, {
    ...stored.handlers,
    'GET /api/overview': () => ok(overview),
    'GET /api/cash-balance': ({ query }) =>
      ok(
        query.accounts === undefined && overview !== single
          ? fixtureEmptyCashBalance('2026-12', null)
          : fixtureCashBalance(query.month ?? ''),
      ),
  });
  await page.goto('/');
  await expect(page.getByRole('main').getByRole('region', { name: 'Net worth', exact: true })).toBeVisible();
  await expect(toggle(page, 'Show projection')).toBeVisible();
  await expect(panel(page).getByRole('status')).toHaveCount(0);
  await expect(trendList(page)).toHaveCount(0);

  // A savings account alone is not in the default trend, so its box stays to put it there.
  overview = { ...single, banks: [{ ...loginGroup, items: [savings] }] };
  stored.store.options = defaults;
  await page.reload();
  await expect(account(page, savings.displayName)).toBeEnabled();
  await expect(account(page, savings.displayName)).not.toBeChecked();

  // Without a bank account there is nothing to list.
  overview = { ...single, banks: [{ ...loginGroup, items: [] }] };
  await page.reload();
  await expect(toggle(page, 'Show projection')).toBeVisible();
  await expect(panel(page).getByRole('status')).toHaveCount(0);
  await expect(trendList(page)).toHaveCount(0);
});

test('a hidden switch keeps its stored value when another option is saved', async ({ page }) => {
  const initial: DashboardViewOptions = { ...defaults, countInvestments: false, subtractCreditCards: false, trendAccounts: [everyday.id] };
  const stored = storedOptions(initial);
  const api = await mockApi(page, {
    ...stored.handlers,
    'GET /api/overview': () => ok({ ...fixtureOverview, banks: [{ ...loginGroup, items: [everyday] }], manual: [], shared: [] }),
  });
  await page.goto('/');
  await expect(page.getByRole('main').getByRole('region', { name: 'Net worth', exact: true })).toBeVisible();
  await expect(panel(page).getByRole('status')).toHaveCount(0);
  await expect(panel(page).getByRole('switch')).toHaveCount(2);
  await expect(panel(page).getByRole('checkbox')).toHaveCount(0);

  await toggle(page, 'Compare with last month').click();
  await expect.poll(() => bodies(api.writes)).toEqual([{ ...initial, showPreviousMonth: true }]);
});

test('the last checked account cannot be unchecked', async ({ page }) => {
  const stored = storedOptions({ ...defaults, trendAccounts: [everyday.id] });
  const api = await mockApi(page, stored.handlers);
  await openDashboard(page);

  await expect(account(page, everyday.displayName)).toBeChecked();
  await expect(account(page, everyday.displayName)).toBeDisabled();
  await expect(account(page, joint.displayName)).toBeEnabled();

  await account(page, joint.displayName).click();
  await expect(account(page, everyday.displayName)).toBeEnabled();
  await account(page, everyday.displayName).click();
  await expect(account(page, everyday.displayName)).not.toBeChecked();
  await expect(account(page, joint.displayName)).toBeDisabled();

  await expect
    .poll(() => bodies(api.writes))
    .toEqual([
      { ...defaults, trendAccounts: [everyday.id, joint.id] },
      { ...defaults, trendAccounts: [joint.id] },
    ]);
});

test('Reset this page sends DELETE and shows the defaults', async ({ page }) => {
  const stored = storedOptions({ ...defaults, trendAccounts: [savings.id], showPreviousMonth: true, history: '24m' });
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = await mockApi(page, {
    ...stored.handlers,
    'DELETE /api/preferences/views/:page': async () => {
      await held;
      stored.store.options = defaults;
      return { status: 204 };
    },
  });
  await openDashboard(page);
  await expect(history(page)).toHaveText('Last 24 months');
  await expect(account(page, savings.displayName)).toBeChecked();

  await resetButton(page).click();
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  release();

  await expect(toggle(page, 'Compare with last month')).not.toBeChecked();
  await expect(history(page)).toHaveText('Last 12 months');
  await expect(account(page, everyday.displayName)).toBeChecked();
  await expect(account(page, joint.displayName)).toBeChecked();
  await expect(account(page, savings.displayName)).not.toBeChecked();
  await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true');
  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /api/preferences/views/dashboard']);
});

test('a change while Reset this page runs is ignored, and the panel toggle saves after it', async ({ page }) => {
  const stored = storedOptions({
    ...defaults,
    trendAccounts: [savings.id],
    showPreviousMonth: true,
    showProjection: false,
    history: '24m',
  });
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = await mockApi(page, {
    ...stored.handlers,
    'DELETE /api/preferences/views/:page': async () => {
      await held;
      stored.store.options = defaults;
      return { status: 204 };
    },
  });
  await openDashboard(page);
  await expect(toggle(page, 'Show projection')).not.toBeChecked();

  // Reset, then a switch in the same task: the page cannot render the reset between the two clicks.
  const other = await toggle(page, 'Show projection').elementHandle();
  await resetButton(page).evaluate((reset, other) => {
    (reset as HTMLElement).click();
    (other as HTMLElement | null)?.click();
  }, other);
  // While the reset runs, every panel control is inactive; the header's panel toggle is not.
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(toggle(page, 'Compare with last month')).toBeDisabled();
  await expect(account(page, everyday.displayName)).toBeDisabled();
  await expect(history(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(panel(page)).toHaveCount(0);
  release();

  // The toggle is saved into the options the reset left, and no save carries the old options.
  const afterReset = { ...defaults, panelOpen: false };
  await expect.poll(() => stored.store.options).toEqual(afterReset);
  expect(api.writes.map(({ method, body }) => [method, body])).toEqual([
    ['DELETE', undefined],
    ['PUT', afterReset],
  ]);
  await expect(panel(page)).toHaveCount(0);
});

test('a reset whose reread fails forgets the old options until a read answers', async ({ page }) => {
  const server = { options: { ...defaults, showPreviousMonth: true, history: '24m' } as DashboardViewOptions, failing: false };
  const api = await mockApi(page, {
    'GET /api/preferences/views/:page': () => (server.failing ? { status: 500, json: { error: 'internalError' } } : answer(server.options)),
    'PUT /api/preferences/views/:page': ({ body }) => ok({ options: body }),
    'DELETE /api/preferences/views/:page': () => {
      server.options = defaults;
      server.failing = true;
      return { status: 204 };
    },
  });
  await openDashboard(page);
  await expect(toggle(page, 'Compare with last month')).toBeChecked();

  await resetButton(page).click();
  // The reread fails (after its retries): the panel offers no old options to change.
  const failure = panel(page).getByRole('alert').filter({ hasText: 'Page settings could not be loaded' });
  await expect(failure).toBeVisible({ timeout: 10_000 });
  await expect(toggle(page, 'Compare with last month')).toHaveCount(0);
  // The panel toggle saves nothing while the options are not loaded.
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(failure).toBeVisible();

  server.failing = false;
  await failure.getByRole('button', { name: 'Try again' }).click();
  await expect(toggle(page, 'Compare with last month')).not.toBeChecked();
  await expect(history(page)).toHaveText('Last 12 months');
  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /api/preferences/views/dashboard']);
});

test('a panel choice held during a dashboard reset stays on the dashboard', async ({ page }) => {
  const server = { dashboard: { ...defaults, showPreviousMonth: true } as DashboardViewOptions, deleted: false };
  const categoriesOptions = { panelOpen: true, groupSmallShares: true, layout: null };
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const api = await mockApi(page, {
    'GET /api/preferences/views/:page': ({ params }) =>
      params.page === 'categories'
        ? ok({ options: categoriesOptions, defaultLayout: fixtureDefaultLayouts.categories })
        : answer(server.dashboard),
    'DELETE /api/preferences/views/:page': async () => {
      await held;
      server.dashboard = defaults;
      server.deleted = true;
      return { status: 204 };
    },
  });
  const views = page.getByRole('navigation', { name: 'Views' });
  // Categories first, so its options are cached when the user comes back to it.
  await page.goto('/categories');
  await expect(panel(page)).toBeVisible();
  await views.getByRole('link', { name: 'Dashboard' }).click();
  await expect(toggle(page, 'Compare with last month')).toBeChecked();

  await resetButton(page).click();
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(panel(page)).toHaveCount(0);
  // Categories before the reset answers: the dashboard's held choice is not its own.
  await views.getByRole('link', { name: 'Categories' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Categories');
  await expect(panel(page)).toBeVisible();
  release();
  await expect.poll(() => server.deleted).toBe(true);

  await views.getByRole('link', { name: 'Dashboard' }).click();
  await expect(toggle(page, 'Compare with last month')).not.toBeChecked();
  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /api/preferences/views/dashboard']);
});

test("the panel toggle saves panelOpen with the panel's changes", async ({ page }) => {
  const stored = storedOptions(defaults);
  const api = await mockApi(page, stored.handlers);
  await openDashboard(page);

  await toggle(page, 'Show projection').click();
  await expect.poll(() => api.writes.length).toBe(1);
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(panel(page)).toHaveCount(0);

  await expect
    .poll(() => bodies(api.writes))
    .toEqual([
      { ...defaults, showProjection: false },
      { ...defaults, showProjection: false, panelOpen: false },
    ]);
});

test('a failed read of the options shows its reason on the page and in the panel', async ({ page }) => {
  await mockApi(page, { 'GET /api/preferences/views/:page': () => ({ status: 404, json: { error: 'notFound' } }) });
  await page.goto('/');

  const message = messageFor('notFound');
  expect(message).not.toBe(messageFor('unknown'));
  const pageAlert = page.getByRole('main').getByRole('alert').filter({ hasText: 'Dashboard could not be loaded' });
  await expect(pageAlert).toContainText(message);
  const panelAlert = panel(page).getByRole('alert').filter({ hasText: 'Page settings could not be loaded' });
  await expect(panelAlert).toContainText(message);
});

test('hide amounts masks the balances in the trend list', async ({ page }) => {
  await mockApi(page, {
    'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
  });
  await openDashboard(page);

  await expect(trendList(page).getByText('••••', { exact: true })).toHaveCount(4);
  await expect(trendList(page)).not.toContainText('€');
});
