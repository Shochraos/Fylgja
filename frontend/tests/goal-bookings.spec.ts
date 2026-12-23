import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import { fixtureLogin, fixtureMe, fixturePreferences } from './support/fixtures';
import { fixtureGoal, fixtureGoalBooking, type GoalBookingFixture, goalApi, savingsAccount } from './support/goal-api';
import { type MockApi, type MockedApi, type MockReply, mockApi } from './support/mock-api';

// The bookings of a goal: what each row says, confirming and removing tags,
// the pages, and the search for matching bookings.

const now = new Date('2026-12-14T10:00:00+01:00');
const locale = fixturePreferences.locale;
const euros = (minor: string) => formatAmount(minor, 'EUR', locale);
const internalError: MockReply = { status: 500, json: { error: 'internalError' } };
const dayText = (day: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

const fund = 'fund';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Bookings of Fund' });
const opener = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Bookings of Fund' });
const rows = (page: Page) => dialog(page).getByRole('list', { name: 'Tagged bookings' }).getByRole('listitem');
const find = (page: Page) => dialog(page).getByRole('button', { name: 'Find matching bookings' });
const report = (page: Page) => dialog(page).locator('[data-slot="match-report"]');
/** Presses the focused button once no write is running. */
async function pressFocused(page: Page) {
  await expect(page.locator(':focus')).not.toHaveAttribute('aria-disabled');
  await page.keyboard.press('Enter');
}
const remove = (row: Locator) => row.getByRole('button', { name: /^Remove / });
const confirm = (row: Locator) => row.getByRole('button', { name: /^Confirm / });
const bodies = (api: MockedApi) => api.writes.map(({ method, path, body }) => ({ method, path, body }));

/** `count` monthly payments, newest first, named `Payment 1` and on; the first `automatic` are tagged by rule and model in turn. */
function payments(count: number, automatic = 0): GoalBookingFixture[] {
  return Array.from({ length: count }, (_, index) =>
    fixtureGoalBooking({
      id: `booking-${index + 1}`,
      description: `Payment ${index + 1}`,
      bookingDate: `2026-11-${String(28 - index).padStart(2, '0')}`,
      source: index >= automatic ? 'user' : index % 2 === 0 ? 'model' : 'rule',
    }),
  );
}

async function open(page: Page, handlers: MockApi): Promise<MockedApi> {
  const api = await mockApi(page, handlers);
  await page.goto('/goals');
  await opener(page).click();
  await expect(dialog(page)).toBeVisible();
  return api;
}

/** Answers `route` only once `release` is called. */
function held(handlers: MockApi, route: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answer = handlers[route];
  const wrapped: MockApi = {
    ...handlers,
    [route]: async (request) => {
      await gate;
      return answer === undefined ? internalError : answer(request);
    },
  };
  return { handlers: wrapped, release: () => release() };
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(now);
});

test('a row shows the day, the account and the amount as it counts, and names automatic tags', async ({ page }) => {
  const goals = [
    fixtureGoal({ id: fund, name: 'Fund' }),
    fixtureGoal({ id: 'account', name: 'Holiday', kind: 'account', account: savingsAccount }),
  ];
  const list = [
    fixtureGoalBooking({ id: 'a', source: 'model' }),
    fixtureGoalBooking({ id: 'b', bookingDate: '2026-11-02', amountMinor: '2500', description: null }),
    fixtureGoalBooking({ id: 'c', bookingDate: '2026-10-01', amountMinor: '-7500' }),
  ];
  await open(page, goalApi({ goals, bookings: { [fund]: list, account: list } }).handlers);
  await expect(rows(page)).toHaveCount(3);
  const [first, second] = [rows(page).nth(0), rows(page).nth(1)];
  await expect(first).toContainText('Savings plan');
  await expect(first).toContainText(`${dayText('2026-12-01')}\u00a0· Alpha Everyday Account`);
  await expect(first.getByText('Automatic', { exact: true })).toBeVisible();
  await expect(first.getByText(`+${euros('10000')}`, { exact: true })).toBeVisible();
  await expect(second).toContainText('No description');
  await expect(second.getByText('Automatic', { exact: true })).toHaveCount(0);
  await expect(second.getByText(euros('-2500'), { exact: true })).toBeVisible();
  await expect(confirm(first)).toHaveAccessibleName(`Confirm Savings plan, ${dayText('2026-12-01')}`);
  await expect(remove(first)).toHaveAccessibleName(`Remove Savings plan, ${dayText('2026-12-01')}`);
  await expect(confirm(second)).toHaveCount(0);
  await expect(remove(second)).toBeVisible();
  await expect(dialog(page).getByRole('navigation', { name: 'Pages' })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  await expect(opener(page)).toBeFocused();

  // On the goal's own account the bank's sign counts.
  await page.getByRole('button', { name: 'Bookings of Holiday' }).click();
  const holiday = page.getByRole('dialog', { name: 'Bookings of Holiday' });
  await expect(holiday.getByText(euros('-10000'), { exact: true })).toBeVisible();
  await expect(holiday.getByText(`+${euros('2500')}`, { exact: true })).toBeVisible();
});

test('a goal on a balance has no bookings, and an archived one only lists them', async ({ page }) => {
  const goals = [
    fixtureGoal({ id: 'balance', name: 'Buffer', kind: 'balance', account: savingsAccount, tags: null, automatic: null }),
    fixtureGoal({ id: fund, name: 'Fund', archived: true }),
  ];
  await open(page, goalApi({ goals, bookings: { [fund]: payments(3, 1) } }).handlers);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first().getByText('Automatic', { exact: true })).toBeVisible();
  await expect(rows(page).getByRole('button')).toHaveCount(0);
  await expect(find(page)).toHaveCount(0);
  await expect(dialog(page)).not.toContainText('Tag two payments');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole('main').getByRole('button', { name: /^Bookings of/ })).toHaveCount(1);
});

test('confirming keeps the row and moves the focus to its Remove, removing moves it to the next row', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const api = await open(page, goalApi({ goals, bookings: { [fund]: payments(3, 1) } }).handlers);
  await confirm(rows(page).first()).click();
  await expect(rows(page).getByText('Automatic', { exact: true })).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
  await expect(remove(rows(page).first())).toBeFocused();

  await remove(rows(page).nth(1)).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page)).toContainText(['Payment 1', 'Payment 3']);
  await expect(remove(rows(page).nth(1))).toBeFocused();
  await pressFocused(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(['Payment 1']);
  await expect(remove(rows(page).first())).toBeFocused();
  // One tag of the user's own is left, too few for more automatic ones.
  await expect(find(page)).toHaveCount(0);
  await pressFocused(page);
  await expect(dialog(page).getByText('No bookings tagged yet', { exact: true })).toBeVisible();
  await expect(dialog(page).getByRole('heading', { name: 'Bookings of Fund' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener(page)).toBeFocused();
  await expect(page.getByText('Tagged payments · 0 tagged', { exact: true })).toBeVisible();
  const tags = (body: unknown) => ({ method: 'PUT', path: '/api/goals/tags', body });
  expect(bodies(api)).toEqual([
    tags({ bookings: ['booking-1'], goalId: fund }),
    tags({ bookings: ['booking-2'], goalId: null }),
    tags({ bookings: ['booking-3'], goalId: null }),
    tags({ bookings: ['booking-1'], goalId: null }),
  ]);
});

test('the list has pages of ten, and removing the only row of the last page goes back to the one before', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(11) } });
  await open(page, handlers);
  const pages = dialog(page).getByRole('navigation', { name: 'Pages' });
  await expect(rows(page)).toHaveCount(10);
  await expect(dialog(page).getByText('1 to 10 of 11', { exact: true })).toBeVisible();
  await pages.getByRole('button', { name: 'Next' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(['Payment 11']);
  await remove(rows(page).first()).click();
  await expect(rows(page)).toHaveCount(10);
  await expect(pages).toHaveCount(0);
  await expect(remove(rows(page).last())).toBeFocused();
  await expect(rows(page).last()).toContainText('Payment 10');
});

test('while a tag is saved no other can start, and a refusal shows and keeps the row and the focus', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const refusing = { on: true };
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(3, 1) } });
  const answer = handlers['PUT /api/goals/tags'];
  const { handlers: slow, release } = held(
    { ...handlers, 'PUT /api/goals/tags': (request) => (refusing.on || answer === undefined ? internalError : answer(request)) },
    'PUT /api/goals/tags',
  );
  const api = await open(page, slow);
  await remove(rows(page).nth(1)).click();
  for (const button of [confirm(rows(page).first()), remove(rows(page).first()), remove(rows(page).nth(1)), find(page)])
    await expect(button).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  release();
  await expect(dialog(page).getByRole('alert')).toHaveText(messageFor('internalError'));
  await expect(rows(page)).toHaveCount(3);
  await expect(remove(rows(page).nth(1))).toBeFocused();
  expect(api.writes).toHaveLength(1);
  refusing.on = false;
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(2);
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
});

test('finding matching bookings reports how many were tagged and is inactive while it runs', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const matches = { [fund]: [fixtureGoalBooking({ id: 'new', description: 'New payment', source: 'model' })] };
  const api = await open(page, goalApi({ goals, bookings: { [fund]: payments(2) }, matches, runningReads: 2 }).handlers);
  await expect(report(page)).toHaveText('');
  await expect(report(page)).toHaveRole('status');
  await expect(report(page)).toHaveAttribute('aria-live', 'polite');
  await find(page).click();
  await expect(find(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(find(page).locator('svg')).toHaveCount(1);
  await expect(report(page)).toHaveText('');
  await expect(rows(page)).toHaveCount(2);
  await expect(report(page)).toHaveText('1 booking tagged');
  await expect(find(page)).toBeFocused();
  await expect(rows(page).first()).toContainText('New payment');
  await expect(rows(page).first().getByText('Automatic', { exact: true })).toBeVisible();
  await find(page).click();
  await expect(report(page)).toHaveText('No new matches');
  expect(bodies(api)).toEqual(Array.from({ length: 2 }, () => ({ method: 'POST', path: `/api/goals/${fund}/match`, body: undefined })));
  expect(api.writes[0]?.headers['content-type']).toBe('application/json');
  // Another change makes the report outdated.
  await confirm(rows(page).first()).click();
  await expect(report(page)).toHaveText('');
});

test('a run goes on when its dialog closes: the card follows it, and the dialog shows it again without asking twice', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const matches = { [fund]: [fixtureGoalBooking({ id: 'new', description: 'New payment', source: 'model' })] };
  const api = await open(page, goalApi({ goals, bookings: { [fund]: payments(2) }, matches, runningReads: 3 }).handlers);
  await find(page).click();
  await expect(find(page)).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(opener(page)).toBeFocused();
  await opener(page).click();
  await expect(find(page)).toHaveAttribute('aria-disabled', 'true');
  await find(page).focus();
  await page.keyboard.press('Enter');
  await expect(report(page)).toHaveText('1 booking tagged');
  expect(api.writes).toHaveLength(1);
  await expect(page.getByText('Tagged payments · 3 tagged')).toBeVisible();

  // An old result is no news to a dialog that opens later.
  await page.keyboard.press('Escape');
  await opener(page).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(report(page)).toHaveText('');
});

test('the card counts what a run tagged after its dialog closed, and leaving the page ends the reads', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const matches = { [fund]: [fixtureGoalBooking({ id: 'new', source: 'model' })] };
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(2) }, matches, runningReads: 1 });
  const answer = handlers['GET /api/goals/:id/match'];
  let endless = false;
  let reads = 0;
  await open(page, {
    ...handlers,
    'GET /api/goals/:id/match': (request) => {
      reads += 1;
      return endless || answer === undefined ? { status: 200, json: { running: true, tagged: null } } : answer(request);
    },
  });
  await find(page).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Tagged payments · 3 tagged', { exact: true })).toBeVisible();

  // A run that another tab has asked for shows as well.
  endless = true;
  await opener(page).click();
  await expect(find(page)).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  const before = reads;
  await expect.poll(() => reads).toBeGreaterThan(before);
  await page.getByRole('link', { name: 'Forecast' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible();
  const left = reads;
  await page.waitForTimeout(1_500);
  expect(reads).toBe(left);
});

test('a state of the run that cannot be read once does not end it', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(2) }, runningReads: 1 });
  const answer = handlers['GET /api/goals/:id/match'];
  let asked = false;
  let failures = 1;
  await open(page, {
    ...handlers,
    'POST /api/goals/:id/match': (request) => {
      asked = true;
      return handlers['POST /api/goals/:id/match']?.(request) ?? internalError;
    },
    'GET /api/goals/:id/match': (request) => {
      if (!asked || failures === 0) return answer?.(request) ?? internalError;
      failures -= 1;
      return internalError;
    },
  });
  await find(page).click();
  await expect(report(page)).toHaveText('No new matches', { timeout: 10_000 });
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  expect(failures).toBe(0);
});

test('a goal that another tab deletes while its run goes leaves the page, and its run is read no more', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' }), fixtureGoal({ id: 'other', name: 'Other' })];
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(2) }, runningReads: 1_000 });
  let deleted = false;
  let readsAfter = 0;
  await open(page, {
    ...handlers,
    'GET /api/goals': (request) =>
      deleted ? { status: 200, json: { goals: goals.slice(1) } } : (handlers['GET /api/goals']?.(request) ?? internalError),
    'GET /api/goals/:id/match': (request) => {
      if (!deleted) return handlers['GET /api/goals/:id/match']?.(request) ?? internalError;
      readsAfter += 1;
      return { status: 404, json: { error: 'notFound' } };
    },
  });
  await find(page).click();
  await expect(find(page)).toHaveAttribute('aria-disabled', 'true');
  deleted = true;
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Other' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Fund' })).toHaveCount(0);
  await page.waitForTimeout(1_500);
  expect(readsAfter).toBe(1);
});

test('a run that failed or was lost shows a failure, and the next one can start', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(2) } });
  const answer = handlers['GET /api/goals/:id/match'];
  let failing = true;
  await open(page, {
    ...handlers,
    'GET /api/goals/:id/match': (request) =>
      failing || answer === undefined ? { status: 200, json: { running: false, tagged: null } } : answer(request),
  });
  await find(page).click();
  await expect(dialog(page).getByRole('alert')).toHaveText(messageFor('unknown'));
  await expect(report(page)).toHaveText('');
  failing = false;
  await find(page).click();
  await expect(report(page)).toHaveText('No new matches');
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
});

test('without two tags of one payment the dialog says what is needed in place of the button', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  await open(page, goalApi({ goals, bookings: { [fund]: payments(1) } }).handlers);
  await expect(rows(page)).toHaveCount(1);
  await expect(
    dialog(page).getByText('Tag two payments of the same kind, and the next ones are tagged for you.', { exact: true }),
  ).toBeVisible();
  await expect(find(page)).toHaveCount(0);
});

test('a finished sync shows the bookings it tagged in the open dialog', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  let ended = false;
  const list = payments(3, 1);
  await open(page, {
    ...goalApi({ goals }).handlers,
    'GET /api/goals/:id/bookings': () => {
      const bookings = ended ? list : list.slice(1);
      return { status: 200, json: { bookings, total: bookings.length } };
    },
    'GET /api/bank-logins': () => ({ status: 200, json: { logins: [fixtureLogin(ended ? 'synced' : 'syncing')] } }),
  });
  await expect(rows(page)).toHaveCount(2);
  ended = true;
  await expect(rows(page)).toHaveCount(3, { timeout: 10_000 });
  await expect(rows(page).first().getByText('Automatic', { exact: true })).toBeVisible();
});

test('bookings that cannot be read offer a retry', async ({ page }) => {
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const { handlers } = goalApi({ goals, bookings: { [fund]: payments(2) } });
  const list = handlers['GET /api/goals/:id/bookings'];
  let failing = true;
  await open(page, {
    ...handlers,
    'GET /api/goals/:id/bookings': (request) =>
      failing || list === undefined ? { status: 403, json: { error: 'originRejected' } } : list(request),
  });
  await expect(dialog(page).getByRole('alert')).toContainText('Bookings could not be loaded');
  failing = false;
  await dialog(page).getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page)).toHaveCount(2);
});

test('on a phone with hidden amounts a tag is removed by keyboard alone, and nothing overflows', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const goals = [fixtureGoal({ id: fund, name: 'Fund' })];
  const long = fixtureGoalBooking({
    id: 'long',
    description: 'DAUERAUFTRAG/WERTPAPIERSPARPLAN/REF0123456789012345678901234567890123456789',
    amountMinor: '-999999999999',
    source: 'rule',
  });
  const api = await mockApi(page, {
    ...goalApi({ goals, bookings: { [fund]: [long, ...payments(2)] } }).handlers,
    'GET /api/auth/me': () => ({ status: 200, json: { ...fixtureMe, preferences: { ...fixturePreferences, hideAmounts: true } } }),
  });
  await page.goto('/goals');
  await opener(page).focus();
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first().getByText('••••', { exact: true })).toBeVisible();
  await expect(dialog(page)).not.toContainText('€');
  expect(await dialog(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  const target = remove(rows(page).first());
  for (let stops = 0; stops < 8 && !(await target.evaluate((element) => element === document.activeElement)); stops += 1)
    await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(2);
  await expect(remove(rows(page).first())).toBeFocused();
  expect(bodies(api).map(({ body }) => body)).toEqual([{ bookings: ['long'], goalId: null }]);
  await page.keyboard.press('Escape');
  await expect(opener(page)).toBeFocused();
});
