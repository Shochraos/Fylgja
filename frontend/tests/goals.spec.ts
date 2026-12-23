import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import { fixtureEmptyOverview, fixtureLogin, fixtureMe, fixtureOverview, fixturePreferences } from './support/fixtures';
import { fixtureGoal, fixtureGoals, type GoalFixture, goalApi, savingsAccount, savingsBox } from './support/goal-api';
import { type MockApi, type MockedApi, type MockReply, mockApi } from './support/mock-api';

// The Goals page against the mocked API: what each state of a goal says, the
// dialog that adds and edits goals, archiving, restoring and deleting.

const now = new Date('2026-12-14T10:00:00+01:00');
const locale = fixturePreferences.locale;
const euros = (minor: string) => formatAmount(minor, 'EUR', locale);
const ok = (json: unknown): MockReply => ({ status: 200, json });
const internalError: MockReply = { status: 500, json: { error: 'internalError' } };

const dateText = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
const fullDay = (day: string) => dateText(day, { day: 'numeric', month: 'short', year: 'numeric' });
const percent = (whole: number) => new Intl.NumberFormat(locale, { style: 'percent' }).format(whole / 100);
const dayMessage = `Choose a day from today to ${fullDay('2099-12-31')}.`;

const main = (page: Page) => page.getByRole('main');
const card = (page: Page, name: string) =>
  main(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
const bar = (goal: Locator) => goal.getByRole('progressbar');
const badge = (goal: Locator) => goal.locator('[data-slot="badge"]');
const lines = (goal: Locator) => goal.locator('[data-slot="goal-lines"] p');
const addGoal = (page: Page) => main(page).getByRole('button', { name: 'Add goal' });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });
const actions = (page: Page, name: string) => main(page).getByRole('button', { name: `Actions for ${name}` });
const bodies = (api: MockedApi) => api.writes.map(({ method, body }) => ({ method, body }));

async function open(page: Page, overrides: MockApi = {}): Promise<MockedApi> {
  const api = await mockApi(page, overrides);
  await page.goto('/goals');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Goals');
  return api;
}

async function choose(page: Page, goal: string, item: string) {
  await actions(page, goal).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** The goal routes over `goals`, whose `route` answers `reply` while `refusing.on`. */
function refusable(goals: readonly GoalFixture[], route: string, reply: MockReply) {
  const refusing = { on: true };
  const { handlers } = goalApi({ goals });
  const answer = handlers[route];
  const wrapped: MockApi = { ...handlers, [route]: (request) => (refusing.on || answer === undefined ? reply : answer(request)) };
  return { refusing, handlers: wrapped };
}

/** The filled part of a goal's bar, in percent of the bar. */
function filled(goal: Locator): Promise<number> {
  return bar(goal).evaluate((element) => {
    const fill = element.firstElementChild;
    return fill === null ? -1 : Math.round((fill.getBoundingClientRect().width / element.getBoundingClientRect().width) * 100);
  });
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(now);
});

interface State {
  readonly change: Partial<GoalFixture>;
  readonly badge: string | null;
  readonly lines: readonly string[];
}

const dated = { targetDay: '2027-05-31', neededPerMonthMinor: '25000' } as const;
const makeIt = `Save ${euros('25000')} a month to make it by ${fullDay('2027-05-31')}`;

const states: Readonly<Record<string, State>> = {
  'on track': {
    change: { status: 'onTrack', ...dated },
    badge: 'On track',
    lines: [`Save ${euros('25000')} a month until ${fullDay('2027-05-31')}`],
  },
  'on track with this month paid': {
    change: { status: 'onTrack', ...dated, thisMonthMinor: '25000' },
    badge: 'On track',
    lines: [`This month's ${euros('25000')} is saved`, `Due ${fullDay('2027-05-31')}`],
  },
  'on track after a withdrawal below the target': {
    change: { status: 'onTrack', ...dated, neededPerMonthMinor: '0', thisMonthMinor: '-150000' },
    badge: 'On track',
    lines: [`${euros('150000')} to go`],
  },
  'behind and ending short': {
    change: { status: 'behind', ...dated, paceMinor: '10000', shortfallMinor: '90000' },
    badge: 'Behind',
    lines: [makeIt, `At your current pace you end ${euros('90000')} short`],
  },
  'behind but still making it': {
    change: { status: 'behind', ...dated, paceMinor: '40000', shortfallMinor: '0' },
    badge: 'Behind',
    lines: [makeIt, 'Your current pace still makes it'],
  },
  'behind without a pace': { change: { status: 'behind', ...dated }, badge: 'Behind', lines: [makeIt] },
  overdue: {
    change: { status: 'overdue', targetDay: '2026-11-30' },
    badge: 'Overdue',
    lines: [`${euros('150000')} still missing, due ${dateText('2026-11-30', { day: 'numeric', month: 'short' })}`],
  },
  'overdue since another year': {
    change: { status: 'overdue', targetDay: '2025-11-30' },
    badge: 'Overdue',
    lines: [`${euros('150000')} still missing, due ${fullDay('2025-11-30')}`],
  },
  'open with a pace': {
    change: { paceMinor: '25000', reachMonth: '2027-05' },
    badge: null,
    lines: ['At your current pace you reach it in May 2027'],
  },
  'open without a pace': { change: {}, badge: null, lines: [`${euros('150000')} to go`] },
  reached: { change: { status: 'reached', savedMinor: '200000', remainingMinor: '0' }, badge: 'Reached', lines: ['You reached it'] },
};

test('a goal shows its status, what is saved of the target and what to do next', async ({ page }) => {
  const goals = Object.entries(states).map(([name, { change }], index) => fixtureGoal({ id: String(index), name, ...change }));
  await open(page, goalApi({ goals }).handlers);
  for (const [name, state] of Object.entries(states)) {
    const goal = card(page, name);
    const saved = state.change.savedMinor ?? '50000';
    const share = saved === '50000' ? 25 : 100;
    const progress = `${euros(saved)} of ${euros('200000')}`;
    await expect(badge(goal), name).toHaveText(state.badge === null ? [] : [state.badge]);
    await expect(lines(goal), name).toHaveText([...state.lines]);
    await expect(goal.getByText(progress, { exact: true }), name).toBeVisible();
    await expect(goal.getByText(percent(share), { exact: true }), name).toBeVisible();
    await expect(goal.getByText('Tagged payments · 3 tagged', { exact: true }), name).toBeVisible();
    await expect(bar(goal), name).toHaveAccessibleName('Saved');
    await expect(bar(goal), name).toHaveAttribute('aria-valuenow', String(share));
    await expect(bar(goal), name).toHaveAttribute('aria-valuetext', `${progress}, ${percent(share)}`);
    expect(await filled(goal), name).toBe(share);
  }
});

test('a goal without its account or its first balance says so, and each goal names what counts', async ({ page }) => {
  const nothing = { status: 'unavailable', savedMinor: null, remainingMinor: null, thisMonthMinor: null } as const;
  const goals = [
    fixtureGoal({ id: '1', name: 'Gone', kind: 'account', ...nothing, tags: { user: 0, rule: 0, model: 0 } }),
    fixtureGoal({ id: '2', name: 'New', kind: 'balance', account: savingsAccount, ...nothing, tags: null }),
    fixtureGoal({ id: '3', name: 'Tagged', kind: 'account', account: savingsAccount }),
  ];
  await open(page, goalApi({ goals }).handlers);
  for (const [name, line, basis] of [
    ['Gone', 'Its account is gone. Edit the goal to choose another.', 'Tagged bookings · 0 tagged'],
    ['New', 'The account has no balance yet.', 'Balance of Alpha Savings Account'],
  ] as const) {
    const goal = card(page, name);
    await expect(badge(goal)).toHaveText('Unavailable');
    await expect(lines(goal)).toHaveText([line]);
    await expect(goal.getByText(basis, { exact: true })).toBeVisible();
    await expect(goal.getByText(`Target ${euros('200000')}`, { exact: true })).toBeVisible();
    await expect(bar(goal)).toHaveCount(0);
  }
  await expect(card(page, 'Tagged').getByText('Tagged bookings on Alpha Savings Account · 3 tagged', { exact: true })).toBeVisible();
});

test('the bar is full above the target and empty below zero, with the real amounts beside it', async ({ page }) => {
  const goals = [
    fixtureGoal({ id: '1', name: 'Over', status: 'reached', savedMinor: '250000', remainingMinor: '0' }),
    fixtureGoal({ id: '2', name: 'Almost', savedMinor: '199999', remainingMinor: '1' }),
    fixtureGoal({ id: '3', name: 'Debt', savedMinor: '-30000', remainingMinor: '230000' }),
  ];
  await open(page, goalApi({ goals }).handlers);
  for (const [name, saved, share, width] of [
    ['Over', '250000', 125, 100],
    ['Almost', '199999', 99, 99],
    ['Debt', '-30000', 0, 0],
  ] as const) {
    const goal = card(page, name);
    await expect(goal.getByText(`${euros(saved)} of ${euros('200000')}`, { exact: true })).toBeVisible();
    await expect(goal.getByText(percent(share), { exact: true })).toBeVisible();
    await expect(bar(goal)).toHaveAttribute('aria-valuenow', String(width));
    expect(await filled(goal), name).toBe(width);
  }
});

test('hidden amounts hide the percentage and the bar too', async ({ page }) => {
  const me = { ...fixtureMe, preferences: { ...fixturePreferences, hideAmounts: true } };
  await open(page, { ...goalApi().handlers, 'GET /api/auth/me': () => ok(me) });
  const goal = card(page, 'Bicycle');
  await expect(goal.getByText('•••• of ••••', { exact: true })).toBeVisible();
  await expect(lines(goal)).toHaveText([
    `Save •••• a month to make it by ${fullDay('2027-05-31')}`,
    'At your current pace you end •••• short',
  ]);
  await expect(bar(goal)).toHaveAttribute('aria-valuetext', 'Hidden');
  await expect(bar(goal)).not.toHaveAttribute('aria-valuenow');
  expect(await filled(goal)).toBe(0);
  await expect(main(page)).not.toContainText(/%|€/);
});

test('the first goal is added from the empty state: tagged bookings on an account with what is already saved', async ({ page }) => {
  const api = await open(page, goalApi({ goals: [] }).handlers);
  await expect(main(page).getByRole('heading', { name: 'No goals yet', level: 2 })).toBeVisible();
  await expect(addGoal(page)).toHaveCount(1);
  await addGoal(page).click();
  const form = dialog(page, 'Add goal');
  await form.getByRole('textbox', { name: 'Name' }).fill(' Bicycle ');
  await form.getByRole('textbox', { name: 'Target amount' }).fill('1,800');
  await form.getByLabel('Target date').fill('2027-05-31');
  await expect(form.getByRole('radio', { name: 'Tagged bookings' })).toBeChecked();
  await form.getByRole('combobox', { name: 'Account' }).click();
  await expect(page.getByRole('option')).toHaveText([
    /^Alpha Everyday Account/,
    /^Alpha Savings Account/,
    /^Alpha Joint Account/,
    'Elsewhere',
  ]);
  await page.getByRole('option', { name: 'Alpha Savings Account' }).click();
  await form.getByRole('textbox', { name: 'Already saved' }).fill('60.50');
  await form.getByRole('button', { name: 'Add goal' }).click();

  await expect(form).toBeHidden();
  await expect(card(page, 'Bicycle').getByText(`${euros('6050')} of ${euros('180000')}`, { exact: true })).toBeVisible();
  // The empty state's button is gone, so the page's own takes the focus.
  await expect(addGoal(page)).toBeFocused();
  expect(bodies(api)).toEqual([
    {
      method: 'POST',
      body: {
        kind: 'account',
        accountId: savingsAccount.id,
        name: 'Bicycle',
        targetMinor: '180000',
        targetDay: '2027-05-31',
        startingMinor: '6050',
      },
    },
  ]);
});

test('a goal counts payments elsewhere in a chosen currency, or the balance of a bank or manual account', async ({ page }) => {
  const banks = fixtureOverview.banks.map((group) => ({
    ...group,
    items: group.items.map((item) =>
      item.kind === 'account' && item.displayName === 'Alpha Everyday Account'
        ? { ...item, currency: 'CHF', balance: null, monthChange: null }
        : item,
    ),
  }));
  const api = await open(page, { ...goalApi({ goals: [] }).handlers, 'GET /api/overview': () => ok({ ...fixtureOverview, banks }) });

  await addGoal(page).click();
  const form = dialog(page, 'Add goal');
  await form.getByRole('textbox', { name: 'Name' }).fill('Broker');
  await form.getByRole('textbox', { name: 'Target amount' }).fill('500');
  await form.getByRole('combobox', { name: 'Account' }).click();
  await expect(page.getByRole('option', { name: 'Elsewhere (EUR)' })).toBeVisible();
  await page.getByRole('option', { name: 'Elsewhere (CHF)' }).click();
  await form.getByRole('button', { name: 'Add goal' }).click();
  await expect(form).toBeHidden();

  await addGoal(page).click();
  await form.getByRole('textbox', { name: 'Name' }).fill('Buffer');
  await form.getByRole('textbox', { name: 'Target amount' }).fill('9,000.00');
  await form.getByRole('radio', { name: 'Account balance' }).click();
  await expect(form.getByRole('textbox', { name: 'Already saved' })).toHaveCount(0);
  await form.getByRole('combobox', { name: 'Account' }).click();
  await expect(page.getByRole('option')).toHaveCount(5);
  await expect(page.getByRole('option', { name: 'Elsewhere' })).toHaveCount(0);
  await page.getByRole('option', { name: 'Alpha Savings Box' }).click();
  await form.getByRole('button', { name: 'Add goal' }).click();
  await expect(form).toBeHidden();

  expect(bodies(api).map(({ body }) => body)).toEqual([
    { kind: 'elsewhere', currency: 'CHF', name: 'Broker', targetMinor: '50000', targetDay: null, startingMinor: '0' },
    { kind: 'balance', accountId: savingsBox.id, name: 'Buffer', targetMinor: '900000', targetDay: null },
  ]);
});

test('without a bank account only a balance can count, and without any account the page leads to the bank settings', async ({ page }) => {
  let overview = { ...fixtureOverview, banks: [], shared: [] } as typeof fixtureOverview;
  await open(page, { ...goalApi({ goals: [] }).handlers, 'GET /api/overview': () => ok(overview) });
  await addGoal(page).click();
  const form = dialog(page, 'Add goal');
  await expect(form.getByRole('radio')).toHaveCount(1);
  await expect(form.getByRole('radio', { name: 'Account balance' })).toBeChecked();
  await expect(form.getByRole('combobox', { name: 'Account' })).toHaveText('Alpha Broker');

  overview = fixtureEmptyOverview;
  await page.reload();
  await expect(main(page).getByRole('heading', { name: 'No goals yet' })).toBeVisible();
  await expect(addGoal(page)).toHaveCount(0);
  await main(page).getByRole('link', { name: 'Add a bank first' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/banks');
});

test('each invalid field shows its problem and sends nothing, and a refused save keeps the input', async ({ page }) => {
  let refusal: MockReply = { status: 400, json: { error: 'dayInvalid' } };
  const api = await open(page, { ...goalApi().handlers, 'POST /api/goals': () => refusal });
  await addGoal(page).click();
  const form = dialog(page, 'Add goal');
  const name = form.getByRole('textbox', { name: 'Name' });
  const target = form.getByRole('textbox', { name: 'Target amount' });
  const day = form.getByLabel('Target date');
  const starting = form.getByRole('textbox', { name: 'Already saved' });
  const save = form.getByRole('button', { name: 'Add goal' });
  await target.fill('0');
  await day.fill('2026-12-13');
  await starting.fill('-5');
  await save.click();
  await expect(name).toHaveAccessibleDescription(messageFor('nameInvalid'));
  await expect(target).toHaveAccessibleDescription('Enter an amount above 0.');
  await expect(day).toHaveAccessibleDescription(dayMessage);
  await expect(starting).toHaveAccessibleDescription('Enter an amount without a sign.');
  await target.fill('10,000,000,000.01');
  await save.click();
  await expect(target).toHaveAccessibleDescription(`Enter at most ${euros('1000000000000')}.`);
  // A half-typed date reads as empty, so it must not pass for no date.
  await day.fill('');
  await day.pressSequentially('12');
  await save.click();
  await expect(day).toHaveAccessibleDescription('Enter a full date or none.');
  expect(api.writes).toEqual([]);

  await name.fill('Bicycle');
  await target.fill('1,800');
  await day.fill('2026-12-14');
  await starting.fill('');
  await save.click();
  await expect(day).toHaveAccessibleDescription(dayMessage);
  refusal = { status: 409, json: { error: 'goalLimitReached' } };
  await save.click();
  await expect(form.getByRole('alert')).toHaveText(messageFor('goalLimitReached'));
  await expect(day).toHaveAccessibleDescription('');
  await expect(name).toHaveValue('Bicycle');
  await expect(target).toHaveValue('1,800');
  expect(api.writes).toHaveLength(2);
});

test('editing sends only what changed, and keeps a passed target date, the kind and the account', async ({ page }) => {
  const api = await open(page, goalApi().handlers);
  await choose(page, 'Washing machine', 'Edit');
  const form = dialog(page, 'Edit goal');
  await expect(form.getByRole('textbox', { name: 'Name' })).toHaveValue('Washing machine');
  await expect(form.getByRole('textbox', { name: 'Target amount' })).toHaveValue('700.00');
  await expect(form.getByLabel('Target date')).toHaveValue('2026-11-30');
  await expect(form.getByRole('radio')).toHaveCount(0);
  await expect(form.getByRole('combobox')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(actions(page, 'Washing machine')).toBeFocused();
  expect(api.writes).toEqual([]);

  await choose(page, 'Washing machine', 'Edit');
  await form.getByRole('textbox', { name: 'Name' }).fill('Dryer');
  await form.getByRole('textbox', { name: 'Already saved' }).fill('10');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect(actions(page, 'Dryer')).toBeFocused();
  await choose(page, 'Dryer', 'Edit');
  await form.getByLabel('Target date').fill('');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  expect(bodies(api)).toEqual([
    { method: 'PATCH', body: { name: 'Dryer', startingMinor: '1000' } },
    { method: 'PATCH', body: { targetDay: null } },
  ]);
});

test('a balance goal and a goal whose account is gone can take another account', async ({ page }) => {
  const gone = { status: 'unavailable', account: null, savedMinor: null, remainingMinor: null, thisMonthMinor: null } as const;
  const goals = [
    fixtureGoal({ id: '1', name: 'Buffer', kind: 'balance', account: savingsAccount, tags: null }),
    fixtureGoal({ id: '2', name: 'Holiday', kind: 'account', ...gone }),
    fixtureGoal({ id: '3', name: 'Dollars', kind: 'account', currency: 'USD', ...gone }),
  ];
  const { refusing, handlers } = refusable(goals, 'PATCH /api/goals/:id', { status: 400, json: { error: 'currencyInvalid' } });
  const api = await open(page, handlers);
  const form = dialog(page, 'Edit goal');
  const account = form.getByRole('combobox', { name: 'Account' });
  const save = form.getByRole('button', { name: 'Save' });

  await choose(page, 'Buffer', 'Edit');
  await expect(account).toContainText('Alpha Savings Account');
  await account.click();
  await page.getByRole('option', { name: 'Alpha Savings Box' }).click();
  await save.click();
  await expect(form.getByRole('alert')).toHaveText('This account has another currency than the goal.');
  refusing.on = false;
  await save.click();
  await expect(form).toBeHidden();
  await expect(card(page, 'Buffer').getByText('Balance of Alpha Savings Box', { exact: true })).toBeVisible();

  await choose(page, 'Holiday', 'Edit');
  await expect(account).toHaveText('Choose an account');
  await account.click();
  await expect(page.getByRole('option')).toHaveCount(3);
  await page.getByRole('option', { name: 'Alpha Savings Account' }).click();
  await save.click();
  await expect(form).toBeHidden();

  await choose(page, 'Dollars', 'Edit');
  await expect(account).toHaveText('No account in USD');
  await expect(account).toBeDisabled();
  expect(bodies(api).map(({ body }) => body)).toEqual([
    { accountId: savingsBox.id },
    { accountId: savingsBox.id },
    { accountId: savingsAccount.id },
  ]);
});

test('archiving moves a goal to its own section and restoring brings it back, with the focus on its menu', async ({ page }) => {
  const { refusing, handlers } = refusable(fixtureGoals.slice(0, 1), 'PATCH /api/goals/:id', internalError);
  const api = await open(page, handlers);
  const archived = main(page).getByRole('region', { name: 'Archived' });
  await expect(card(page, 'Bicycle')).toBeVisible();
  await expect(archived).toHaveCount(0);

  await choose(page, 'Bicycle', 'Archive');
  await expect(page.getByText(`Bicycle was not archived. ${messageFor('internalError')}`, { exact: true })).toBeVisible();
  await expect(archived).toHaveCount(0);
  await expect(actions(page, 'Bicycle')).toBeFocused();
  refusing.on = false;
  await choose(page, 'Bicycle', 'Archive');
  await expect(archived.getByRole('heading', { name: 'Bicycle' })).toBeVisible();
  await expect(actions(page, 'Bicycle')).toBeFocused();
  await choose(page, 'Bicycle', 'Restore');
  await expect(archived).toHaveCount(0);
  await expect(actions(page, 'Bicycle')).toBeFocused();
  expect(bodies(api).map(({ body }) => body)).toEqual([{ archived: true }, { archived: true }, { archived: false }]);
});

test('deleting asks first and names what goes, stays open on a failure and returns the focus to the page', async ({ page }) => {
  const goals = [
    fixtureGoal({ id: '1', name: 'Many' }),
    fixtureGoal({ id: '2', name: 'One', tags: { user: 0, rule: 0, model: 1 } }),
    fixtureGoal({ id: '3', name: 'None', tags: { user: 0, rule: 0, model: 0 } }),
    fixtureGoal({ id: '4', name: 'Balance', kind: 'balance', account: savingsAccount, tags: null }),
  ];
  const { refusing, handlers } = refusable(goals, 'DELETE /api/goals/:id', internalError);
  const api = await open(page, handlers);
  for (const [name, consequence] of [
    ['Many', 'This removes the goal and its 3 tags. Your bookings stay.'],
    ['One', 'This removes the goal and its 1 tag. Your bookings stay.'],
    ['None', 'This removes the goal. Your bookings stay.'],
    ['Balance', 'This removes the goal. Your bookings stay.'],
  ] as const) {
    await choose(page, name, 'Delete');
    const asked = page.getByRole('alertdialog', { name: `Delete ${name}?` });
    await expect(asked).toHaveAccessibleDescription(consequence);
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await expect(actions(page, name)).toBeFocused();
  }
  expect(api.writes).toEqual([]);

  await choose(page, 'Many', 'Delete');
  const question = page.getByRole('alertdialog', { name: 'Delete Many?' });
  await question.getByRole('button', { name: 'Delete goal' }).click();
  await expect(question.getByRole('alert')).toHaveText(messageFor('internalError'));
  refusing.on = false;
  await question.getByRole('button', { name: 'Delete goal' }).click();
  await expect(question).toBeHidden();
  await expect(card(page, 'Many')).toHaveCount(0);
  await expect(card(page, 'One')).toBeVisible();
  await expect(addGoal(page)).toBeFocused();
});

test('a failed read offers a retry, and a finished sync reads the goals again', async ({ page }) => {
  const refused: MockReply = { status: 403, json: { error: 'originRejected' } };
  const { refusing, handlers } = refusable(fixtureGoals, 'GET /api/goals', refused);
  let ended = false;
  let reads = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/goals') reads += 1;
  });
  await open(page, { ...handlers, 'GET /api/bank-logins': () => ok({ logins: [fixtureLogin(ended ? 'synced' : 'syncing')] }) });
  await expect(main(page).getByRole('alert')).toContainText('Goals could not be loaded');
  refusing.on = false;
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, 'Bicycle')).toBeVisible();
  const before = reads;
  ended = true;
  await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(before);
});

test('on a phone the page and its dialog fit, and the keyboard reaches and works every control', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = 'Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung und Notgroschen';
  const goals = [fixtureGoal({ id: '1', name: long, targetMinor: '1000000000000', savedMinor: '999999999999' })];
  await open(page, goalApi({ goals }).handlers);
  await expect(card(page, long)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await card(page, long).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

  await addGoal(page).focus();
  await page.keyboard.press('Tab');
  await expect(actions(page, long)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem')).toHaveText(['Edit', 'Archive', 'Delete']);
  await page.keyboard.press('Enter');
  await expect(dialog(page, 'Edit goal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions(page, long)).toBeFocused();

  await addGoal(page).focus();
  await page.keyboard.press('Enter');
  const form = dialog(page, 'Add goal');
  await expect(form.getByRole('textbox', { name: 'Name' })).toBeFocused();
  const box = await form.boundingBox();
  if (box === null) throw new Error('The dialog has no box.');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await form.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  for (const control of [
    form.getByRole('textbox', { name: 'Target amount' }),
    form.getByLabel('Target date'),
    form.getByRole('radio', { name: 'Tagged bookings' }),
    form.getByRole('combobox', { name: 'Account' }),
    form.getByRole('textbox', { name: 'Already saved' }),
  ]) {
    // The date field has a stop for each of its parts.
    for (let stops = 0; stops < 6 && !(await control.evaluate((element) => element === document.activeElement)); stops += 1)
      await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
  }
});
