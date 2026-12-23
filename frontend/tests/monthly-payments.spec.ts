import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import { fixtureMe, fixtureModelCash, fixturePayments } from './support/fixtures';
import { type ForecastModelApi, type ForecastModelApiOptions, forecastModelApi } from './support/forecast-model-api';
import { type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The panel's monthly payments: the list, the choices on it and what follows
// them in the calendar and in Coming up.

// Tuesday 15 December 2026, 11:00 in Berlin.
const now = new Date('2026-12-15T10:00:00Z');
const today = '2026-12-15';
const signedEuros = (minor: string) => `${BigInt(minor) > 0n ? '+' : ''}${formatAmount(minor, 'EUR', 'en-DE')}`;
const internalError: MockReply = { status: 500, json: { error: 'internalError' } };
const insurance = 'Testversicherung Household and Liability Insurance AG';
const idOf = (name: string) => fixturePayments.find((payment) => payment.name === name)?.id ?? '';

const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const section = (page: Page) => panel(page).getByRole('region', { name: 'Monthly payments' });
const rows = (page: Page) => section(page).getByRole('listitem');
const row = (page: Page, name: string) => section(page).getByRole('listitem', { name, exact: true });
const menuOf = (page: Page, name: string) => section(page).getByRole('button', { name: `Actions for ${name}`, exact: true });
const day = (page: Page, name: RegExp) => page.getByRole('main').getByRole('button', { name });
const names = (page: Page) => rows(page).locator('[data-slot="item-title"]');
const choices = (writes: readonly MockRequest[]) =>
  writes
    .filter(({ path }) => path.startsWith('/api/forecast/recurring/'))
    .map(({ method, path, body }) => [method, path.split('/').at(-1), body]);

const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');

/** Gives the forecast a new path, so that the page shows when it has read the forecast again after a write. */
function changeForecast(api: ForecastModelApi) {
  api.startSyncRun();
  api.endRun({ ...fixtureModelCash(today), historyMonths: 14 });
}
const forecastReadAgain = (page: Page) => expect(panel(page).getByText('Model from 14 months of balances', { exact: true })).toBeVisible();

/** A wait that lasts until the test releases it. */
function hold() {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release: () => release() };
}

async function openPanel(
  page: Page,
  options: Partial<ForecastModelApiOptions> = {},
  overrides: MockApi | ((api: ForecastModelApi) => MockApi) = {},
) {
  const api = forecastModelApi({ today, ...options });
  await page.clock.setFixedTime(now);
  await page.setViewportSize({ width: 1440, height: 1200 });
  const { writes } = await mockApi(page, { ...api.handlers, ...(typeof overrides === 'function' ? overrides(api) : overrides) });
  await page.goto('/forecast');
  await expect(section(page)).toBeVisible();
  return { api, writes };
}

async function choose(page: Page, name: string, item: string) {
  await menuOf(page, name).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('the section lists the payments of the cash accounts between Assumptions and Planned events, dismissed ones last', async ({
  page,
}) => {
  await openPanel(page);
  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText([
    'Layout',
    'Horizon',
    'Spending basis',
    'Assumptions',
    'Monthly payments',
    'Planned events',
  ]);
  await expect(names(page)).toHaveText(['Rent', insurance, 'Salary', 'Old gym']);
  await expect(row(page, 'Rent').getByText('Day 1', { exact: true })).toBeVisible();
  await expect(row(page, 'Rent').getByText(signedEuros('-90000'), { exact: true })).toBeVisible();
  await expect(row(page, 'Salary').getByText('Day 27 · Confirmed', { exact: true })).toBeVisible();
  await expect(row(page, 'Salary').getByText(signedEuros('210000'), { exact: true })).toBeVisible();
  await expect(row(page, 'Old gym').getByText('Dismissed', { exact: true })).toBeVisible();
});

test('without a payment on the cash accounts the section says so', async ({ page }) => {
  await openPanel(page, { payments: fixturePayments.filter(({ cash }) => !cash) });
  await expect(section(page).getByText('No monthly payments found', { exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test('hidden amounts mask the payments', async ({ page }) => {
  await openPanel(
    page,
    {},
    { 'GET /api/auth/me': () => ({ status: 200, json: { ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } } }) },
  );
  await expect(row(page, 'Rent').getByText('••••', { exact: true })).toBeVisible();
  await expect(section(page)).not.toContainText('€');
});

test('a choice shows in the list, the calendar and Coming up, keeps the focus on its row, and can be taken back', async ({ page }) => {
  const styles: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) styles.push(message.text());
  });
  const { writes } = await openPanel(page);
  await expect(day(page, /^20 December: Testversicherung/)).toBeVisible();

  await menuOf(page, insurance).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Confirm', 'Dismiss']);
  await page.getByRole('menuitem', { name: 'Dismiss' }).click();
  await expect(names(page)).toHaveText(['Rent', 'Salary', 'Old gym', insurance]);
  await expect(row(page, insurance).getByText('Dismissed', { exact: true })).toBeVisible();
  await expect(menuOf(page, insurance)).toBeFocused();
  await expect(day(page, /^20 December: no scheduled payments/)).toBeVisible();

  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem')).toHaveText(['Restore']);
  await page.keyboard.press('Enter');
  await expect(names(page)).toHaveText(['Rent', insurance, 'Salary', 'Old gym']);
  await expect(menuOf(page, insurance)).toBeFocused();
  await expect(day(page, /^20 December: Testversicherung/)).toBeVisible();

  await choose(page, 'Rent', 'Confirm');
  await expect(row(page, 'Rent').getByText('Day 1 · Confirmed', { exact: true })).toBeVisible();
  await expect(menuOf(page, 'Rent')).toBeFocused();
  await menuOf(page, 'Rent').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Dismiss', 'Undo confirmation']);
  await page.getByRole('menuitem', { name: 'Undo confirmation' }).click();
  await expect(row(page, 'Rent').getByText('Day 1', { exact: true })).toBeVisible();
  expect(choices(writes)).toEqual([
    ['PUT', idOf(insurance), { choice: 'dismissed' }],
    ['DELETE', idOf(insurance), undefined],
    ['PUT', idOf('Rent'), { choice: 'confirmed' }],
    ['DELETE', idOf('Rent'), undefined],
  ]);
  // The page's policy refuses the style element of a menu that locks scrolling.
  expect(styles).toEqual([]);

  await choose(page, 'Salary', 'Dismiss');
  await expect.poll(() => choices(writes).length).toBe(5);
  await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Dashboard' }).click();
  const comingUp = page.getByRole('main').getByRole('region', { name: 'Coming up' });
  await expect(comingUp.getByRole('listitem', { name: insurance }).first()).toBeVisible();
  await expect(comingUp.getByRole('listitem', { name: 'Salary' })).toHaveCount(0);
});

test('a payment that leaves the list with its choice hands the focus to the next one', async ({ page }) => {
  await openPanel(page, { keptByChoice: [idOf('Salary'), idOf('Old gym')] });
  await choose(page, 'Salary', 'Undo confirmation');
  await expect(names(page)).toHaveText(['Rent', insurance, 'Old gym']);
  await expect(menuOf(page, 'Old gym')).toBeFocused();
  await choose(page, 'Old gym', 'Restore');
  await expect(names(page)).toHaveText(['Rent', insurance]);
  await expect(menuOf(page, insurance)).toBeFocused();
});

test('a user who clicks elsewhere while a choice is being saved keeps the focus there', async ({ page }) => {
  const { held, release } = hold();
  const { api } = await openPanel(page, {}, (model) => ({
    'DELETE /api/forecast/recurring/:id': async (request) => {
      await held;
      changeForecast(model);
      return model.handlers['DELETE /api/forecast/recurring/:id']?.(request) ?? internalError;
    },
  }));
  const menuFocused = () => page.evaluate(() => document.activeElement?.getAttribute('data-payment') ?? null);
  await choose(page, 'Salary', 'Undo confirmation');
  await expect(row(page, 'Salary').getByText('Day 27', { exact: true })).toBeVisible();
  await expect(menuOf(page, 'Salary')).toBeFocused();
  // Plain text takes no focus itself, so the page's body has it.
  await row(page, 'Rent').getByText('Day 1', { exact: true }).click();
  expect(await menuFocused()).toBeNull();
  release();
  await forecastReadAgain(page);
  expect(api.payments().find(({ name }) => name === 'Salary')?.choice).toBeNull();
  expect(await menuFocused()).toBeNull();
});

/** Holds the write that dismisses Rent until `release`; it then fails. */
function heldRent() {
  const { held, release } = hold();
  const overrides = (model: ForecastModelApi): MockApi => ({
    'PUT /api/forecast/recurring/:id': async (request) => {
      if (request.params.id !== idOf('Rent')) return model.handlers['PUT /api/forecast/recurring/:id']?.(request) ?? internalError;
      await held;
      return internalError;
    },
    'DELETE /api/forecast/recurring/:id': (request) => {
      changeForecast(model);
      return model.handlers['DELETE /api/forecast/recurring/:id']?.(request) ?? internalError;
    },
  });
  return { release, overrides };
}
const rentFailed = `Rent was not changed. ${messageFor('internalError')}`;

test('a choice shows at once and goes back with a toast when the write fails, also with another choice behind it', async ({ page }) => {
  const { release, overrides } = heldRent();
  const { api } = await openPanel(page, {}, overrides);
  await choose(page, 'Rent', 'Dismiss');
  await expect(names(page)).toHaveText([insurance, 'Salary', 'Rent', 'Old gym']);
  // This one waits behind the dismissal and succeeds after it has failed.
  await choose(page, insurance, 'Confirm');
  release();
  await expect(toast(page).getByText(rentFailed, { exact: true })).toBeVisible();
  await expect(names(page)).toHaveText(['Rent', insurance, 'Salary', 'Old gym']);
  await expect(row(page, 'Rent').getByText('Day 1', { exact: true })).toBeVisible();
  await expect.poll(() => api.payments().find(({ name }) => name === insurance)?.choice).toBe('confirmed');
});

test('Restore right after a dismissal that fails reports the dismissal only and leaves no choice', async ({ page }) => {
  const { release, overrides } = heldRent();
  const { writes } = await openPanel(page, {}, overrides);
  await choose(page, 'Rent', 'Dismiss');
  await expect(row(page, 'Rent').getByText('Dismissed', { exact: true })).toBeVisible();
  await choose(page, 'Rent', 'Restore');
  release();
  await expect(toast(page).getByText(rentFailed, { exact: true })).toBeVisible();
  await forecastReadAgain(page);
  expect(choices(writes).map(([method]) => method)).toEqual(['PUT', 'DELETE']);
  await expect(toast(page).getByText(messageFor('notFound'))).toHaveCount(0);
  await expect(row(page, 'Rent').getByText('Day 1', { exact: true })).toBeVisible();
  await expect(menuOf(page, 'Rent')).toBeFocused();
});
