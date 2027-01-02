import { expect, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import {
  type ForecastDaysResponse,
  fixtureAssumptions,
  fixtureForecastDays,
  fixtureLogin,
  fixtureMe,
  fixtureModelCash,
} from './support/fixtures';
import { type ForecastModelApi, type ForecastModelApiOptions, forecastModelApi } from './support/forecast-model-api';
import { defaultMockApi, type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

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

async function openForecast(
  page: Page,
  options: Partial<ForecastModelApiOptions> = {},
  overrides: MockApi | ((api: ForecastModelApi) => MockApi) = {},
) {
  const api = forecastModelApi({ today, ...options });
  const { writes } = await mockApi(page, { ...api.handlers, ...(typeof overrides === 'function' ? overrides(api) : overrides) });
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

const basis = (page: Page) => page.getByRole('region', { name: 'Spending basis' });
const choice = (page: Page, name: string) => basis(page).getByRole('radio', { name, exact: true });
const updateButton = (page: Page) => basis(page).getByRole('button', { name: 'Update forecast', exact: true });
const busyButton = (page: Page) => basis(page).getByRole('button', { name: 'Updating forecast', exact: true });
const noAnswer = (page: Page) => basis(page).getByText('The model did not answer', { exact: true });

test.describe('the automatic basis', () => {
  test('Automatic stands first and says what makes the cash forecast; an average takes the model and its button away', async ({ page }) => {
    const { api } = await openForecast(page, { path: { ...path, historyMonths: 14 } });
    await expect(basis(page).getByRole('radio')).toHaveCount(4);
    await expect(basis(page).getByRole('radio').first()).toHaveAccessibleName('Automatic');
    await expect(choice(page, 'Automatic')).toBeChecked();
    await expect(choice(page, 'Automatic')).toHaveAccessibleDescription('Model from 14 months of balances');
    await expect(updateButton(page)).toBeVisible();

    await choice(page, 'Last month').click();
    await expect(choice(page, 'Last month')).toBeChecked();
    await expect(updateButton(page)).toHaveCount(0);
    await expect(summary(page).getByText('Cash history')).toHaveCount(0);
    expect(api.forecast.assumptions().spendingBasis).toBe('lastMonth');
    // Without the model's path in the answer, Automatic names the longest average.
    await expect(choice(page, 'Automatic')).toHaveAccessibleDescription('Average of the last 3 months');

    await choice(page, 'Automatic').click();
    await expect(choice(page, 'Automatic')).toBeChecked();
    await expect(choice(page, 'Automatic')).toHaveAccessibleDescription('Model from 14 months of balances');
    await expect(updateButton(page)).toBeVisible();
  });

  test('while the model is off, Automatic uses the longest average and offers no run', async ({ page }) => {
    await openForecast(page, { state: { enabled: false, failed: true } });
    await expect(choice(page, 'Automatic')).toBeChecked();
    await expect(choice(page, 'Automatic')).toHaveAccessibleDescription('Average of the last 3 months');
    await expect(summary(page).locator('dt')).toHaveCount(4);
    await page.waitForLoadState('networkidle');
    await expect(updateButton(page)).toHaveCount(0);
    await expect(noAnswer(page)).toHaveCount(0);
  });
});

/** A sync of the fixture login that ends when the test says so. */
const syncOf = () => {
  let syncing = true;
  const handlers: MockApi = {
    'GET /api/bank-logins': () => ({ status: 200, json: { logins: [fixtureLogin(syncing ? 'syncing' : 'synced')] } }),
  };
  return {
    handlers,
    end: () => {
      syncing = false;
    },
  };
};

test.describe('the monthly income', () => {
  const assumption = (page: Page, name: string) => page.getByRole('region', { name: 'Assumptions' }).getByRole('textbox', { name });
  const income = (page: Page) => assumption(page, 'Monthly income');
  const investmentReturn = (page: Page) => assumption(page, 'Investment return per year');
  const assumptions = { ...fixtureAssumptions(today), monthlyIncomeMinor: '250000' };

  test('the model takes the field and the income in the summary away, and an average brings both back', async ({ page }) => {
    const says = (text: string) => expect(summary(page).getByText(text, { exact: true })).toBeVisible();
    await openForecast(page, { assumptions });
    await expect(investmentReturn(page)).toBeVisible();
    await expect(income(page)).toHaveCount(0);
    await says('Estimate if you keep spending like in the last 3 months with a 5 % return a year');
    await choice(page, 'Last month').click();
    await expect(income(page)).toHaveValue('2,500.00');
    await says(`Estimate if you keep spending like last month, with ${euros('250000')} income a month and a 5 % return a year`);
    await choice(page, 'Automatic').click();
    await expect(income(page)).toHaveCount(0);
    await says('Estimate if you keep spending like in the last 3 months with a 5 % return a year');
  });

  test('the field shows while the model is off', async ({ page }) => {
    await openForecast(page, { assumptions, state: { enabled: false } });
    await expect(income(page)).toHaveValue('2,500.00');
  });

  test('the field waits for the forecast instead of showing and going again', async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { handlers } = forecastModelApi({ today, assumptions });
    await mockApi(page, {
      ...handlers,
      'GET /api/forecast': async (request) => {
        await held;
        return handlers['GET /api/forecast']?.(request) ?? { status: 500 };
      },
    });
    await page.goto('/forecast');
    await expect(investmentReturn(page)).toBeVisible();
    expect(await income(page).count()).toBe(0);
    release();
    await expect(choice(page, 'Automatic')).toBeChecked();
    expect(await income(page).count()).toBe(0);
  });

  test('a forecast of the model that arrives while the user types leaves the field until the focus leaves it', async ({ page }) => {
    const sync = syncOf();
    const { api } = await openForecast(page, { assumptions, path: null }, sync.handlers);
    await income(page).fill('3000');
    api.startSyncRun();
    sync.end();
    await expect(busyButton(page)).toBeVisible({ timeout: 10_000 });
    api.endRun({ ...path, historyMonths: 14 });
    await expect(stat(page, 'Cash history')).toHaveText('14 months');
    await expect(income(page)).toBeFocused();
    await expect(income(page)).toHaveValue('3000');
    await page.keyboard.press('Tab');
    await expect(investmentReturn(page)).toBeFocused();
    await expect(income(page)).toHaveCount(0);
    await expect.poll(() => api.forecast.assumptions().monthlyIncomeMinor).toBe('300000');
  });
});

test.describe('the runs', () => {
  const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
  const expectToast = (page: Page, text: string) => expect(toast(page).getByText(text, { exact: true })).toBeVisible();
  const runs = (writes: readonly MockRequest[]) => writes.filter((write) => write.path === '/api/forecast/model/run').length;
  const longer = { ...path, historyMonths: 14 };
  const comingUp = (page: Page) => main(page).getByRole('region', { name: 'Coming up' }).getByRole('listitem').first();
  /** Every read of `pathname` that the page sends from now on. */
  const readsOf = (page: Page, pathname: string) => {
    const reads: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'GET' && new URL(request.url()).pathname === pathname) reads.push(pathname);
    });
    return reads;
  };
  /** The state is read every second while a run goes. After it, neither the state nor the forecast is read any more. */
  const expectQuiet = async (page: Page, ...reads: readonly (readonly string[])[]) => {
    await page.waitForTimeout(300);
    const before = reads.map(({ length }) => length);
    await page.waitForTimeout(2_500);
    expect(reads.map(({ length }) => length)).toEqual(before);
  };
  /** Asks for a run and waits until the API has taken `count` requests. */
  const askForRun = async (page: Page, writes: readonly MockRequest[], count = 1) => {
    await updateButton(page).click();
    await expect.poll(() => runs(writes)).toBe(count);
  };
  test('Update forecast stays busy until the run ends, then the page reads the forecast once and says so', async ({ page }) => {
    const states = readsOf(page, '/api/forecast/model');
    const forecasts = readsOf(page, '/api/forecast');
    const { api, writes } = await openForecast(page);
    await askForRun(page, writes);
    await expect(busyButton(page)).toHaveAttribute('aria-disabled', 'true');
    await expect(busyButton(page)).toBeFocused();
    expect(await toast(page).count()).toBe(0);
    const before = forecasts.length;
    api.endRun(longer);
    await expectToast(page, 'Forecast updated');
    await expect(stat(page, 'Cash history')).toHaveText('14 months');
    await expect(updateButton(page)).toBeFocused();
    await expectQuiet(page, states, forecasts);
    expect(forecasts.length).toBe(before + 1);
  });

  test('a run that fails and a request that is refused both say so, and the next good run clears the line', async ({ page }) => {
    let refusing = false;
    const { api, writes } = await openForecast(page, {}, ({ handlers }) => ({
      'POST /api/forecast/model/run': (request) =>
        refusing
          ? { status: 500, json: { error: 'internalError' } }
          : (handlers['POST /api/forecast/model/run']?.(request) ?? { status: 500 }),
    }));
    await expect(updateButton(page)).toBeVisible();
    await expect(noAnswer(page)).toHaveCount(0);
    await askForRun(page, writes);
    api.endRun('failed');
    await expectToast(page, 'Forecast could not be updated');
    await expect(noAnswer(page)).toBeVisible();
    // The last path stays in use.
    await expect(stat(page, 'Cash history')).toHaveText('3 months');

    await askForRun(page, writes, 2);
    api.endRun(longer);
    await expectToast(page, 'Forecast updated');
    await expect(noAnswer(page)).toHaveCount(0);

    refusing = true;
    await askForRun(page, writes, 3);
    await expectToast(page, 'Forecast could not be updated');
    await expect(updateButton(page)).not.toHaveAttribute('aria-disabled');
  });

  test('a request after an admin has switched the model off fails and takes the button away', async ({ page }) => {
    const { api, writes } = await openForecast(page);
    await expect(updateButton(page)).toBeVisible();
    api.switchOff();
    await askForRun(page, writes);
    await expectToast(page, 'Forecast could not be updated');
    await expect(updateButton(page)).toHaveCount(0);
    await expect(summary(page).getByText('Cash history')).toHaveCount(0);
  });

  test('on a phone the sheet can close during the run, and its end still updates the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { api, writes } = await openForecast(page);
    await page.getByRole('button', { name: 'Toggle page settings' }).click();
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    await page.getByRole('button', { name: 'Close page settings' }).click();
    await expect(basis(page)).toHaveCount(0);
    api.endRun(longer);
    await expectToast(page, 'Forecast updated');
    await expect(stat(page, 'Cash history')).toHaveText('14 months');
  });

  test('a run asked for on an earlier visit ends without a toast, on the dashboard and back on the Forecast page', async ({ page }) => {
    const upcoming = readsOf(page, '/api/forecast/upcoming');
    const views = page.getByRole('navigation', { name: 'Views' });
    const { api, writes } = await openForecast(page);
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    await views.getByRole('link', { name: 'Dashboard' }).click();
    await expect(comingUp(page)).toBeVisible();
    const before = upcoming.length;
    api.endRun(path);
    await expect.poll(() => upcoming.length).toBe(before + 1);

    await views.getByRole('link', { name: 'Forecast' }).click();
    await askForRun(page, writes, 2);
    await expect(busyButton(page)).toBeVisible();
    await views.getByRole('link', { name: 'Goals' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Goals');
    api.endRun(longer);
    await views.getByRole('link', { name: 'Forecast' }).click();
    await expect(stat(page, 'Cash history')).toHaveText('14 months');
    await expect(updateButton(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await toast(page).count()).toBe(0);
  });

  test('the Forecast page follows the run after a sync without a toast', async ({ page }) => {
    const sync = syncOf();
    const { api } = await openForecast(page, { path: null }, sync.handlers);
    await expect(updateButton(page)).toBeVisible();
    await expect(summary(page).getByText('Cash history')).toHaveCount(0);
    api.startSyncRun();
    sync.end();
    await expect(busyButton(page)).toBeVisible({ timeout: 10_000 });
    api.endRun(longer);
    await expect(stat(page, 'Cash history')).toHaveText('14 months');
    expect(await toast(page).count()).toBe(0);
  });

  test('the dashboard follows the run after a sync without a toast', async ({ page }) => {
    const sync = syncOf();
    const api = forecastModelApi({ today });
    const states = readsOf(page, '/api/forecast/model');
    const upcoming = readsOf(page, '/api/forecast/upcoming');
    await mockApi(page, { ...api.handlers, ...sync.handlers });
    await page.goto('/');
    await expect(comingUp(page)).toBeVisible();
    await expect.poll(() => states.length).toBe(1);
    api.startSyncRun();
    sync.end();
    // The read after the sync and two of the polling: the forecast has been read again by then.
    await expect.poll(() => states.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
    const afterSync = upcoming.length;
    api.endRun(longer);
    await expect.poll(() => upcoming.length).toBe(afterSync + 1);
    await expectQuiet(page, states, upcoming);
    expect(await toast(page).count()).toBe(0);
  });

  test.describe('after a change of the trend accounts', () => {
    /** The dashboard, whose saves wait for `release` while `holding`. A saved change has its run ended before the page can read the state. */
    const openDashboard = async (page: Page, model: (api: ForecastModelApi) => MockApi = () => ({})) => {
      const api = forecastModelApi({ today });
      const saveView = defaultMockApi['PUT /api/preferences/views/:page'];
      const saves = { holding: false, waiting: [] as (() => void)[], answered: 0 };
      const states = readsOf(page, '/api/forecast/model');
      const upcoming = readsOf(page, '/api/forecast/upcoming');
      await page.setViewportSize({ width: 1440, height: 1200 });
      await mockApi(page, {
        ...api.handlers,
        ...model(api),
        'PUT /api/preferences/views/:page': async (request) => {
          if (saves.holding) await new Promise<void>((resolve) => saves.waiting.push(resolve));
          saves.answered += 1;
          return saveView?.(request) ?? { status: 500 };
        },
      });
      await page.goto('/');
      await expect(comingUp(page)).toBeVisible();
      await expect.poll(() => states.length).toBe(1);
      const release = () => {
        saves.holding = false;
        for (const answer of saves.waiting.splice(0)) answer();
      };
      return { api, saves, release, states, upcoming };
    };
    const savings = (page: Page) =>
      page.getByRole('group', { name: 'Accounts in the trend' }).getByRole('checkbox', { name: 'Alpha Savings Account' });

    test('the page reads the state only once the change is saved, and follows its run without a toast', async ({ page }) => {
      const { api, saves, release, states, upcoming } = await openDashboard(page);
      saves.holding = true;
      await savings(page).click();
      await expect.poll(() => saves.waiting.length).toBe(1);
      await expectQuiet(page, states);
      expect(states.length).toBe(1);
      api.startSyncRun();
      const before = states.length;
      release();
      await expect.poll(() => states.length).toBeGreaterThanOrEqual(before + 2);
      const duringRun = upcoming.length;
      api.endRun(longer);
      await expect.poll(() => upcoming.length).toBe(duringRun + 1);
      await expectQuiet(page, states, upcoming);
      expect(await toast(page).count()).toBe(0);
    });

    test('a run that ends before the page has ever read the state still brings the forecast', async ({ page }) => {
      let first = true;
      const { saves, release, states, upcoming } = await openDashboard(page, ({ handlers }) => ({
        'GET /api/forecast/model': (request) => {
          if (!first) return handlers['GET /api/forecast/model']?.(request) ?? { status: 500 };
          first = false;
          return new Promise<MockReply>(() => {});
        },
      }));
      saves.holding = true;
      await savings(page).click();
      await expect.poll(() => saves.waiting.length).toBe(1);
      await expectQuiet(page, states, upcoming);
      const before = upcoming.length;
      release();
      await expect.poll(() => upcoming.length).toBe(before + 1);
    });

    test('a save that is still under way when the user opens the Forecast page is followed there', async ({ page }) => {
      const readView = defaultMockApi['GET /api/preferences/views/:page'];
      let changed = false;
      const { api, saves, release, states } = await openDashboard(page, () => ({
        // The Forecast page's own read of the options is still open when the save ends.
        'GET /api/preferences/views/:page': (request) =>
          changed && request.params.page === 'dashboard' ? new Promise<MockReply>(() => {}) : (readView?.(request) ?? { status: 500 }),
      }));
      saves.holding = true;
      changed = true;
      await savings(page).click();
      await expect.poll(() => saves.waiting.length).toBe(1);
      await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Forecast' }).click();
      await expect(updateButton(page)).toBeVisible();
      // The page's own first read of the state must not be the one that sees the run.
      await expectQuiet(page, states);
      api.startSyncRun();
      const before = states.length;
      release();
      await expect.poll(() => states.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(before + 2);
      api.endRun(longer);
      await expect(stat(page, 'Cash history')).toHaveText('14 months');
    });

    test('a change that is taken back while its save waits counts too, and another option does not', async ({ page }) => {
      const { saves, release, states, upcoming } = await openDashboard(page);
      await page.getByRole('switch', { name: 'Compare with last month' }).click();
      await expect.poll(() => saves.answered).toBe(1);
      await expectQuiet(page, states, upcoming);
      expect(states.length).toBe(1);

      // The first change stores the accounts by name, so that the later two end where they began. Coming up is read for the
      // new accounts at once and again after the save.
      const beforeChange = upcoming.length;
      await savings(page).click();
      await expect.poll(() => upcoming.length).toBe(beforeChange + 2);
      await expectQuiet(page, states, upcoming);

      saves.holding = true;
      const wasChecked = await savings(page).isChecked();
      await savings(page).click();
      await expect(savings(page)).toBeChecked({ checked: !wasChecked });
      await savings(page).click();
      await expect(savings(page)).toBeChecked({ checked: wasChecked });
      await expectQuiet(page, states, upcoming);
      const before = upcoming.length;
      release();
      await expect.poll(() => saves.answered).toBe(4);
      await expect.poll(() => upcoming.length).toBe(before + 1);
    });
  });
});
