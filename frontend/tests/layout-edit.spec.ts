import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CardLayout } from '../src/lib/view-options';
import {
  fixtureCategories,
  fixtureDepotLatest,
  fixtureEmptyOverview,
  fixtureLoginGroup,
  fixtureNotEnoughHistory,
  fixtureOverview,
  fixtureSharedGroup,
  type OverviewResponse,
} from './support/fixtures';
import { fixtureDefaultLayouts, type MockApi, mockApi } from './support/mock-api';
import { cardOf, overlapping, sentLayout, storedViews, viewWrites } from './support/stored-views';

// Edit mode of the card grid against the mocked API: started from the page
// panel, every edit by mouse, keyboard and card menu, announced in the live
// region, saved once on Done, dropped on Cancel and when leaving the page.

const main = (page: Page) => page.getByRole('main');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const toolbar = (page: Page) => main(page).getByRole('region', { name: 'Editing layout' });
const liveRegion = (page: Page) => toolbar(page).getByRole('status');
const gridCard = (page: Page, id: string) => main(page).locator(`[data-card-id="${id}"]`);
const moveHandle = (page: Page, name: string) => main(page).getByRole('button', { name: `Move ${name}`, exact: true });
const optionsButton = (page: Page, name: string) => main(page).getByRole('button', { name: `${name} options`, exact: true });
const resizeHandle = (page: Page, name: string) => main(page).getByRole('slider', { name: `Resize ${name}`, exact: true });

const netWorthRegion = (page: Page) => main(page).getByRole('region', { name: 'Net worth' });
const banksRegion = (page: Page) => main(page).getByRole('region', { name: 'Banks and accounts' });

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('An element has no box.');
  return { top: found.y, bottom: found.y + found.height, left: found.x, right: found.x + found.width, width: found.width };
}

/** Whether Net worth stands beside Banks and accounts, as in the default layout; `false` while either has no box. */
async function besideBanks(page: Page): Promise<boolean> {
  const [netWorth, banks] = await Promise.all([netWorthRegion(page).boundingBox(), banksRegion(page).boundingBox()]);
  return netWorth !== null && banks !== null && Math.abs(netWorth.y - banks.y) < 2 && netWorth.x < banks.x;
}

/** Whether Net worth stands below Banks and accounts; `false` while either has no box. */
async function belowBanks(page: Page): Promise<boolean> {
  const [netWorth, banks] = await Promise.all([netWorthRegion(page).boundingBox(), banksRegion(page).boundingBox()]);
  return netWorth !== null && banks !== null && netWorth.y > banks.y + banks.height;
}

async function center(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('An element has no box.');
  return { x: found.x + found.width / 2, y: found.y + found.height / 2 };
}

/** Presses mouse button 1 on `locator` and moves the pointer by (`dx`, `dy`) in steps, then releases it. */
async function dragBy(page: Page, locator: Locator, dx: number, dy: number) {
  const start = await center(locator);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx / 2, start.y + dy / 2, { steps: 8 });
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 8 });
  await page.mouse.up();
}

/** Waits until the dashboard's cards show their figures, so measured heights hold still. */
async function dashboardSettled(page: Page) {
  await expect(main(page).getByRole('region', { name: 'Coming up' }).getByRole('listitem')).toHaveCount(5);
  await expect(main(page).getByRole('region', { name: 'Recent transactions' }).getByRole('listitem')).toHaveCount(5);
  await expect(netWorthRegion(page).getByRole('img', { name: /^Net worth history/ })).toBeVisible();
  await expect(main(page).getByRole('status', { name: /, loading$/ })).toHaveCount(0);
}

/** The fixture overview's one depot, shared with the user for viewing by the fixture's sharer. */
function sharedDepotGroup(): OverviewResponse['shared'][number] {
  const depot = fixtureLoginGroup().items.find((item) => item.kind === 'depot');
  if (depot?.kind !== 'depot') throw new Error('The login group holds a depot.');
  const { sharedBy } = fixtureSharedGroup;
  const id = '6d4e5f60-7b8c-4d9e-8f01-2a3b4c5d6e7f';
  return { sharedBy, items: [{ ...depot, role: 'viewer', sharedBy, id, displayName: 'Beta Depot', depotNumber: '5550009876' }] };
}

/** Opens the dashboard at 1440 px and enters edit mode from the docked panel. */
async function editDashboard(page: Page, overrides: Partial<MockApi> = {}) {
  const api = await mockApi(page, { ...storedViews(), ...overrides });
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.goto('/');
  await dashboardSettled(page);
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(toolbar(page)).toBeVisible();
  return api;
}

test.describe('on the wide grid', () => {
  test('Edit layout from the panel shows the toolbar and the card controls, and content no longer reacts', async ({ page }) => {
    await editDashboard(page);

    await expect(toolbar(page).getByText('Editing layout', { exact: true })).toBeVisible();
    for (const name of ['Add card', 'Reset layout', 'Cancel', 'Done']) {
      await expect(toolbar(page).getByRole('button', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Cash balance', 'Net worth', 'Banks and accounts', 'Coming up', 'Recent transactions']) {
      await expect(moveHandle(page, name)).toBeVisible();
      await expect(optionsButton(page, name)).toBeVisible();
      await expect(resizeHandle(page, name)).toBeVisible();
    }
    await expect(resizeHandle(page, 'Net worth')).toHaveAttribute('aria-valuetext', '4 of 10 columns, size Medium');
    // The card's own controls are inert.
    expect(await gridCard(page, 'banks').locator('[inert]').count()).toBe(1);
    await expect(panel(page).getByRole('button', { name: 'Edit layout' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('a mouse drag moves Net worth below Banks, saves nothing until Done, and the new order stays after a reload', async ({ page }) => {
    const api = await editDashboard(page);
    const netWorth = await box(gridCard(page, 'net-worth'));
    const banks = await box(gridCard(page, 'banks'));

    await dragBy(page, moveHandle(page, 'Net worth'), banks.left - netWorth.left, banks.bottom - netWorth.top + 8);

    await expect(liveRegion(page)).toHaveText(/^Net worth moved to row \d+, column 5\.$/);
    expect(viewWrites(api.writes)).toEqual([]);

    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect(toolbar(page)).toHaveCount(0);
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    const layout = sentLayout(viewWrites(api.writes)[0]);
    expect(overlapping(layout)).toBe(false);
    expect(cardOf(layout, 'net-worth').y).toBeGreaterThan(cardOf(layout, 'banks').y);
    expect(cardOf(layout, 'net-worth').x).toBe(4);
    expect(layout?.narrow).toEqual(fixtureDefaultLayouts.dashboard.narrow);

    await page.reload();
    await dashboardSettled(page);
    await expect.poll(() => belowBanks(page)).toBe(true);
  });

  test('arrow keys on the move handle move the card one column and keep the focus', async ({ page }) => {
    const api = await editDashboard(page);
    await moveHandle(page, 'Net worth').focus();
    await page.keyboard.press('ArrowRight');

    await expect(liveRegion(page)).toHaveText('Net worth moved to row 2, column 2.');
    await expect(moveHandle(page, 'Net worth')).toBeFocused();
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    const layout = sentLayout(viewWrites(api.writes)[0]);
    expect(cardOf(layout, 'net-worth').x).toBe(1);
    expect(overlapping(layout)).toBe(false);
  });

  test('the card menu moves a card and disables what cannot apply', async ({ page }) => {
    await editDashboard(page);
    await optionsButton(page, 'Net worth').click();
    const menu = page.getByRole('menu');
    for (const name of ['Move up', 'Move down', 'Move left', 'Move right', 'Wider', 'Narrower', 'Taller', 'Shorter', 'Delete']) {
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
    }
    // Delete is the last entry, in the destructive colour.
    await expect(menu.getByRole('menuitem').last()).toHaveText('Delete');
    await expect(menu.getByRole('menuitem').last()).toHaveAttribute('data-variant', 'destructive');
    // At column 1 and its narrowest width, Net worth cannot move left or get narrower.
    await expect(menu.getByRole('menuitem', { name: 'Move left' })).toHaveAttribute('aria-disabled', 'true');
    await expect(menu.getByRole('menuitem', { name: 'Narrower' })).toHaveAttribute('aria-disabled', 'true');
    await menu.getByRole('menuitem', { name: 'Move right' }).click();

    await expect(liveRegion(page)).toHaveText('Net worth moved to row 2, column 2.');
  });

  test('the card menu opens again at once after an entry, while the last one still closes', async ({ page }) => {
    await editDashboard(page);
    const openMenu = page.locator('[role="menu"][data-state="open"]');
    await optionsButton(page, 'Net worth').click();
    // Taller leaves the options button where it is, so the next click lands while the menu animates out.
    await openMenu.getByRole('menuitem', { name: 'Taller' }).click();
    await optionsButton(page, 'Net worth').click();

    await expect(openMenu).toHaveCount(1);
    await openMenu.getByRole('menuitem', { name: 'Shorter' }).click();
    await expect(liveRegion(page)).toHaveText('Net worth set to size Medium.');
  });

  test('dragging the resize handle changes the width in columns', async ({ page }) => {
    const api = await editDashboard(page);
    const trend = await box(gridCard(page, 'cash-balance'));
    const netWorth = await box(gridCard(page, 'net-worth'));
    const banks = await box(gridCard(page, 'banks'));
    const gap = banks.left - netWorth.right;
    const column = (trend.width - 9 * gap) / 10;

    await dragBy(page, resizeHandle(page, 'Net worth'), 2 * (column + gap), 0);

    await expect(liveRegion(page)).toHaveText('Net worth is 6 of 10 columns wide.');
    await expect(resizeHandle(page, 'Net worth')).toHaveAttribute('aria-valuetext', '6 of 10 columns, size Medium');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    const layout = sentLayout(viewWrites(api.writes)[0]);
    expect(cardOf(layout, 'net-worth').w).toBe(6);
    expect(overlapping(layout)).toBe(false);
  });

  test('arrow keys on the resize handle change the width and the size step', async ({ page }) => {
    await editDashboard(page);
    const handle = resizeHandle(page, 'Net worth');
    await handle.focus();

    await page.keyboard.press('ArrowRight');
    await expect(liveRegion(page)).toHaveText('Net worth is 5 of 10 columns wide.');
    await expect(handle).toHaveAttribute('aria-valuetext', '5 of 10 columns, size Medium');
    await expect(handle).toBeFocused();

    await page.keyboard.press('ArrowUp');
    await expect(liveRegion(page)).toHaveText('Net worth set to size Large.');
    await expect(handle).toHaveAttribute('aria-valuetext', '5 of 10 columns, size Large');
  });

  test('Taller in the card menu moves the size step', async ({ page }) => {
    const api = await editDashboard(page);
    await optionsButton(page, 'Net worth').click();
    await page.getByRole('menuitem', { name: 'Taller' }).click();

    await expect(liveRegion(page)).toHaveText('Net worth set to size Large.');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(cardOf(sentLayout(viewWrites(api.writes)[0]), 'net-worth').step).toBe(2);
  });

  test('Delete takes a card off and Add card brings it back', async ({ page }) => {
    const api = await editDashboard(page);
    await optionsButton(page, 'Net worth').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(liveRegion(page)).toHaveText('Net worth card deleted.');
    await expect(moveHandle(page, 'Net worth')).toHaveCount(0);

    await toolbar(page).getByRole('button', { name: 'Add card' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a card' });
    const cashBalance = dialog.getByRole('button', { name: /^Cash balance/ });
    await expect(cashBalance).toHaveAttribute('aria-disabled', 'true');
    await expect(cashBalance).toContainText('On the page');
    await dialog.getByRole('button', { name: 'Net worth', exact: true }).click();

    await expect(dialog).toHaveCount(0);
    await expect(liveRegion(page)).toHaveText('Net worth added.');
    await expect(moveHandle(page, 'Net worth')).toBeVisible();
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    const layout = sentLayout(viewWrites(api.writes)[0]);
    expect(cardOf(layout, 'net-worth').y).toBe(0);
    expect(layout?.narrow[0]).toBe('net-worth');
    expect(overlapping(layout)).toBe(false);
  });

  test('Add card offers each depot the user can see and each own category for one card', async ({ page }) => {
    const overview: OverviewResponse = { ...fixtureOverview, shared: [sharedDepotGroup()] };
    await editDashboard(page, { 'GET /api/overview': () => ({ status: 200, json: overview }) });
    const openAdd = async () => {
      await toolbar(page).getByRole('button', { name: 'Add card' }).click();
      return page.getByRole('dialog', { name: 'Add a card' });
    };
    const catalogue = await openAdd();
    for (const name of ['Account', 'Depot', 'Spending this month', 'Category', 'To sort', 'Net worth forecast']) {
      await expect(catalogue.getByRole('button', { name, exact: true })).toBeVisible();
    }

    await catalogue.getByRole('button', { name: 'Depot', exact: true }).click();
    const depots = page.getByRole('dialog', { name: 'Choose a depot' });
    await expect(depots.getByRole('radiogroup', { name: 'Depot' }).getByRole('radio')).toHaveCount(2);
    await expect(depots.getByRole('radio', { name: 'Alpha Depot' })).toHaveAccessibleDescription(
      'Alpha Household Banking · Depot · ••1234',
    );
    await expect(depots.getByRole('radio', { name: 'Beta Depot' })).toHaveAccessibleDescription('Depot · ••9876');
    await depots.getByRole('radio', { name: 'Beta Depot' }).check();
    await depots.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Beta Depot added.');

    await (await openAdd()).getByRole('button', { name: 'Depot', exact: true }).click();
    await expect(depots.getByRole('radio')).toHaveCount(1);
    await depots.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Alpha Depot added.');

    // Every depot has a card now.
    const without = await openAdd();
    await expect(without.getByRole('button', { name: 'Account', exact: true })).toBeVisible();
    await expect(without.getByRole('button', { name: 'Depot', exact: true })).toHaveCount(0);
    await without.getByRole('button', { name: 'Category', exact: true }).click();
    const categories = page.getByRole('dialog', { name: 'Choose a category' });
    await expect(categories.getByRole('radio')).toHaveCount(5);
    await expect(categories.getByRole('radio', { name: 'Transfer' })).toHaveCount(0);
    await categories.getByRole('radio', { name: 'Housing' }).check();
    await categories.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('Housing added.');
  });

  test('Add card says when the page is full, and lists the cards again once one is deleted', async ({ page }) => {
    const [depot] = sharedDepotGroup().items;
    const [category] = fixtureCategories.categories.filter(({ builtIn }) => builtIn === null);
    if (depot === undefined || category === undefined) throw new Error('The fixtures hold a depot and a category.');
    const idOf = (kind: number, index: number) => `6d4e5f60-7b8c-4d9e-8f0${kind}-2a3b4c5d6e${String(index).padStart(2, '0')}`;
    const depots = Array.from({ length: 9 }, (_, index) => ({ ...depot, id: idOf(1, index), displayName: `Depot ${index}` }));
    const categories = Array.from({ length: 9 }, (_, index) => ({ ...category, id: idOf(2, index), name: `Category ${index}` }));
    const { cards, narrow } = fixtureDefaultLayouts.dashboard;
    const added = [
      ...depots.map(({ id }, index) => ({ id: `depot-${index}`, type: 'depot' as const, x: 0, y: index, w: 5, step: 0, depot: id })),
      ...categories.map(({ id }, index) => ({
        id: `category-${index}`,
        type: 'category' as const,
        x: 5,
        y: index,
        w: 5,
        step: 0,
        category: id,
      })),
    ];
    // 23 cards: one more fills the page.
    const layout = {
      cards: [...cards.map((card) => ({ ...card, y: card.y + depots.length })), ...added],
      narrow: [...narrow, ...added.map(({ id }) => id)],
    };
    const overview = { ...fixtureOverview, shared: [{ ...sharedDepotGroup(), items: depots }] } as OverviewResponse;
    await editDashboard(page, {
      ...storedViews({ dashboard: layout }),
      'GET /api/overview': () => ({ status: 200, json: overview }),
      'GET /api/categories': () => ({ status: 200, json: { categories } }),
      'GET /api/depots/:id/latest': () => ({ status: 200, json: fixtureDepotLatest }),
    });
    const addCard = toolbar(page).getByRole('button', { name: 'Add card' });
    const dialog = page.getByRole('dialog', { name: 'Add a card' });
    await addCard.click();
    await dialog.getByRole('button', { name: 'To sort', exact: true }).click();
    await expect(liveRegion(page)).toHaveText('To sort added.');
    await expect(main(page).locator('[data-card-id]')).toHaveCount(24);

    await addCard.click();
    await expect(dialog).toHaveAccessibleDescription('This page is full. Delete a card to add another.');
    await expect(dialog.getByRole('listitem')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await optionsButton(page, 'To sort').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await addCard.click();
    await expect(dialog.getByRole('button', { name: 'To sort', exact: true })).toBeVisible();
    await expect(dialog.getByText('This page is full.', { exact: false })).toHaveCount(0);
  });

  test('Cancel restores the layout and sends nothing', async ({ page }) => {
    const api = await editDashboard(page);
    await moveHandle(page, 'Net worth').focus();
    await page.keyboard.press('ArrowRight');
    await expect(liveRegion(page)).toHaveText('Net worth moved to row 2, column 2.');

    await toolbar(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(toolbar(page)).toHaveCount(0);
    await expect.poll(() => besideBanks(page)).toBe(true);
    expect(viewWrites(api.writes)).toEqual([]);
  });

  test('Done without an edit leaves edit mode and sends nothing, so the layout stays null', async ({ page }) => {
    const api = await editDashboard(page);
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect(toolbar(page)).toHaveCount(0);

    // The next save is the panel switch's alone, and it still sends `layout: null`.
    await panel(page).getByRole('switch', { name: 'Shade weekends', exact: true }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(sentLayout(viewWrites(api.writes)[0])).toBeNull();
    await expect.poll(() => besideBanks(page)).toBe(true);
  });

  for (const action of ['Done', 'Cancel', 'Reset layout']) {
    test(`${action} gives the focus to the docked panel's Edit layout button`, async ({ page }) => {
      await editDashboard(page);
      await toolbar(page).getByRole('button', { name: action, exact: true }).click();

      await expect(toolbar(page)).toHaveCount(0);
      await expect(panel(page).getByRole('button', { name: 'Edit layout' })).toBeFocused();
    });
  }

  test('Reset layout saves layout null at once, leaves edit mode and shows the default', async ({ page }) => {
    const { cards } = fixtureDefaultLayouts.dashboard;
    const moved: CardLayout = {
      cards: cards.map((card) => (card.id === 'net-worth' ? { ...card, x: 4, y: 2 } : card.id === 'banks' ? { ...card, y: 1 } : card)),
      narrow: fixtureDefaultLayouts.dashboard.narrow,
    };
    const api = await mockApi(page, storedViews({ dashboard: moved }));
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.goto('/');
    await dashboardSettled(page);
    await expect.poll(() => belowBanks(page)).toBe(true);

    await panel(page).getByRole('button', { name: 'Edit layout' }).click();
    await toolbar(page).getByRole('button', { name: 'Reset layout' }).click();

    await expect(toolbar(page)).toHaveCount(0);
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(sentLayout(viewWrites(api.writes)[0])).toBeNull();
    await expect.poll(() => besideBanks(page)).toBe(true);
  });

  test('Reset this page still resets the layout with every other option', async ({ page }) => {
    const { cards } = fixtureDefaultLayouts.dashboard;
    const moved: CardLayout = {
      cards: cards.map((card) => (card.id === 'net-worth' ? { ...card, x: 4, y: 2 } : card)),
      narrow: fixtureDefaultLayouts.dashboard.narrow,
    };
    const api = await mockApi(page, storedViews({ dashboard: moved }));
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.goto('/');
    await dashboardSettled(page);

    await panel(page).getByRole('button', { name: 'Reset this page' }).click();

    await expect.poll(() => viewWrites(api.writes).map(({ method }) => method)).toEqual(['DELETE']);
    await expect.poll(() => besideBanks(page)).toBe(true);
  });

  test('leaving the page mid-edit drops the draft', async ({ page }) => {
    const api = await editDashboard(page);
    await moveHandle(page, 'Net worth').focus();
    await page.keyboard.press('ArrowRight');
    await expect(liveRegion(page)).toHaveText('Net worth moved to row 2, column 2.');

    await page.getByRole('link', { name: 'Categories' }).first().click();
    await expect(page).toHaveURL(/\/categories$/);
    await page.getByRole('link', { name: 'Dashboard' }).first().click();
    await dashboardSettled(page);

    await expect(toolbar(page)).toHaveCount(0);
    await expect.poll(() => besideBanks(page)).toBe(true);
    expect(viewWrites(api.writes)).toEqual([]);
  });

  test('grid items move with a transition in edit mode only, and never under reduced motion', async ({ page }) => {
    const transitionOf = () => gridCard(page, 'net-worth').evaluate((element) => getComputedStyle(element).transitionProperty);
    await mockApi(page, storedViews());
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.goto('/');
    await dashboardSettled(page);
    expect(await transitionOf()).toBe('none');

    await panel(page).getByRole('button', { name: 'Edit layout' }).click();
    await expect(toolbar(page)).toBeVisible();
    expect(await transitionOf()).toContain('transform');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(transitionOf).toBe('none');

    // The library's placeholder, where a dragged card will land, does not glide either.
    const start = await center(moveHandle(page, 'Net worth'));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 40, start.y + 120, { steps: 8 });
    const placeholder = main(page).locator('.react-grid-placeholder');
    await expect(placeholder).toHaveCount(1);
    expect(await placeholder.evaluate((element) => getComputedStyle(element).transitionProperty)).toBe('none');
    await page.mouse.up();
  });
});

const dashboardCardNames: Readonly<Record<string, string>> = {
  'cash-balance': 'Cash balance',
  'net-worth': 'Net worth',
  banks: 'Banks and accounts',
  'coming-up': 'Coming up',
  'recent-transactions': 'Recent transactions',
};
/** The bar above a card in edit mode: the parent of its move handle. */
const editBar = (page: Page, id: string) => moveHandle(page, dashboardCardNames[id] ?? id).locator('..');
const cardFace = (page: Page, id: string) => gridCard(page, id).locator('[data-slot="card"]').first();

for (const coarse of [false, true]) {
  test.describe(coarse ? 'under a coarse pointer' : 'under a fine pointer', () => {
    test.use({ hasTouch: coarse });
    const barHeight = coarse ? 48 : 44;

    /** Per card, whether its edit bar is `barHeight` high and ends above the card itself. */
    async function barsAboveCards(page: Page) {
      const placed: Record<string, boolean> = {};
      for (const id of Object.keys(dashboardCardNames)) {
        const [bar, face] = await Promise.all([box(editBar(page, id)), box(cardFace(page, id))]);
        placed[id] = Math.abs(bar.bottom - bar.top - barHeight) < 0.5 && bar.bottom <= face.top + 0.5;
      }
      return placed;
    }
    const everyCard = Object.fromEntries(Object.keys(dashboardCardNames).map((id) => [id, true]));

    test(`every edit bar is ${barHeight} px high and stands above its card, so no header hides under it`, async ({ page }) => {
      await editDashboard(page);
      await expect.poll(() => barsAboveCards(page)).toEqual(everyCard);
      // Cards side by side show their bars in one line.
      await expect
        .poll(async () => {
          const [netWorth, banks] = await Promise.all([box(editBar(page, 'net-worth')), box(editBar(page, 'banks'))]);
          return Math.abs(netWorth.top - banks.top);
        })
        .toBeLessThan(0.5);

      await page.setViewportSize({ width: 390, height: 1400 });
      await expect(resizeHandle(page, 'Net worth')).toHaveCount(0);
      await expect.poll(() => barsAboveCards(page)).toEqual(everyCard);
    });

    test('no resize handle overlaps the edit bar of its card', async ({ page }) => {
      await editDashboard(page);
      for (const [id, name] of Object.entries(dashboardCardNames)) {
        const [bar, handle] = await Promise.all([box(editBar(page, id)), box(resizeHandle(page, name))]);
        const overlap =
          handle.left < bar.right && bar.left < handle.right && handle.top < bar.bottom - 0.5 && bar.top < handle.bottom - 0.5;
        expect(overlap, `${name}: handle ${JSON.stringify(handle)}, bar ${JSON.stringify(bar)}`).toBe(false);
      }
    });
  });
}

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  /** Moves one finger from `from` to `to` in steps, as a swipe or a touch drag. */
  async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let step = 1; step <= 16; step += 1) {
      const point = { x: from.x + ((to.x - from.x) * step) / 16, y: from.y + ((to.y - from.y) * step) / 16 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }

  /** Opens the dashboard at 390 px wide and `height` high and enters edit mode from the panel sheet. */
  async function editOnPhone(page: Page, height: number) {
    const api = await mockApi(page, storedViews());
    await page.setViewportSize({ width: 390, height });
    await page.goto('/');
    await dashboardSettled(page);
    await page.getByRole('button', { name: 'Toggle page settings' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Edit layout' }).click();
    await expect(toolbar(page)).toBeVisible();
    return api;
  }

  test('a swipe that starts on an edit bar beside the grip scrolls the page and moves no card', async ({ page }) => {
    await editOnPhone(page, 844);
    const name = editBar(page, 'net-worth').getByText('Net worth', { exact: true });
    // The bar's name 600 px down the viewport, so the finger can move 300 px up.
    await name.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().top - 600));
    const start = await center(name);
    // The swipe starts on the bar's name, not on the toolbar or the grip.
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.textContent, start)).toBe('Net worth');
    const before = await page.evaluate(() => window.scrollY);

    await touchDrag(page, start, { x: start.x, y: start.y - 300 });

    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before + 100);
    await expect(liveRegion(page)).not.toContainText('moved');
  });

  test('a touch drag on the grip moves the card in the one-column order', async ({ page }) => {
    // Tall enough that every card stands inside the viewport, where the touch can reach it.
    await editOnPhone(page, 3800);
    const first = await box(gridCard(page, 'cash-balance'));
    const grip = await center(moveHandle(page, 'Recent transactions'));
    const to = { x: grip.x, y: first.top - 20 };

    await touchDrag(page, grip, to);

    await expect(liveRegion(page)).toHaveText('Recent transactions moved to position 1 of 5.');
  });
});

for (const width of [390, 1440]) {
  test(`at ${width} px the toolbar stays under the header while the page scrolls to its end`, async ({ page }) => {
    await mockApi(page, storedViews());
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await dashboardSettled(page);
    if (width < 1280) {
      await page.getByRole('button', { name: 'Toggle page settings' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Edit layout' }).click();
    } else {
      await panel(page).getByRole('button', { name: 'Edit layout' }).click();
    }
    await expect(toolbar(page)).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    await expect(toolbar(page).getByRole('button', { name: 'Done', exact: true })).toBeInViewport();
    // Below the 56 px header, not under it.
    expect((await box(toolbar(page))).top).toBeGreaterThanOrEqual(56);
  });
}

test('a user without an own bank account saves only the cards the page shows', async ({ page }) => {
  const overview = { ...fixtureOverview, banks: [], shared: [sharedDepotGroup()] };
  const api = await mockApi(page, { ...storedViews(), 'GET /api/overview': () => ({ status: 200, json: overview }) });
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.goto('/');
  await expect(netWorthRegion(page)).toBeVisible();
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(moveHandle(page, 'Coming up')).toHaveCount(0);
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a card' });
  await expect(dialog.getByRole('button', { name: /^Cash balance/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Depot', exact: true })).toBeVisible();
  for (const name of [/^Coming up/, /^Recent transactions/, /^Account/, /^Spending/, /^Category/, /^To sort/, /^Net worth forecast/]) {
    await expect(dialog.getByRole('button', { name })).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
  // The closing dialog gives the focus back a moment later, which would close a menu opened before that.
  await expect(toolbar(page).getByRole('button', { name: 'Add card' })).toBeFocused();
  // Done saves only after an edit.
  await optionsButton(page, 'Net worth').click();
  await page.getByRole('menuitem', { name: 'Taller' }).click();
  await expect(liveRegion(page)).toHaveText('Net worth set to size Large.');

  await toolbar(page).getByRole('button', { name: 'Done' }).click();

  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(layout?.cards.map(({ id }) => id).sort()).toEqual(['banks', 'cash-balance', 'net-worth']);
  expect([...(layout?.narrow ?? [])].sort()).toEqual(['banks', 'cash-balance', 'net-worth']);
  expect(overlapping(layout)).toBe(false);
});

test('at 390 px the menu and dragging change only the one-column order', async ({ page }) => {
  const api = await mockApi(page, storedViews());
  // Tall enough that every card stands inside the viewport, where the mouse can reach it.
  await page.setViewportSize({ width: 390, height: 3800 });
  await page.goto('/');
  await dashboardSettled(page);
  await page.getByRole('button', { name: 'Toggle page settings' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit layout' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(toolbar(page)).toBeVisible();
  await expect(resizeHandle(page, 'Net worth')).toHaveCount(0);

  await optionsButton(page, 'Banks and accounts').click();
  const menu = page.getByRole('menu');
  for (const name of ['Move up', 'Move down', 'Taller', 'Shorter', 'Delete']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  for (const name of ['Move left', 'Move right', 'Wider', 'Narrower']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
  }
  await menu.getByRole('menuitem', { name: 'Move up' }).click();
  await expect(liveRegion(page)).toHaveText('Banks and accounts moved to position 2 of 5.');

  const first = await box(gridCard(page, 'cash-balance'));
  const recent = await box(gridCard(page, 'recent-transactions'));
  await dragBy(page, moveHandle(page, 'Recent transactions'), 0, first.top - recent.top - 20);
  await expect(liveRegion(page)).toHaveText('Recent transactions moved to position 1 of 5.');
  expect(viewWrites(api.writes)).toEqual([]);

  await toolbar(page).getByRole('button', { name: 'Done' }).click();
  // Without a docked panel the page heading takes the focus.
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeFocused();
  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(layout?.cards).toEqual(fixtureDefaultLayouts.dashboard.cards);
  expect(layout?.narrow).toEqual(['recent-transactions', 'cash-balance', 'banks', 'net-worth', 'coming-up']);
});

test.describe('Add card shows only while a card can be added', () => {
  const addCard = (page: Page) => toolbar(page).getByRole('button', { name: 'Add card' });

  for (const { path, name } of [
    { path: '/categories', name: 'Transactions' },
    { path: '/forecast', name: 'Month by month' },
  ]) {
    test(`${path} holds every card by default: the button comes with a delete and goes with the add`, async ({ page }) => {
      await mockApi(page, storedViews());
      await page.setViewportSize({ width: 1440, height: 1400 });
      await page.goto(path);
      await expect(main(page).getByRole('region', { name })).toBeVisible();
      await panel(page).getByRole('button', { name: 'Edit layout' }).click();
      await expect(toolbar(page)).toBeVisible();
      await expect(addCard(page)).toHaveCount(0);

      await optionsButton(page, name).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await expect(moveHandle(page, name)).toHaveCount(0);
      await expect(addCard(page)).toBeFocused();

      await addCard(page).click();
      await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name, exact: true }).click();
      await expect(liveRegion(page)).toHaveText(`${name} added.`);
      await expect(addCard(page)).toHaveCount(0);
      await expect(optionsButton(page, name)).toBeFocused();
    });
  }

  test('on the dashboard it waits for the categories once they are all that is left, and keeps the focus off the page body', async ({
    page,
  }) => {
    // Every single card and every account and depot stands on the page, and one category has a card.
    const [group] = fixtureOverview.banks;
    const account = group?.items.find((item) => item.kind === 'account');
    const [category] = fixtureCategories.categories.filter(({ builtIn }) => builtIn === null);
    if (group === undefined || account === undefined || category === undefined) throw new Error('The fixtures hold a bank and a category.');
    const { cards, narrow } = fixtureDefaultLayouts.dashboard;
    const added = [
      { id: 'account-1', type: 'account' as const, x: 0, w: 5, step: 0, account: account.id },
      { id: 'month-spending', type: 'monthSpending' as const, x: 0, w: 5, step: 0 },
      { id: 'to-sort', type: 'toSort' as const, x: 0, w: 4, step: 0 },
      { id: 'net-worth-forecast', type: 'netWorthForecast' as const, x: 0, w: 5, step: 0 },
    ].map((card, y) => ({ ...card, y }));
    const layout = {
      cards: [...added, ...cards.map((card) => ({ ...card, y: card.y + added.length }))],
      narrow: [...added.map(({ id }) => id), ...narrow],
    };
    let answer = () => {};
    const read = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await mockApi(page, {
      ...storedViews({ dashboard: layout }),
      'GET /api/overview': () => ({ status: 200, json: { ...fixtureOverview, banks: [{ ...group, items: [account] }], shared: [] } }),
      'GET /api/categories': async () => {
        await read;
        return { status: 200, json: { categories: [category] } };
      },
    });
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.goto('/');
    await expect(banksRegion(page)).toBeVisible();
    await panel(page).getByRole('button', { name: 'Edit layout' }).click();
    await expect(toolbar(page)).toBeVisible();
    await expect(addCard(page)).toHaveCount(0);

    answer();
    await expect(addCard(page)).toBeVisible();
    await addCard(page).click();
    await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: 'Category', exact: true }).click();
    await page.getByRole('dialog', { name: 'Choose a category' }).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(liveRegion(page)).toHaveText(`${category.name} added.`);
    await expect(addCard(page)).toHaveCount(0);
    await expect(optionsButton(page, category.name)).toBeFocused();
  });
});

test.describe('Edit layout is unavailable', () => {
  test('during the first run', async ({ page }) => {
    await mockApi(page, { 'GET /api/overview': () => ({ status: 200, json: fixtureEmptyOverview }) });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(main(page).getByRole('button', { name: 'Add bank' }).first()).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Edit layout' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('while the forecast has not enough history, and not once it is ready', async ({ page }) => {
    await mockApi(page, { 'GET /api/forecast': () => ({ status: 200, json: fixtureNotEnoughHistory }) });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/forecast');
    await expect(
      main(page)
        .getByText(/not enough history/i)
        .first(),
    ).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Edit layout' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('not on a ready forecast, whose panel starts with the Layout section', async ({ page }) => {
    const api = await mockApi(page, storedViews());
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/forecast');
    await expect(main(page).getByRole('region', { name: 'Month by month' })).toBeVisible();
    await expect(panel(page).getByRole('heading', { level: 2 }).first()).toHaveText('Layout');
    const edit = panel(page).getByRole('button', { name: 'Edit layout' });
    await expect(edit).not.toHaveAttribute('aria-disabled', 'true');
    await edit.click();
    await optionsButton(page, 'Forecast summary').click();
    await page.getByRole('menuitem', { name: 'Taller' }).click();
    await expect(liveRegion(page)).toHaveText('Forecast summary set to size Large.');
    await toolbar(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => viewWrites(api.writes).length).toBe(1);
    expect(sentLayout(viewWrites(api.writes)[0])?.cards.map(({ id }) => id)).toEqual(['summary', 'months', 'calendar']);
  });
});

test('the Categories panel starts with the Layout section', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/categories');
  await expect(panel(page).getByRole('heading', { level: 2 }).first()).toHaveText('Layout');
  await expect(panel(page).getByRole('button', { name: 'Edit layout' })).not.toHaveAttribute('aria-disabled', 'true');
});

test('a page without cards offers Edit layout, and Add card fills it', async ({ page }) => {
  const api = await mockApi(page, storedViews({ dashboard: { cards: [], narrow: [] } }));
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.goto('/');
  await expect(main(page).getByText('No cards on this page.', { exact: true })).toBeVisible();

  await main(page).getByRole('button', { name: 'Edit layout' }).click();
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  await page.getByRole('dialog', { name: 'Add a card' }).getByRole('button', { name: 'Net worth', exact: true }).click();
  await expect(liveRegion(page)).toHaveText('Net worth added.');
  await toolbar(page).getByRole('button', { name: 'Done' }).click();

  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(layout?.cards.map(({ id, x, y }) => ({ id, x, y }))).toEqual([{ id: 'net-worth', x: 0, y: 0 }]);
  await expect(netWorthRegion(page)).toBeVisible();
});
