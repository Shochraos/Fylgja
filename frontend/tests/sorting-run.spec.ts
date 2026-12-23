import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { fixtureCategories, fixtureEntries, fixtureLogin, fixtureOverview } from './support/fixtures';
import { fixtureDefaultLayouts, type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';
import { type SortingApi, type SortingApiOptions, sortingApi } from './support/sorting-api';
import { storedViews } from './support/stored-views';

// The panel's Automatic categories on a pinned 18 Nov 2026, and the runs that
// the Categories page and the dashboard follow to their end.

const today = '2026-11-18';
const november = fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today);
const internalError: MockReply = { status: 500, json: { error: 'internalError' } };
const housing = fixtureCategories.categories.find(({ name }) => name === 'Housing')?.id ?? '';

function idOf(text: string): string {
  const entry = november.find((item) => item.kind === 'booked' && item.description === text);
  if (entry?.kind !== 'booked') throw new Error(`No booked entry "${text}".`);
  return entry.id;
}

const rentSet = { set: { [idOf('Rent November')]: { categoryId: housing, source: 'payee' } } } as const;
const rentSuggested = { suggested: { [idOf('Rent November')]: housing } };

const section = (page: Page) => page.getByRole('region', { name: 'Automatic categories' });
const toggle = (page: Page) => section(page).getByRole('switch', { name: 'Sort new bookings' });
const sortButton = (page: Page) => section(page).getByRole('button', { name: 'Sort older bookings', exact: true });
const busyButton = (page: Page) => section(page).getByRole('button', { name: 'Sorting older bookings', exact: true });
const dialog = (page: Page) => page.getByRole('alertdialog', { name: 'Sort older bookings' });
const table = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Transactions' });
const rent = (page: Page) => table(page).getByRole('row', { name: /Rent November/ });
const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
const runs = (writes: readonly MockRequest[]) => writes.filter(({ path }) => path === '/api/categories/sorting/run').length;
const expectToast = (page: Page, text: string) => expect(toast(page).getByText(text, { exact: true })).toBeVisible();

/** The default dashboard below a To sort card. */
const toSortDashboard = storedViews({
  dashboard: {
    cards: [
      { id: 'to-sort', type: 'toSort', x: 0, y: 0, w: 4, step: 0 },
      ...fixtureDefaultLayouts.dashboard.cards.map((card) => ({ ...card, y: card.y + 1 })),
    ],
    narrow: ['to-sort', ...fixtureDefaultLayouts.dashboard.narrow],
  },
});
const toSort = (page: Page) => page.getByRole('main').getByRole('region', { name: 'To sort' });
const expectToSort = (page: Page, count: number) =>
  expect(toSort(page).getByText(`${count} bookings without a category`, { exact: true })).toBeVisible();

/** Every read of the sorting state that the page sends from now on. */
function sortingReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && request.url().endsWith('/api/categories/sorting')) reads.push(request.url());
  });
  return reads;
}

/** The page reads the sorting state every second while a run goes, and no more after it. */
async function expectNoPolling(page: Page, reads: readonly string[]) {
  await page.waitForTimeout(300);
  const before = reads.length;
  await page.waitForTimeout(2_500);
  expect(reads.length).toBe(before);
}

async function openPage(page: Page, options: Partial<SortingApiOptions> = {}, override: (api: SortingApi) => MockApi = () => ({})) {
  const api = sortingApi({ today, ...options });
  await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
  const { writes } = await mockApi(page, { ...api.handlers, ...override(api) });
  await page.goto('/categories');
  await expect(table(page).getByRole('table')).toBeVisible();
  return { api, writes };
}

/** Asks for a run and waits until the API has taken `count` requests. */
async function askForRun(page: Page, writes: readonly MockRequest[], count = 1) {
  await sortButton(page).click();
  await dialog(page).getByRole('button', { name: 'Sort', exact: true }).click();
  await expect.poll(() => runs(writes)).toBe(count);
}

test.describe('beside the docked panel', () => {
  test.use({ viewport: { width: 1440, height: 1200 } });

  test('the switch saves at once, removes the suggestions and goes back when the write fails', async ({ page }) => {
    let failing = false;
    let release: () => void = () => {};
    const { writes } = await openPage(page, { sorted: rentSuggested, state: { payees: 12 } }, ({ handlers }) => ({
      'PATCH /api/categories/sorting': async (request) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return failing ? internalError : (handlers['PATCH /api/categories/sorting']?.(request) ?? internalError);
      },
    }));
    const patches = () => writes.filter(({ method, path }) => method === 'PATCH' && path === '/api/categories/sorting');
    const suggestion = rent(page).getByRole('button', { name: /^Move / });
    await expect(section(page).getByText('12 of 20 payees sorted', { exact: true })).toBeVisible();
    await expect(section(page).getByText('Suggestions are not available')).toHaveCount(0);
    await expect(suggestion).toBeVisible();
    await expect(sortButton(page)).toBeVisible();

    await toggle(page).click();
    await expect.poll(() => patches().length).toBe(1);
    // The answer is still held back.
    await expect(toggle(page)).not.toBeChecked();
    await expect(sortButton(page)).toHaveCount(0);
    release();
    await expect(suggestion).toHaveCount(0);
    await expect(toggle(page)).not.toBeChecked();

    failing = true;
    await toggle(page).click();
    await expect.poll(() => patches().length).toBe(2);
    await expect(toggle(page)).toBeChecked();
    release();
    await expectToast(page, `Automatic categories were not switched on. ${messageFor('internalError')}`);
    await expect(toggle(page)).not.toBeChecked();
    expect(patches().map(({ body }) => body)).toEqual([{ enabled: false }, { enabled: true }]);
  });

  test('a saved switch stays where it is when the state cannot be read afterwards', async ({ page }) => {
    let failedReads = 0;
    let saved = false;
    await openPage(page, {}, ({ handlers }) => ({
      'PATCH /api/categories/sorting': (request) => {
        saved = true;
        return handlers['PATCH /api/categories/sorting']?.(request) ?? internalError;
      },
      'GET /api/categories/sorting': (request) => {
        if (!saved) return handlers['GET /api/categories/sorting']?.(request) ?? internalError;
        failedReads += 1;
        return internalError;
      },
    }));
    await toggle(page).click();
    // The read and its two retries; the write counts as running until then.
    await expect.poll(() => failedReads, { timeout: 15_000 }).toBe(3);
    await page.waitForTimeout(300);
    await expect(toggle(page)).not.toBeChecked();
  });

  test('the section stands between the categories and Charts, says what is missing, and reads its state again after a choice', async ({
    page,
  }) => {
    let reads = 0;
    let failing = true;
    await openPage(page, { state: { model: 'unavailable' } }, ({ handlers }) => ({
      'GET /api/categories/sorting': (request) => {
        reads += 1;
        return failing ? internalError : (handlers['GET /api/categories/sorting']?.(request) ?? internalError);
      },
    }));
    const headings = page.getByRole('complementary', { name: 'Page settings' }).getByRole('heading', { level: 2 });
    await expect(headings).toHaveText(['Layout', 'Categories', 'Automatic categories', 'Charts']);
    await expect(section(page).getByRole('alert')).toContainText('Automatic categories could not be loaded', { timeout: 15_000 });
    failing = false;
    await section(page).getByRole('button', { name: 'Try again' }).click();
    await expect(section(page).getByText('Suggestions are not available', { exact: true })).toBeVisible();
    await expect(section(page).getByText(/payees sorted/)).toHaveCount(0);

    const before = reads;
    await rent(page)
      .getByRole('button', { name: /^Add a category to / })
      .click();
    await page.getByRole('option', { name: 'Housing' }).click();
    await expectToast(page, 'Moved to Housing');
    await expect.poll(() => reads).toBeGreaterThan(before);
  });

  test('without a bank account of the user’s own there is no section and no read of it', async ({ page }) => {
    const reads: string[] = [];
    page.on('request', (request) => reads.push(new URL(request.url()).pathname));
    await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
    const banks = fixtureOverview.banks.map((group) => ({ ...group, items: group.items.filter(({ kind }) => kind !== 'account') }));
    const shared = fixtureOverview.shared.map((group) => ({ ...group, items: group.items.filter(({ role }) => role !== 'owner') }));
    await mockApi(page, {
      ...sortingApi({ today }).handlers,
      'GET /api/overview': () => ({ status: 200, json: { ...fixtureOverview, banks, shared } }),
    });
    await page.goto('/categories');
    await expect(table(page).getByText('No bank accounts of your own')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Charts' })).toBeVisible();
    await expect(section(page)).toHaveCount(0);
    await page.goto('/');
    await expect(page.getByRole('main').getByRole('region', { name: 'Net worth', exact: true })).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(reads).not.toContain('/api/categories/sorting');
  });

  test('the dashboard follows a run that the Categories page asked for to its end, without a toast', async ({ page }) => {
    const reads = sortingReads(page);
    const { api, writes } = await openPage(page, {}, () => toSortDashboard);
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Dashboard' }).click();
    await expectToSort(page, 9);
    api.endRun(rentSet);
    await expectToSort(page, 8);
    await expectNoPolling(page, reads);
    expect(await toast(page).count()).toBe(0);
  });

  test('the dashboard follows a run that outlives its sync', async ({ page }) => {
    let syncing = true;
    const api = sortingApi({ today });
    const reads = sortingReads(page);
    await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
    await mockApi(page, {
      ...api.handlers,
      ...toSortDashboard,
      'GET /api/bank-logins': () => ({ status: 200, json: { logins: [fixtureLogin(syncing ? 'syncing' : 'synced')] } }),
    });
    await page.goto('/');
    await expectToSort(page, 9);
    await expect.poll(() => reads.length).toBe(1);
    api.startSyncRun();
    syncing = false;
    // The read after the sync and two of the polling: the bookings have been read again by then.
    await expect.poll(() => reads.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
    await expectToSort(page, 9);
    api.endRun(rentSet);
    await expectToSort(page, 8);
    await expectNoPolling(page, reads);
    expect(await toast(page).count()).toBe(0);
  });

  test('a run that ends while the dashboard opens still refreshes it', async ({ page }) => {
    let holding = false;
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { api, writes } = await openPage(page, {}, ({ handlers }) => ({
      ...toSortDashboard,
      'GET /api/categories/sorting': async (request) => {
        if (holding) await released;
        return handlers['GET /api/categories/sorting']?.(request) ?? internalError;
      },
    }));
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    holding = true;
    await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Dashboard' }).click();
    await expectToSort(page, 9);
    api.endRun(rentSet);
    release();
    await expectToSort(page, 8);
  });

  test('Sort older bookings asks first, and a run that ended before the first read still tells its result', async ({ page }) => {
    const { writes } = await openPage(page, {}, (api) => ({
      'POST /api/categories/sorting/run': async (request) => {
        const reply = await api.handlers['POST /api/categories/sorting/run']?.(request);
        api.endRun({ counts: { set: 0, suggested: 0 } });
        return reply ?? internalError;
      },
    }));
    await sortButton(page).click();
    await expect(dialog(page)).toContainText('Fylgja sorts bookings without a category, also from past months.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(sortButton(page)).toBeFocused();
    expect(runs(writes)).toBe(0);
    await askForRun(page, writes);
    await expectToast(page, 'Nothing to sort');
    await expect(sortButton(page)).toBeFocused();
    expect(await toast(page).count()).toBe(1);
  });

  test('a run that fails and a request that is refused both say so', async ({ page }) => {
    let refusing = false;
    const { api, writes } = await openPage(page, {}, ({ handlers }) => ({
      'POST /api/categories/sorting/run': (request) =>
        refusing ? internalError : (handlers['POST /api/categories/sorting/run']?.(request) ?? internalError),
    }));
    await askForRun(page, writes);
    await expect(busyButton(page)).toHaveAttribute('aria-disabled', 'true');
    api.endRun('failed');
    await expectToast(page, 'Bookings could not be sorted');
    await expect(sortButton(page)).not.toHaveAttribute('aria-disabled');
    await toast(page).press('Escape');
    await expect(toast(page)).toHaveCount(0);

    refusing = true;
    await askForRun(page, writes, 2);
    await expectToast(page, 'Bookings could not be sorted');
    await expect(sortButton(page)).not.toHaveAttribute('aria-disabled');
  });

  test('a run that the server forgot is told as one that failed, not with the figures of the run before', async ({ page }) => {
    const { api, writes } = await openPage(page, { state: { ranAt: '2026-11-17T09:00:00.000Z', set: 214, suggested: 31 } });
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    api.restart();
    await expectToast(page, 'Bookings could not be sorted');
    await expect(sortButton(page)).toBeVisible();
  });

  test('a run that ended between two reads refreshes the table, and the first read of a visit refreshes nothing', async ({ page }) => {
    let syncing = true;
    let runEnds = false;
    let listReads = 0;
    let listed: () => void = () => {};
    const { api } = await openPage(page, { state: { ranAt: '2026-11-17T09:00:00.000Z' } }, ({ handlers, endRun }) => ({
      'GET /api/bank-logins': () => ({ status: 200, json: { logins: [fixtureLogin(syncing ? 'syncing' : 'synced')] } }),
      'GET /api/transactions': async (request) => {
        listReads += 1;
        const reply = await handlers['GET /api/transactions']?.(request);
        listed();
        return reply ?? internalError;
      },
      'GET /api/categories/sorting': async (request) => {
        if (runEnds) {
          runEnds = false;
          await afterSync;
          endRun(rentSet);
        }
        return handlers['GET /api/categories/sorting']?.(request) ?? internalError;
      },
    }));
    await expect(sortButton(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(listReads).toBe(1);

    const afterSync = new Promise<void>((resolve) => {
      listed = resolve;
    });
    api.startSyncRun();
    runEnds = true;
    syncing = false;
    await expect(rent(page).getByText('Automatic', { exact: true }).filter({ visible: true })).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    expect(listReads).toBe(3);
    expect(await toast(page).count()).toBe(0);
  });

  test('a run that outlives its sync refreshes the table without a toast', async ({ page }) => {
    let syncing = true;
    const { api } = await openPage(page, {}, () => ({
      'GET /api/bank-logins': () => ({ status: 200, json: { logins: [fixtureLogin(syncing ? 'syncing' : 'synced')] } }),
    }));
    await expect(sortButton(page)).toBeVisible();
    api.startSyncRun();
    syncing = false;
    await expect(busyButton(page)).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
    api.endRun(rentSet);
    await expect(rent(page).getByText('Automatic', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(sortButton(page)).toBeVisible();
    expect(await toast(page).count()).toBe(0);
  });

  test('a run asked for while another goes tells its own figures once both have ended', async ({ page }) => {
    const { api, writes } = await openPage(page);
    await expect(sortButton(page)).toBeVisible();
    // The page does not know of this one yet.
    api.startSyncRun();
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    const read = page.waitForResponse((response) => response.url().endsWith('/api/categories/sorting'));
    api.endRun({ ...rentSet, counts: { set: 5, suggested: 0 } });
    await read;
    // What the first one sorted shows while the second one goes.
    await expect(rent(page).getByText('Automatic', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(busyButton(page)).toBeVisible();
    expect(await toast(page).count()).toBe(0);
    api.endRun({ counts: { set: 0, suggested: 31 } });
    await expectToast(page, '0 sorted, 31 suggested');
  });

  test('leaving the page drops the toast, and coming back shows the current state', async ({ page }) => {
    let listReads = 0;
    const { api, writes } = await openPage(page, {}, ({ handlers }) => ({
      'GET /api/transactions': (request) => {
        listReads += 1;
        return handlers['GET /api/transactions']?.(request) ?? internalError;
      },
    }));
    await askForRun(page, writes);
    await expect(busyButton(page)).toBeVisible();
    const views = page.getByRole('navigation', { name: 'Views' });
    await views.getByRole('link', { name: 'Goals' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Goals');
    api.endRun(rentSet);
    listReads = 0;
    await views.getByRole('link', { name: 'Categories' }).click();
    await expect(rent(page).getByText('Automatic', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(sortButton(page)).toBeVisible();
    // Once on the way in and once more, because the run was still going when the page was left.
    await expect.poll(() => listReads).toBe(2);
    await page.waitForTimeout(500);
    expect(listReads).toBe(2);
    expect(await toast(page).count()).toBe(0);
  });
});

test('on a phone the sheet can close during the run, and its end refreshes the table and shows the figures', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { api, writes } = await openPage(page, { sorted: rentSuggested });
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await askForRun(page, writes);
  await expect(busyButton(page)).toBeFocused();
  await page.getByRole('button', { name: 'Close page settings' }).click();
  await expect(section(page)).toHaveCount(0);
  api.endRun({ ...rentSet, counts: { set: 1214, suggested: 31 } });
  await expectToast(page, `${new Intl.NumberFormat('en-DE').format(1214)} sorted, 31 suggested`);
  await expect(rent(page).getByText('Automatic', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await expect(sortButton(page)).toBeVisible();
});
