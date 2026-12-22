import { expect, type Locator, type Page, test } from '@playwright/test';
import type { DashboardViewOptions } from '../src/lib/view-options';
import {
  type DepotHolding,
  type DepotLatestResponse,
  fixtureDepotId,
  fixtureDepotLatest,
  fixtureLoginGroup,
  fixtureMe,
  fixtureOverview,
  fixtureSharedGroup,
  type OverviewResponse,
} from './support/fixtures';
import { categoryApi, fixtureDefaultLayouts, type MockApi, type MockReply, mockApi } from './support/mock-api';
import { cardOf, sentLayout, storedViews, viewWrites } from './support/stored-views';

// The dashboard's cards under Add card against the mocked API on a pinned
// 14 Dec 2026: each is added, changes its item and its size step, and shows the
// figure of its source page, its empty, partial and error states and hidden
// amounts.

const today = '2026-12-14';
const now = new Date(`${today}T10:00:00+01:00`);

const main = (page: Page) => page.getByRole('main');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const toolbar = (page: Page) => main(page).getByRole('region', { name: 'Editing layout' });
const liveRegion = (page: Page) => toolbar(page).getByRole('status');
const region = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true });

const ok = (json: unknown): MockReply => ({ status: 200, json });
const failed: MockReply = { status: 500, json: { error: 'unexpectedError' } };
const hiddenAmounts: MockApi = {
  'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
};

type DashboardLayout = NonNullable<DashboardViewOptions['layout']>;
type AddedCard = Omit<DashboardLayout['cards'][number], 'x' | 'y'>;

/** `added` above the default dashboard, one per row. */
function layoutWith(...added: AddedCard[]): DashboardLayout {
  const { cards, narrow } = fixtureDefaultLayouts.dashboard;
  return {
    cards: [...added.map((card, y) => ({ x: 0, y, ...card })), ...cards.map((card) => ({ ...card, y: card.y + added.length }))],
    narrow: [...added.map(({ id }) => id), ...narrow],
  };
}

async function openDashboard(page: Page, layout: DashboardLayout | null, overrides: MockApi = {}, day = now) {
  await page.clock.setFixedTime(day);
  const views = layout === null ? storedViews() : storedViews({ dashboard: layout });
  const api = await mockApi(page, { ...views, ...categoryApi({ today }).handlers, ...overrides });
  await page.setViewportSize({ width: 1440, height: 1600 });
  await page.goto('/');
  await expect(region(page, 'Net worth')).toBeVisible();
  return api;
}

async function startEditing(page: Page) {
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(toolbar(page)).toBeVisible();
}

/** Adds a card of the type called `type` in edit mode, on `item` when the type asks for one, and saves. */
async function addCard(page: Page, type: string, item?: string) {
  await startEditing(page);
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: type, exact: true }).click();
  if (item !== undefined) {
    const picker = page.getByRole('dialog');
    await picker.getByRole('radio', { name: item, exact: true }).check();
    await picker.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await expect(liveRegion(page)).toHaveText(`${item ?? type} added.`);
  await toolbar(page).getByRole('button', { name: 'Done' }).click();
  await expect(toolbar(page)).toHaveCount(0);
}

/** Picks `entry` from the menu of the card called `name`. */
async function chooseInMenu(page: Page, name: string, entry: string) {
  await main(page)
    .getByRole('button', { name: `${name} options`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

const texts = (locator: Locator) => locator.allTextContents();

test.describe('Depot', () => {
  const depotCard = (step = 1, depot = fixtureDepotId): AddedCard => ({ id: 'depot-1', type: 'depot', w: 5, step, depot });
  const sharedDepotId = '6d4e5f60-7b8c-4d9e-8f01-2a3b4c5d6e7f';

  const latest =
    (change: Partial<DepotLatestResponse>): MockApi[string] =>
    () =>
      ok({ ...fixtureDepotLatest, ...change } as DepotLatestResponse);

  /** The first fixture holding, changed. */
  function holdingWith(change: Partial<DepotHolding>): DepotHolding {
    const [first] = fixtureDepotLatest.holdings;
    if (first === undefined) throw new Error('The fixture statement has holdings.');
    return { ...first, quantityKind: 'units', ...change };
  }

  /** The fixture overview with the depot's item changed. */
  function overviewWith(change: object): OverviewResponse {
    const banks = fixtureOverview.banks.map((group) => ({
      ...group,
      items: group.items.map((item) => (item.kind === 'depot' ? { ...item, ...change } : item)),
    }));
    return { ...fixtureOverview, banks: banks as OverviewResponse['banks'] };
  }

  const holdings = (page: Page, name = 'Alpha Depot') => region(page, name).getByRole('listitem');

  test('shows the value of Banks and accounts and the holdings, largest first', async ({ page }) => {
    const api = await openDashboard(page, null);
    await addCard(page, 'Depot', 'Alpha Depot');
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'depot-1')).toMatchObject({ depot: fixtureDepotId, w: 5, step: 1 });

    const card = region(page, 'Alpha Depot');
    await expect(card.getByText('Alpha Household Banking · Depot · ••1234')).toBeVisible();
    await expect(card.getByText('€18,432.10', { exact: true })).toBeVisible();
    await expect(region(page, 'Banks and accounts').getByText('€18,432.10', { exact: true })).toBeVisible();
    await expect(card.getByText('as of 12 Dec', { exact: true })).toBeVisible();
    expect(await texts(holdings(page))).toEqual([
      'Example World ETF12.5 units€11,527.50',
      'Example Energy Shares40 units€4,123.10',
      'Example Small Caps ETF1 unit€1,769.00',
      'Example Bond 20301,000 nominal€1,012.50',
    ]);
    await expect(card.getByText(/more holding/)).toHaveCount(0);
  });

  test('each size step lists more of 40 holdings, and Change depot shows another depot', async ({ page }) => {
    const depot = fixtureLoginGroup().items.find((item) => item.kind === 'depot');
    if (depot?.kind !== 'depot') throw new Error('The login group holds a depot.');
    const { sharedBy } = fixtureSharedGroup;
    const shared = { ...depot, role: 'viewer' as const, sharedBy, id: sharedDepotId, displayName: 'Beta Depot', depotNumber: '5550009876' };
    const many = Array.from({ length: 40 }, (_, index) =>
      holdingWith({ position: index + 1, name: `Holding ${index + 1}`, value: { amountMinor: String(100_000 - index), currency: 'EUR' } }),
    );
    const api = await openDashboard(page, layoutWith(depotCard(0)), {
      'GET /api/overview': () => ok({ ...fixtureOverview, shared: [{ sharedBy, items: [shared] }] } satisfies OverviewResponse),
      'GET /api/depots/:id/latest': ({ params }) =>
        ok(params.id === sharedDepotId ? fixtureDepotLatest : { ...fixtureDepotLatest, holdings: many }),
    });
    // In edit mode the content is inert, so its rows are found by markup.
    const card = main(page).locator('[data-card-id="depot-1"]');
    await expect(holdings(page)).toHaveCount(3);
    await expect(region(page, 'Alpha Depot').getByText('37 more holdings', { exact: true })).toBeVisible();

    await startEditing(page);
    await chooseInMenu(page, 'Alpha Depot', 'Taller');
    await expect(card.locator('li')).toHaveCount(8);
    await expect(card.getByText('32 more holdings', { exact: true })).toBeVisible();
    await chooseInMenu(page, 'Alpha Depot', 'Taller');
    await expect(card.locator('li')).toHaveCount(40);
    await expect(card.getByText(/more holding/)).toHaveCount(0);

    await chooseInMenu(page, 'Alpha Depot', 'Change depot');
    const picker = page.getByRole('dialog', { name: 'Choose a depot' });
    await expect(picker.getByRole('radio')).toHaveCount(1);
    await picker.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Alpha Depot changed to Beta Depot.');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'depot-1')).toMatchObject({ depot: sharedDepotId, step: 2 });
    await expect(region(page, 'Beta Depot').getByText('Depot · ••9876')).toBeVisible();
    await expect(holdings(page, 'Beta Depot')).toHaveCount(4);
  });

  test('a holding without a name shows its ISIN or WKN, one without a value comes last, and quantities keep every digit', async ({
    page,
  }) => {
    await openDashboard(page, layoutWith(depotCard()), {
      // Without a value for each holding the overview has none for the depot.
      'GET /api/overview': () => ok(overviewWith({ value: null, gain: null, paidIn: null })),
      'GET /api/depots/:id/latest': latest({
        holdings: [
          holdingWith({ position: 1, name: 'No price', value: null }),
          holdingWith({ position: 2, name: null, isin: null, wkn: 'A0TEST', quantity: '0.000001' }),
          holdingWith({ position: 3, name: null, quantity: '12345678901234567.123456789', value: { amountMinor: '900', currency: 'EUR' } }),
        ],
      }),
    });
    await expect(holdings(page)).toHaveCount(3);
    expect(await texts(holdings(page))).toEqual([
      'A0TEST0.000001 units€1,012.50',
      'XX000000000112,345,678,901,234,567.123456789 units€9.00',
      'No price1,000 unitsNo value',
    ]);
    await expect(region(page, 'Alpha Depot').getByText('as of 12 Dec', { exact: true })).toBeVisible();
  });

  test('quantities follow the locale', async ({ page }) => {
    await openDashboard(page, layoutWith(depotCard()), {
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, locale: 'de-DE' } }),
      'GET /api/depots/:id/latest': latest({ holdings: [holdingWith({ quantity: '1234.5' })] }),
    });
    await expect(holdings(page)).toContainText('1.234,5 units');
  });

  test('says when the depot was never synced and when its statement lists no holdings', async ({ page }) => {
    let synced = false;
    const none = { value: null, gain: null, paidIn: null, lastCompleteSync: null };
    await openDashboard(page, layoutWith(depotCard()), {
      'GET /api/overview': () =>
        ok(overviewWith(synced ? { value: { amountMinor: '0', currency: 'EUR', statementDate: '2026-12-12' } } : none)),
      'GET /api/depots/:id/latest': (request) => latest({ holdings: [], ...(synced ? {} : { statement: null }) })(request),
    });
    const card = region(page, 'Alpha Depot');
    await expect(card.getByText('Not synced yet.', { exact: true })).toBeVisible();
    await expect(card.getByText(/^as of/)).toHaveCount(0);

    synced = true;
    await page.reload();
    await expect(card.getByText('No holdings.', { exact: true })).toBeVisible();
    await expect(card.getByText('€0.00', { exact: true })).toBeVisible();
  });

  test('a failed read shows the error beside the value, and Try again reads again', async ({ page }) => {
    let failing = true;
    await openDashboard(page, layoutWith(depotCard()), {
      'GET /api/depots/:id/latest': () => (failing ? failed : ok(fixtureDepotLatest)),
    });
    const card = region(page, 'Alpha Depot');
    await expect(card.getByRole('alert')).toContainText('Holdings could not be loaded', { timeout: 15_000 });
    await expect(card.getByText('€18,432.10', { exact: true })).toBeVisible();
    failing = false;
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(holdings(page)).toHaveCount(4);
    await expect(card.getByRole('alert')).toHaveCount(0);
  });

  test('hidden amounts mask the value, the holdings and their quantities', async ({ page }) => {
    await openDashboard(page, layoutWith(depotCard()), hiddenAmounts);
    await expect(holdings(page)).toHaveCount(4);
    expect((await texts(holdings(page)))[0]).toBe('Example World ETF•••• units••••');
    expect((await texts(holdings(page)))[3]).toBe('Example Bond 2030•••• nominal••••');
    expect(await region(page, 'Alpha Depot').textContent()).not.toMatch(/€|12\.5|1,000/);
  });

  test('a stored card whose depot the overview no longer lists shows nothing and asks for nothing', async ({ page }) => {
    let asked = 0;
    await openDashboard(page, layoutWith(depotCard(1, sharedDepotId)), {
      'GET /api/depots/:id/latest': () => {
        asked += 1;
        return ok(fixtureDepotLatest);
      },
    });
    await expect(main(page).locator('[data-card-id="net-worth"]')).toBeVisible();
    await expect(main(page).locator('[data-card-id="depot-1"]')).toHaveCount(0);
    expect(asked).toBe(0);
  });
});
