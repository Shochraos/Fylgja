import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CardLayout } from '../src/lib/view-options';
import {
  fixtureBookingAccounts,
  fixtureCategories,
  fixtureDepotId,
  fixtureDepotLatest,
  type ViewOptionsResponse,
} from './support/fixtures';
import { categoryApi, defaultMockApi, fixtureDefaultLayouts, forecastApi, type MockHandler, mockApi } from './support/mock-api';

// The shared card grid of Dashboard, Categories and Forecast against the mocked
// API: the default layouts render as the pages did before the grid, a stored
// layout decides where each card stands and in which order, and below 48rem of
// content width the cards follow the one-column order.

const main = (page: Page) => page.getByRole('main');
const loadingCards = (page: Page) => main(page).getByRole('status', { name: /, loading$/ });

const dashboardCards = {
  cashBalance: (page: Page) => main(page).getByRole('region', { name: /^Cash balance in / }),
  netWorth: (page: Page) => main(page).getByRole('region', { name: 'Net worth', exact: true }),
  banks: (page: Page) => main(page).getByRole('region', { name: 'Banks and accounts' }),
  comingUp: (page: Page) => main(page).getByRole('region', { name: 'Coming up' }),
  recentTransactions: (page: Page) => main(page).getByRole('region', { name: 'Recent transactions' }),
};

/** The view options read, with `layout` stored for `viewPage` and every other page as the default mock answers. */
function storedLayout(viewPage: string, layout: CardLayout): MockHandler {
  const read = defaultMockApi['GET /api/preferences/views/:page'];
  if (read === undefined) throw new Error('The default mock reads no view options.');
  return async (request) => {
    const reply = await read(request);
    if (request.params.page !== viewPage) return reply;
    const answer = reply.json as ViewOptionsResponse;
    return { ...reply, json: { ...answer, options: { ...answer.options, layout } } };
  };
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('A card has no box.');
  return { top: found.y, bottom: found.y + found.height, left: found.x, right: found.x + found.width, width: found.width };
}

/** Waits until every dashboard card shows its figures, so the measured heights hold still. */
async function dashboardSettled(page: Page) {
  await expect(dashboardCards.comingUp(page).getByRole('listitem')).toHaveCount(5);
  await expect(dashboardCards.recentTransactions(page).getByRole('listitem')).toHaveCount(5);
  await expect(dashboardCards.cashBalance(page).locator('[data-series="balance"]').first()).toBeAttached();
  await expect(dashboardCards.netWorth(page).getByRole('img', { name: /^Net worth history/ })).toBeVisible();
  await expect(loadingCards(page)).toHaveCount(0);
}

/**
 * Runs in the page: the parts of `cards` that reach past their card's sides (a chart: into its padding) or hide a part
 * of their own text. A long payee ends in an ellipsis with its full name in a tooltip on every page, so such a text may; a holding's name may not.
 */
function cutOff(cards: Element[]): string[] {
  return cards.flatMap((card) => {
    const { left, right } = (card.querySelector('[data-slot="card"]') ?? card).getBoundingClientRect();
    return [...card.querySelectorAll('*')]
      .filter((element) => element instanceof HTMLElement || element.tagName === 'svg')
      .filter((element) => {
        const box = element.getBoundingClientRect();
        if (box.width <= 1) return false;
        const payee = element.matches('[data-slot="full-text"]') && card.getAttribute('data-card-id') !== 'depot-1';
        const hides = !payee && getComputedStyle(element).overflowX !== 'visible' && element.scrollWidth > element.clientWidth;
        const inset = element.matches('[role="img"]') ? 20 : 0;
        return hides || box.left < left + inset - 1 || box.right > right - inset + 1;
      })
      .map((element) => `${card.getAttribute('data-card-id')}: ${element.tagName} ${element.textContent?.slice(0, 60)}`);
  });
}

test.describe('dashboard', () => {
  test('the default layout splits the middle 4 to 6 and puts Coming up one gap below Net worth', async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await dashboardSettled(page);

    await expect
      .poll(async () => {
        const trend = await box(dashboardCards.cashBalance(page));
        const netWorth = await box(dashboardCards.netWorth(page));
        const banks = await box(dashboardCards.banks(page));
        const comingUp = await box(dashboardCards.comingUp(page));
        const gap = netWorth.top - trend.bottom;
        const column = (trend.width - 9 * gap) / 10;
        return [
          gap > 0,
          Math.abs(comingUp.top - netWorth.bottom - gap) <= 1,
          Math.abs(banks.top - netWorth.top) <= 1,
          Math.abs(netWorth.left - trend.left) <= 1,
          Math.abs(netWorth.width - (4 * column + 3 * gap)) <= 1,
          Math.abs(banks.left - netWorth.right - gap) <= 1,
          Math.abs(banks.width - (6 * column + 5 * gap)) <= 1,
          Math.abs(banks.right - trend.right) <= 1,
        ];
      })
      .toEqual([true, true, true, true, true, true, true, true]);
  });

  test('each card clips on both axes, so the clip margin keeps its shadow and focus ring', async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await dashboardSettled(page);

    const clips = await main(page)
      .locator('[data-card-id]')
      .evaluateAll((items) =>
        items.map((item) => {
          const style = getComputedStyle(item);
          return `${style.overflowX} ${style.overflowY} ${style.overflowClipMargin}`;
        }),
      );
    expect(clips).toEqual(Array.from({ length: 5 }, () => 'clip clip 4px'));
  });

  test('at 390 px the cards stand in the one-column order, not in the wide order', async ({ page }) => {
    const { cards } = fixtureDefaultLayouts.dashboard;
    const narrow = ['banks', 'recent-transactions', 'net-worth', 'cash-balance', 'coming-up'];
    await mockApi(page, { 'GET /api/preferences/views/:page': storedLayout('dashboard', { cards, narrow }) });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await dashboardSettled(page);

    const order = [
      dashboardCards.banks(page),
      dashboardCards.recentTransactions(page),
      dashboardCards.netWorth(page),
      dashboardCards.cashBalance(page),
      dashboardCards.comingUp(page),
    ];
    await expect
      .poll(async () => {
        const boxes = await Promise.all(order.map(box));
        return boxes.every(
          (current, index) =>
            Math.abs(current.left - (boxes[0]?.left ?? 0)) <= 1 &&
            Math.abs(current.width - (boxes[0]?.width ?? 0)) <= 1 &&
            (index === 0 || current.top > (boxes[index - 1]?.bottom ?? 0)),
        );
      })
      .toBe(true);
  });

  test('cards of every type at their narrowest widths cut nothing off and do not scroll sideways', async ({ page }) => {
    const longCategory = 'Household Running Costs And Insurance';
    const categories = fixtureCategories.categories.map((category) =>
      category.name === 'Housing' ? { ...category, name: longCategory } : category,
    );
    const housing = categories.find(({ name }) => name === longCategory)?.id ?? '';
    const holdings = fixtureDepotLatest.holdings.map((holding) => ({
      ...holding,
      name: 'Accumulating Worldwide Small-Capitalisation Sustainable-Equities Fund',
    }));
    // The later cards stand at their largest size.
    const layout: CardLayout = {
      cards: [
        { id: 'cash-balance', type: 'cashBalance', x: 0, y: 0, w: 5, step: 1 },
        { id: 'net-worth', type: 'netWorth', x: 5, y: 0, w: 4, step: 1 },
        { id: 'banks', type: 'banks', x: 0, y: 1, w: 4, step: 1 },
        { id: 'coming-up', type: 'comingUp', x: 4, y: 1, w: 4, step: 1 },
        { id: 'recent-transactions', type: 'recentTransactions', x: 0, y: 2, w: 4, step: 0 },
        { id: 'account-1', type: 'account', x: 4, y: 2, w: 4, step: 2, account: fixtureBookingAccounts[0]?.id ?? '' },
        { id: 'depot-1', type: 'depot', x: 0, y: 3, w: 4, step: 2, depot: fixtureDepotId },
        { id: 'category-1', type: 'category', x: 4, y: 3, w: 4, step: 2, category: housing },
        { id: 'month-spending', type: 'monthSpending', x: 0, y: 4, w: 4, step: 2 },
        { id: 'to-sort', type: 'toSort', x: 4, y: 4, w: 4, step: 1 },
        { id: 'net-worth-forecast', type: 'netWorthForecast', x: 0, y: 5, w: 5, step: 2 },
      ],
      narrow: [],
    };
    layout.narrow = layout.cards.map(({ id }) => id);
    await page.clock.setFixedTime(new Date('2026-12-14T10:00:00+01:00'));
    await mockApi(page, {
      ...categoryApi({ today: '2026-12-14', categories }).handlers,
      ...forecastApi({ today: '2026-12-14' }).handlers,
      'GET /api/depots/:id/latest': () => ({ status: 200, json: { ...fixtureDepotLatest, holdings } }),
      'GET /api/preferences/views/:page': storedLayout('dashboard', layout),
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await dashboardSettled(page);

    const netWorth = await box(dashboardCards.netWorth(page));
    const trend = await box(dashboardCards.cashBalance(page));
    // Net worth stands beside Cash balance, so the stored layout is the one shown.
    expect(Math.abs(netWorth.top - trend.top)).toBeLessThanOrEqual(1);
    expect(netWorth.width).toBeLessThan(trend.width);
    const grid = main(page).locator('[data-card-id]');
    await expect(grid).toHaveCount(layout.cards.length);
    // 1100 px is just above the 48rem of main content width where the wide grid starts.
    for (const width of [1440, 1100, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const view of ['Share', 'Ranking']) {
        await main(page).getByRole('tab', { name: view }).click();
        await expect(loadingCards(page)).toHaveCount(0);
        await expect.poll(() => grid.evaluateAll(cutOff), { message: `at ${width} px, ${view}` }).toEqual([]);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
  });

  test('a layout without cards says so', async ({ page }) => {
    await mockApi(page, { 'GET /api/preferences/views/:page': storedLayout('dashboard', { cards: [], narrow: [] }) });
    await page.goto('/');

    await expect(main(page).getByText('No cards on this page.', { exact: true })).toBeVisible();
    await expect(dashboardCards.netWorth(page)).toHaveCount(0);
    await expect(loadingCards(page)).toHaveCount(0);
  });
});

/**
 * Whether the page ends `main`'s bottom padding below its lowest card, as it did before the grid: the gap the grid
 * keeps below each card must not make the page taller.
 */
function endsWithMainPadding(page: Page) {
  return page.evaluate(() => {
    const element = document.querySelector('main');
    const bottoms = [...(element?.querySelectorAll('[data-card-id] [data-slot="card"]') ?? [])].map(
      (card) => card.getBoundingClientRect().bottom + window.scrollY,
    );
    if (element === null || bottoms.length === 0) return false;
    const below = document.documentElement.scrollHeight - Math.max(...bottoms);
    return Math.abs(below - Number.parseFloat(getComputedStyle(element).paddingBottom)) < 1;
  });
}

for (const path of ['/', '/categories', '/forecast']) {
  test(`${path} ends main's padding below its last card at 390, 820 and 1440 px`, async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(path);
    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(loadingCards(page)).toHaveCount(0);
      await expect.poll(() => endsWithMainPadding(page), { message: `at ${width} px` }).toBe(true);
    }
  });
}

test('Forecast shows Month by month above the summary when the layout puts it there', async ({ page }) => {
  const layout: CardLayout = {
    cards: [
      { id: 'months', type: 'months', x: 0, y: 0, w: 10, step: 1 },
      { id: 'summary', type: 'summary', x: 0, y: 1, w: 10, step: 1 },
      { id: 'calendar', type: 'calendar', x: 0, y: 2, w: 10, step: 1 },
    ],
    narrow: ['months', 'summary', 'calendar'],
  };
  await mockApi(page, { 'GET /api/preferences/views/:page': storedLayout('forecast', layout) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/forecast');

  const months = main(page).getByRole('region', { name: 'Month by month' });
  const summary = main(page).getByRole('region', { name: /^Net worth in \d+ months$/ });
  await expect(months.getByRole('button').first()).toBeVisible();
  await expect(summary).toBeVisible();
  await expect.poll(async () => (await box(months)).bottom < (await box(summary)).top).toBe(true);
});
