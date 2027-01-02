import { expect, type Locator, type Page, test } from '@playwright/test';
import { gridColumns, pageCardType } from '../src/lib/card-layout/card-types';
import type { CardLayout, LayoutCard, ViewPage } from '../src/lib/view-options';
import { fixtureBookingAccounts, fixtureCategories, fixtureDepotId } from './support/fixtures';
import { gridAtRest } from './support/grid-at-rest';
import { laidOut } from './support/laid-out';
import {
  categoryApi,
  fixtureDefaultLayouts,
  forecastApi,
  type MockApi,
  type MockHandler,
  type MockReply,
  mockApi,
} from './support/mock-api';
import { storedViews } from './support/stored-views';

// What the cards show at a height the user set, against the mocked API: the
// header stays and the rest scrolls, charts take the height that is left, a
// form that does not fit gives way to a shorter one, and nothing that a card
// loads changes its height. How a height is set is in layout-edit.spec.ts.

// The test browser hides scrollbars. Here they show and take their width, as in many desktop browsers: a card that
// starts to scroll gets narrower content.
test.use({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
    },
    { scope: 'worker' },
  ],
});

/** A row of the wide grid in pixels: the gap between cards there. */
const row = 32;
const now = new Date('2026-12-14T10:00:00+01:00');
const today = '2026-12-14';
/** Just above the 48rem of main content width where the wide grid starts, so each card is near its narrowest. */
const narrowestWide = 1090;

const paths = { dashboard: '/', categories: '/categories', forecast: '/forecast' } as const;
const main = (page: Page) => page.getByRole('main');
const gridCard = (page: Page, id: string) => main(page).locator(`[data-card-id="${id}"]`);
const face = (page: Page, id: string) => gridCard(page, id).locator('[data-slot="card"]').first();
const scroll = (page: Page, id: string) => gridCard(page, id).locator('[data-card-scroll]');
const loading = (page: Page) => main(page).getByRole('status', { name: /, loading$/ });

type PlacedCard = Omit<LayoutCard, 'id' | 'type' | 'x' | 'y' | 'step'> & { readonly type: string };

/** `cards`, each called by its type, below each other or side by side where two fit in a row. */
function layoutOf(...cards: readonly PlacedCard[]): CardLayout {
  let x = 0;
  let y = 0;
  const placed = cards.map((card) => {
    if (x + card.w > gridColumns) {
      x = 0;
      y += 1;
    }
    const at = { ...card, step: 1, id: card.type.toLowerCase(), x, y };
    x += card.w;
    return at;
  });
  // The page the layout is for has these types.
  return { cards: placed, narrow: placed.map(({ id }) => id) } as CardLayout;
}

/** Opens the page with `layout`; a second call replaces the answers of the first. */
async function open(page: Page, viewPage: ViewPage, layout: CardLayout, overrides: MockApi = {}, width = narrowestWide) {
  await page.clock.setFixedTime(now);
  await mockApi(page, {
    ...storedViews({ [viewPage]: layout }),
    ...categoryApi({ today }).handlers,
    ...forecastApi({ today }).handlers,
    ...overrides,
  });
  await page.setViewportSize({ width, height: 1400 });
  await page.goto(paths[viewPage]);
  await expect(main(page).locator('[data-card-id]')).toHaveCount(layout.cards.length);
}

const heightOf = async (locator: Locator) => Math.round((await laidOut(locator))[0].height);

/** A card type at its smallest width and height, and its main figure. */
interface Smallest {
  readonly type: string;
  readonly figure: string;
  readonly item?: Partial<LayoutCard>;
}

const category = fixtureCategories.categories.find(({ builtIn }) => builtIn === null);
const headline = '.text-3xl';
const smallest: { readonly [P in ViewPage]: readonly Smallest[] } = {
  dashboard: [
    { type: 'cashBalance', figure: headline },
    { type: 'netWorth', figure: headline },
    { type: 'banks', figure: 'section section' },
    { type: 'comingUp', figure: 'li' },
    { type: 'recentTransactions', figure: 'li' },
    { type: 'account', figure: headline, item: { account: fixtureBookingAccounts[0]?.id ?? '' } },
    { type: 'depot', figure: headline, item: { depot: fixtureDepotId } },
    { type: 'monthSpending', figure: '.donut-total' },
    { type: 'category', figure: headline, item: { category: category?.id ?? '' } },
    { type: 'toSort', figure: headline },
    { type: 'netWorthForecast', figure: headline },
  ],
  categories: [
    { type: 'spendingCharts', figure: '[data-flow-node="middle"]' },
    { type: 'transactions', figure: 'tbody tr' },
  ],
  forecast: [
    { type: 'summary', figure: headline },
    { type: 'months', figure: 'ol li' },
    { type: 'calendar', figure: '[data-card-scroll] ul li' },
  ],
};

/**
 * Runs in the page: what of a card cannot be read or reached. The title and the start of the main figure show at once;
 * the scrolling part ends with the card, holds everything that is lower, and scrolls down only.
 */
function problems(item: Element, figure: string): string[] {
  const card = item.querySelector('[data-slot="card"]');
  const part = item.querySelector('[data-card-scroll]');
  const heading = item.querySelector('h2');
  const shown = [...item.querySelectorAll(figure)].find((element) => element.getBoundingClientRect().height > 0);
  if (card === null || part === null || heading === null || shown === undefined) return ['a part is missing'];
  const edge = card.getBoundingClientRect();
  const view = part.getBoundingClientRect();
  const found: string[] = [];
  if (heading.getBoundingClientRect().bottom > view.top + 1) found.push('the title scrolls');
  // A row or a group may be higher than the card; its first line is what names it.
  const top = shown.getBoundingClientRect().top;
  if (top + Math.min(shown.getBoundingClientRect().height, 40) > view.bottom) found.push('the main figure is below the fold');
  if (view.bottom > edge.bottom + 1) found.push('the scrolling part leaves the card');
  if (part.scrollWidth > part.clientWidth || item.scrollWidth > item.clientWidth) found.push('it scrolls sideways');
  const tabs = item.querySelector('[role="tablist"]');
  if (tabs !== null && tabs.scrollWidth > tabs.clientWidth) found.push('the tabs do not fit');
  part.scrollTop = part.scrollHeight;
  const last = part.firstElementChild?.lastElementChild?.getBoundingClientRect();
  if (last !== undefined && last.bottom > view.bottom + 1) found.push('the end cannot be reached');
  part.scrollTop = 0;
  return found;
}

for (const viewPage of ['dashboard', 'categories', 'forecast'] as const) {
  test(`${viewPage}: at its smallest width and height each card shows its title and main figure and scrolls to the rest`, async ({
    page,
  }) => {
    const cards = smallest[viewPage].map(({ type, item = {} }): PlacedCard => {
      const info = pageCardType(viewPage, type);
      return { type, w: info?.widths.min ?? 0, h: info?.rows.min ?? 0, ...item };
    });
    await open(page, viewPage, layoutOf(...cards));
    await expect(loading(page)).toHaveCount(0);
    for (const { type, figure } of smallest[viewPage]) {
      const id = type.toLowerCase();
      await expect.poll(() => gridCard(page, id).evaluate(problems, figure), { message: type }).toEqual([]);
      expect(await heightOf(face(page, id)), type).toBe((pageCardType(viewPage, type)?.rows.min ?? 0) * row);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test('every chart of Where the money went can be read and reached at the smallest width and height', async ({ page }) => {
  const type = 'spendingCharts';
  const info = pageCardType('categories', type);
  await open(page, 'categories', layoutOf({ type, w: info?.widths.min ?? 0, h: info?.rows.min ?? 0 }));
  await expect(loading(page)).toHaveCount(0);
  for (const tab of ['Share', 'Ranking', 'Over time', 'Map', 'Flow']) {
    await main(page).getByRole('tab', { name: tab }).click();
    await expect(main(page).getByRole('tabpanel', { name: tab })).toBeVisible();
    await expect.poll(() => gridCard(page, 'spendingcharts').evaluate(problems, '[role="tabpanel"]'), { message: tab }).toEqual([]);
  }
});

test('the keyboard scrolls a card whose content is higher, under a header that stays, and skips one that fits', async ({ page }) => {
  await open(page, 'dashboard', layoutOf({ type: 'comingUp', w: 5, h: 8 }, { type: 'toSort', w: 5, h: 30 }));
  await expect(loading(page)).toHaveCount(0);
  const card = main(page).getByRole('region', { name: 'Coming up' });
  const heading = card.getByRole('heading', { name: 'Coming up' });
  const [before] = await laidOut(heading);

  await card.getByRole('link', { name: 'Forecast' }).focus();
  await page.keyboard.press('Tab');
  const part = card.getByRole('group', { name: 'Coming up' });
  await expect(part).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => part.evaluate((element) => element.scrollTop)).toBeGreaterThan(40);
  await expect(card.getByRole('listitem').last()).toBeInViewport({ ratio: 0.9 });
  expect((await laidOut(heading))[0]).toEqual(before);

  await expect(scroll(page, 'tosort')).not.toHaveAttribute('tabindex');
});

test.describe('charts take the height that is left', () => {
  const charts: readonly { readonly page: ViewPage; readonly card: PlacedCard; readonly name: RegExp; readonly tab?: string }[] = [
    { page: 'dashboard', card: { type: 'cashBalance', w: 10 }, name: /^Cash balance in / },
    { page: 'dashboard', card: { type: 'netWorth', w: 5 }, name: /^Net worth history/ },
    { page: 'dashboard', card: { type: 'account', w: 5, account: fixtureBookingAccounts[0]?.id ?? '' }, name: / in December 2026/ },
    { page: 'dashboard', card: { type: 'category', w: 5, category: category?.id ?? '' }, name: / spending by month/ },
    { page: 'dashboard', card: { type: 'monthSpending', w: 5 }, name: /^Share of spending/ },
    { page: 'dashboard', card: { type: 'netWorthForecast', w: 5 }, name: /The forecast reaches/ },
    { page: 'categories', card: { type: 'spendingCharts', w: 10 }, name: /^Share of spending/, tab: 'Share' },
    { page: 'categories', card: { type: 'spendingCharts', w: 5 }, name: /^Spending by month/, tab: 'Over time' },
    { page: 'categories', card: { type: 'spendingCharts', w: 10 }, name: /as tiles/, tab: 'Map' },
    { page: 'categories', card: { type: 'spendingCharts', w: 10 }, name: /^Income /, tab: 'Flow' },
    { page: 'forecast', card: { type: 'summary', w: 10 }, name: /The forecast reaches/ },
  ];
  for (const { page: viewPage, card, name, tab } of charts) {
    test(`${card.type}${tab === undefined ? '' : `, ${tab}`}, ${card.w} columns wide`, async ({ page }) => {
      const drawn: { readonly frame: number; readonly picture: number }[] = [];
      for (const h of [30, 36]) {
        await open(page, viewPage, layoutOf({ ...card, h }), {}, 1440);
        if (tab !== undefined) await main(page).getByRole('tab', { name: tab }).click();
        const chart = main(page).getByRole('img', { name });
        await expect(chart).toBeVisible();
        const [frame, picture] = await laidOut(chart, chart.locator('svg.recharts-surface').first());
        drawn.push({ frame: Math.round(frame.height), picture: Math.round(picture.height) });
        expect(await scroll(page, card.type.toLowerCase()).evaluate((part) => part.scrollHeight - part.clientHeight)).toBeLessThanOrEqual(
          1,
        );
      }
      // Six rows more go to the chart, and the picture fills its frame.
      const [low, high] = drawn;
      expect([(high?.frame ?? 0) - (low?.frame ?? 0), (high?.picture ?? 0) - (low?.picture ?? 0)]).toEqual([6 * row, 6 * row]);
    });
  }

  test('down to a smallest height, from where the card scrolls', async ({ page }) => {
    const chart = main(page).getByRole('img', { name: /^Cash balance in / });
    const heights: number[] = [];
    for (const h of [8, 10]) {
      await open(page, 'dashboard', layoutOf({ type: 'cashBalance', w: 5, h }));
      await expect(chart).toBeVisible();
      heights.push(await heightOf(chart));
      await expect(scroll(page, 'cashbalance')).toHaveAttribute('tabindex', '0');
    }
    expect(heights[0]).toBe(heights[1]);
    expect(heights[0]).toBeGreaterThan(100);
  });
});

test.describe('a form that does not fit gives way to a shorter one', () => {
  const forms: readonly {
    readonly page: ViewPage;
    readonly card: PlacedCard;
    readonly low: number;
    readonly high: number;
    /** What only the full form shows. */
    readonly full: (page: Page) => Locator;
  }[] = [
    {
      page: 'dashboard',
      card: { type: 'netWorth', w: 5 },
      low: 10,
      high: 16,
      full: (page) => main(page).getByRole('img', { name: /^Net worth history/ }),
    },
    {
      page: 'dashboard',
      card: { type: 'banks', w: 6 },
      low: 8,
      high: 20,
      full: (page) => gridCard(page, 'banks').getByRole('listitem').first(),
    },
    {
      page: 'dashboard',
      card: { type: 'toSort', w: 5 },
      low: 6,
      high: 12,
      full: (page) => gridCard(page, 'tosort').getByRole('listitem').first(),
    },
    {
      page: 'forecast',
      card: { type: 'calendar', w: 10 },
      low: 12,
      high: 24,
      full: (page) => gridCard(page, 'calendar').getByRole('list', { name: 'December 2026' }),
    },
  ];
  test('Net worth keeps to one form at every height between its two forms', async ({ page }) => {
    for (const h of [12, 13, 14, 15]) {
      await open(page, 'dashboard', layoutOf({ type: 'netWorth', w: 4, h }), {}, 1440);
      await expect(loading(page)).toHaveCount(0);
      await expect(main(page).getByRole('list', { name: 'Totals' })).toBeVisible();
      expect(await heightOf(face(page, 'networth'))).toBe(h * row);
      const forms = await gridCard(page, 'networth').evaluate(async (item) => {
        const seen = new Set<number>();
        for (let frame = 0; frame < 10; frame += 1) {
          await new Promise(requestAnimationFrame);
          seen.add(item.querySelectorAll('[data-full-form]').length);
        }
        return seen.size;
      });
      expect(forms, `${h} rows`).toBe(1);
    }
  });

  for (const { page: viewPage, card, low, high, full } of forms) {
    test(card.type, async ({ page }) => {
      const id = card.type.toLowerCase();
      for (const [h, count] of [
        [high, 1],
        [low, 0],
      ] as const) {
        await open(page, viewPage, layoutOf({ ...card, h }), {}, 1440);
        await expect(loading(page)).toHaveCount(0);
        await expect(full(page)).toHaveCount(count);
        expect(await heightOf(face(page, id))).toBe(h * row);
      }

      // Fit to content brings the full form back, at the height that all of it needs.
      const name = pageCardType(viewPage, card.type)?.name ?? '';
      await page.getByRole('complementary', { name: 'Page settings' }).getByRole('button', { name: 'Edit layout' }).click();
      await gridAtRest(page);
      const menu = main(page).getByRole('button', { name: `${name} options` });
      await menu.click();
      await page.getByRole('menuitem', { name: 'Fit to content' }).click();
      await expect(full(page)).toHaveCount(1);
      await gridAtRest(page);
      expect(await scroll(page, id).evaluate((part) => part.scrollHeight - part.clientHeight)).toBeLessThanOrEqual(1);
      await menu.click();
      await expect(page.getByRole('menuitem', { name: 'Fit to content' })).toHaveAttribute('aria-disabled', 'true');
    });
  }
});

test('loading, a failed read, the figures and another month leave the height of a card alone', async ({ page }) => {
  let fail = true;
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const cash = forecastApi({ today }).handlers['GET /api/cash-balance'];
  const read = cash ?? (await import('./support/mock-api')).defaultMockApi['GET /api/cash-balance'];
  const balance: MockHandler = async (request): Promise<MockReply> => {
    await held;
    if (fail) return { status: 400, json: { error: 'invalidRequest' } };
    return (await read?.(request)) ?? { status: 500, json: {} };
  };
  await open(page, 'dashboard', layoutOf({ type: 'cashBalance', w: 5, h: 14 }, { type: 'recentTransactions', w: 5, h: 11 }), {
    'GET /api/cash-balance': balance,
  });
  const heights = async () => [await heightOf(face(page, 'cashbalance')), await heightOf(face(page, 'recenttransactions'))];
  const set = [14 * row, 11 * row];
  await expect(main(page).getByRole('status', { name: 'Cash balance, loading' })).toBeVisible();
  expect(await heights()).toEqual(set);

  answer();
  await expect(main(page).getByText('Cash balance could not be loaded')).toBeVisible();
  expect(await heights()).toEqual(set);
  fail = false;
  await main(page).getByRole('button', { name: 'Try again' }).click();
  await expect(main(page).getByRole('img', { name: /^Cash balance in December/ })).toBeVisible();
  expect(await heights()).toEqual(set);
  await main(page).getByRole('button', { name: 'Previous month' }).click();
  await expect(main(page).getByRole('img', { name: /^Cash balance in November/ })).toBeVisible();
  expect(await heights()).toEqual(set);
});

test('a set height loads the largest lists, once for the cards that share a read; one column keeps following the content', async ({
  page,
}) => {
  const reads: string[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (['/api/forecast/upcoming', '/api/transactions'].includes(pathname)) reads.push(`${pathname} ${searchParams.get('limit')}`);
  });
  const { cards, narrow } = fixtureDefaultLayouts.dashboard;
  await open(page, 'dashboard', { cards: cards.map((card) => ({ ...card, h: 14 })), narrow }, {}, 1440);
  await expect(loading(page)).toHaveCount(0);
  expect([...new Set(reads)].sort()).toEqual(['/api/forecast/upcoming 10', '/api/transactions 20']);

  await page.setViewportSize({ width: 390, height: 1400 });
  await expect(main(page).locator('[data-set-height]')).toHaveCount(0);
  await expect(loading(page)).toHaveCount(0);
  await gridAtRest(page);
  const oneColumn = await Promise.all(cards.map(({ id }) => heightOf(face(page, id))));
  await open(page, 'dashboard', { cards, narrow }, {}, 390);
  await expect(loading(page)).toHaveCount(0);
  expect(await Promise.all(cards.map(({ id }) => heightOf(face(page, id))))).toEqual(oneColumn);
});
