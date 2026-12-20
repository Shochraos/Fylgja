import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CardLayout, ViewPage } from '../src/lib/view-options';
import { fixtureEmptyOverview, fixtureNotEnoughHistory, fixtureOverview, type ViewOptionsResponse } from './support/fixtures';
import { defaultMockApi, fixtureDefaultLayouts, type MockApi, type MockRequest, mockApi } from './support/mock-api';

// Edit mode of the card grid against the mocked API: started from the page
// panel, every edit by mouse, keyboard and card menu, announced in the live
// region, saved once on Done, dropped on Cancel and when leaving the page.

type LayoutCard = CardLayout['cards'][number];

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

/**
 * The view-option routes with state: a save is what the next read answers, a reset goes back to the defaults, and
 * `initial` is a stored layout per page before any save.
 */
function storedViews(initial: Partial<Record<ViewPage, CardLayout>> = {}): MockApi {
  const read = defaultMockApi['GET /api/preferences/views/:page'];
  if (read === undefined) throw new Error('The default mock reads no view options.');
  const stored = new Map<string, unknown>();
  const layouts = new Map<string, CardLayout>(Object.entries(initial));
  return {
    'GET /api/preferences/views/:page': async (request) => {
      const reply = await read(request);
      const viewPage = request.params.page ?? '';
      if (reply.status !== 200) return reply;
      const answer = reply.json as ViewOptionsResponse;
      const saved = stored.get(viewPage);
      const layout = layouts.get(viewPage);
      const options = saved ?? (layout === undefined ? answer.options : { ...answer.options, layout });
      return { ...reply, json: { ...answer, options } };
    },
    'PUT /api/preferences/views/:page': ({ params, body }) => {
      stored.set(params.page ?? '', body);
      return { status: 200, json: { options: body } };
    },
    'DELETE /api/preferences/views/:page': ({ params }) => {
      stored.delete(params.page ?? '');
      layouts.delete(params.page ?? '');
      return { status: 204 };
    },
  };
}

const viewWrites = (writes: readonly MockRequest[]) => writes.filter(({ path }) => path.startsWith('/api/preferences/views/'));

/** The layout a view-options `PUT` sent. */
function sentLayout(write: MockRequest | undefined): CardLayout | null {
  if (write === undefined || write.method !== 'PUT') throw new Error('No view-options save was sent.');
  return (write.body as { layout: CardLayout | null }).layout;
}

function cardOf(layout: CardLayout | null, id: string): LayoutCard {
  const card = layout?.cards.find((item) => item.id === id);
  if (card === undefined) throw new Error(`The layout has no card ${id}.`);
  return card;
}

/** Whether two cards of `layout` share a row slot and a column. */
function overlapping(layout: CardLayout | null): boolean {
  const cards = layout?.cards ?? [];
  return cards.some((a, index) => cards.slice(index + 1).some((b) => a.y === b.y && a.x < b.x + b.w && b.x < a.x + a.w));
}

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
    for (const name of ['Move up', 'Move down', 'Move left', 'Move right', 'Wider', 'Narrower', 'Taller', 'Shorter', 'Hide']) {
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
    }
    // At column 1 and its narrowest width, Net worth cannot move left or get narrower.
    await expect(menu.getByRole('menuitem', { name: 'Move left' })).toHaveAttribute('aria-disabled', 'true');
    await expect(menu.getByRole('menuitem', { name: 'Narrower' })).toHaveAttribute('aria-disabled', 'true');
    await menu.getByRole('menuitem', { name: 'Move right' }).click();

    await expect(liveRegion(page)).toHaveText('Net worth moved to row 2, column 2.');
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

  test('Hide takes a card off and Add card brings it back', async ({ page }) => {
    const api = await editDashboard(page);
    await optionsButton(page, 'Net worth').click();
    await page.getByRole('menuitem', { name: 'Hide' }).click();
    await expect(liveRegion(page)).toHaveText('Net worth hidden.');
    await expect(moveHandle(page, 'Net worth')).toHaveCount(0);

    await toolbar(page).getByRole('button', { name: 'Add card' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a card' });
    const cashBalance = dialog.getByRole('button', { name: /^Cash balance/ });
    await expect(cashBalance).toHaveAttribute('aria-disabled', 'true');
    await expect(cashBalance).toContainText('On the page');
    // The Account card comes with its account picker later.
    await expect(dialog.getByRole('button', { name: /^Account/ })).toHaveCount(0);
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
  });
});

test('a user without an own bank account saves only the cards the page shows', async ({ page }) => {
  const overview = { ...fixtureOverview, banks: [], shared: [] };
  const api = await mockApi(page, { ...storedViews(), 'GET /api/overview': () => ({ status: 200, json: overview }) });
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.goto('/');
  await expect(netWorthRegion(page)).toBeVisible();
  await panel(page).getByRole('button', { name: 'Edit layout' }).click();
  await expect(moveHandle(page, 'Coming up')).toHaveCount(0);
  await toolbar(page).getByRole('button', { name: 'Add card' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a card' });
  await expect(dialog.getByRole('button', { name: /^Cash balance/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^Coming up/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /^Recent transactions/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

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
  for (const name of ['Move up', 'Move down', 'Taller', 'Shorter', 'Hide']) {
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
  await expect.poll(() => viewWrites(api.writes).length).toBe(1);
  const layout = sentLayout(viewWrites(api.writes)[0]);
  expect(layout?.cards).toEqual(fixtureDefaultLayouts.dashboard.cards);
  expect(layout?.narrow).toEqual(['recent-transactions', 'cash-balance', 'banks', 'net-worth', 'coming-up']);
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
