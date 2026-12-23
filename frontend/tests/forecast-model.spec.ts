import { expect, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import { type ForecastDaysResponse, fixtureAssumptions, fixtureForecastDays, fixtureMe, fixtureModelCash } from './support/fixtures';
import { type ForecastModelApiOptions, forecastModelApi } from './support/forecast-model-api';
import { type MockApi, type MockReply, mockApi } from './support/mock-api';

// The cash forecast of the model on the pages: what it is made from, its
// likely range and its runs.

// Tuesday 15 December 2026, 11:00 in Berlin.
const now = new Date('2026-12-15T10:00:00Z');
const today = '2026-12-15';
const euros = (minor: string) => formatAmount(minor, 'EUR', 'en-DE');
const ok = (json: unknown): MockReply => ({ status: 200, json });
const path = fixtureModelCash(today);
const hiddenAmounts: MockApi = {
  'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
};

const main = (page: Page) => page.getByRole('main');
const summary = (page: Page) => main(page).getByRole('region', { name: 'Net worth in 12 months' });
/** The figure under the summary's stat `label`. */
const stat = (page: Page, label: string) =>
  summary(page)
    .locator('dl > div')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('dd');

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(now);
});

async function openForecast(page: Page, options: Partial<ForecastModelApiOptions> = {}, overrides: MockApi = {}) {
  const api = forecastModelApi({ today, ...options });
  const { writes } = await mockApi(page, { ...api.handlers, ...overrides });
  await page.goto('/forecast');
  await expect(summary(page)).toBeVisible();
  return { api, writes };
}

test.describe('what the forecast is made from', () => {
  test('the model adds the length of its history and its average miss to the summary', async ({ page }) => {
    await openForecast(page, { path: { ...path, historyMonths: 14, accuracy: { forecasts: 6, averageMissMinor: '18050' } } });
    await expect(stat(page, 'Cash history')).toHaveText('14 months');
    await expect(stat(page, 'Average miss after 30 days')).toHaveText(euros('18050'));
  });

  test('without a replayed forecast there is no average miss', async ({ page }) => {
    await openForecast(page, { path: { ...path, historyMonths: 1, accuracy: null } });
    await expect(stat(page, 'Cash history')).toHaveText('1 month');
    await expect(summary(page).locator('dt')).toHaveCount(5);
  });

  test('the averages show neither figure', async ({ page }) => {
    await openForecast(page, { assumptions: { ...fixtureAssumptions(today), spendingBasis: '3m' } });
    await expect(summary(page).locator('dt')).toHaveCount(4);
    await expect(summary(page).getByText('Cash history')).toHaveCount(0);
  });

  test('hidden amounts mask the average miss, not the length of the history', async ({ page }) => {
    await openForecast(page, {}, hiddenAmounts);
    await expect(stat(page, 'Cash history')).toHaveText('3 months');
    await expect(stat(page, 'Average miss after 30 days')).toHaveText('••••');
  });
});

test.describe('the likely range of a day', () => {
  const dayOf = (day: string) => {
    const answer = fixtureForecastDays(day.slice(0, 7), today);
    if (answer.status !== 'ready') throw new Error('The fixture days are always ready.');
    const found = answer.days.find((item: Extract<ForecastDaysResponse, { status: 'ready' }>['days'][number]) => item.day === day);
    if (found === undefined) throw new Error(`The fixture has no ${day}.`);
    return found;
  };
  const openDay = async (page: Page, name: RegExp) => {
    await main(page).getByRole('button', { name }).click();
    return page.getByRole('dialog');
  };

  test('a day of the path shows its range under the projected balance, and today shows none', async ({ page }) => {
    await openForecast(page);
    const { range } = dayOf('2026-12-27');
    const dialog = await openDay(page, /^27 December: /);
    await expect(dialog.getByText(/^Projected balance /)).toBeVisible();
    await expect(
      dialog.getByText(`Likely between ${euros(range?.lowMinor ?? '')} and ${euros(range?.highMinor ?? '')}`, { exact: true }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await openDay(page, /^15 December: /);
    await expect(dialog.getByText(/^Balance today /)).toBeVisible();
    await expect(dialog.getByText(/Likely between/)).toHaveCount(0);
  });

  test('a day after the end of the path shows no range', async ({ page }) => {
    await openForecast(page, { path: { ...path, until: '2026-12-20' } });
    const dialog = await openDay(page, /^27 December: /);
    await expect(dialog.getByText(/^Projected balance /)).toBeVisible();
    await expect(dialog.getByText(/Likely between/)).toHaveCount(0);
  });

  test('hidden amounts mask the range', async ({ page }) => {
    await openForecast(page, {}, hiddenAmounts);
    const dialog = await openDay(page, /^27 December: /);
    await expect(dialog.getByText('Likely between •••• and ••••', { exact: true })).toBeVisible();
  });
});
