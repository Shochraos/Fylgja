import { expect, type Locator, type Page, test } from '@playwright/test';
import { fixtureGoals } from './support/goal-api';
import { taggingApi } from './support/goal-tagging-api';
import { defaultMockApi, forecastApi, type MockApi, mockApi } from './support/mock-api';

// Names that have no room, on a pinned 18 Nov 2026: the tooltip with the full
// name, when it comes and when it stays away, and that every page gives it to
// every name it cuts off.

const today = '2026-11-18';
const tail = ' Donaudampfschifffahrtsgesellschaft und weitere lange Bezeichnungen mit vielen Wörtern bis zum Ende der Zeile';
const nameFields = new Set(['name', 'displayName', 'label', 'description', 'username']);

const tooltip = (page: Page) => page.getByRole('tooltip');
const rows = (page: Page) => page.getByRole('region', { name: 'Transactions' }).getByRole('table').getByRole('row');

/** `value` with every name in it made longer than any place on the page. */
function lengthened(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(lengthened);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      nameFields.has(key) && typeof field === 'string' ? `${field}${tail}` : lengthened(field),
    ]),
  );
}

function withLongNames(handlers: MockApi): MockApi {
  return Object.fromEntries(
    Object.entries(handlers).map(([key, handler]) => [
      key,
      async (request) => {
        const reply = await handler(request);
        return key.startsWith('GET ') && 'json' in reply ? { ...reply, json: lengthened(reply.json) } : reply;
      },
    ]),
  );
}

const pageApi = () => ({ ...defaultMockApi, ...forecastApi({ today }).handlers, ...taggingApi({ today, goals: fixtureGoals }).handlers });

async function openPage(page: Page, path: string, handlers: MockApi) {
  await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
  await mockApi(page, handlers);
  await page.goto(path);
}

/** Rests the pointer on `name` and gives the milliseconds until the tooltip shows `text`, which then has to stay. */
async function restUntilShown(page: Page, name: Locator, text: string): Promise<number> {
  await name.hover();
  const start = performance.now();
  // Not `expect`, whose polling leaves gaps of half a second.
  await tooltip(page).filter({ hasText: text }).waitFor();
  const waited = performance.now() - start;
  await page.waitForTimeout(300);
  expect(await tooltip(page).allTextContents()).toEqual([text]);
  return waited;
}

/** The texts the page cuts off outside the shared component. */
function cutWithoutTooltip(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((element) => {
        const { textOverflow, webkitLineClamp } = getComputedStyle(element);
        if (textOverflow !== 'ellipsis' && webkitLineClamp === 'none') return false;
        if (element.closest('[data-slot="full-text"]') !== null || !element.checkVisibility()) return false;
        return element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight + 1;
      })
      .map((element) => element.textContent),
  );
}

/** The names that reach past an element around them that cuts off or scrolls: nothing shows that a part is missing. */
function outgrownNames(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="full-text"]')]
      .filter((name) => {
        if (!name.checkVisibility()) return false;
        const { left, right } = name.getBoundingClientRect();
        for (let around = name.parentElement; around !== null; around = around.parentElement) {
          if (getComputedStyle(around).overflowX === 'visible') continue;
          const box = around.getBoundingClientRect();
          if (left < box.left - 1 || right > box.right + 1) return true;
        }
        return false;
      })
      .map((name) => name.textContent),
  );
}

test.describe('full names', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a cut-off name shows in full after a second, each one anew, and a name that fits shows nothing', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    const long = `Testmarkt ${'Unzertrennlich'.repeat(20)}`;
    const api = pageApi();
    const list = api['GET /api/transactions'];
    await openPage(page, '/categories', {
      ...api,
      'GET /api/transactions': async (request) => {
        const reply = (await list?.(request)) ?? { status: 500 };
        return JSON.parse(JSON.stringify(reply).replaceAll('"Pizzeria Beispiel"', `"${long}"`).replaceAll('"Café Muster"', `"${long} 2"`));
      },
    });
    const name = rows(page).getByText(long, { exact: true });
    const next = rows(page).getByText(`${long} 2`, { exact: true });

    // The pointer's own travel lies before the start, so the wait measured here is a little under the full second.
    expect(await restUntilShown(page, name, long)).toBeGreaterThan(900);
    const box = await tooltip(page).boundingBox();
    expect(box?.width).toBeLessThanOrEqual(320);
    expect(await tooltip(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

    expect(await restUntilShown(page, next, `${long} 2`)).toBeGreaterThan(900);
    await expect(tooltip(page)).toHaveCount(1);

    await rows(page).getByText('Rent November', { exact: true }).hover();
    await expect(tooltip(page)).toHaveCount(0);
    await page.waitForTimeout(1300);
    expect(await tooltip(page).count()).toBe(0);
    expect(violations).toEqual([]);
  });

  test('the keyboard shows the name of a control at once, and a click that gives the focus back does not', async ({ page }) => {
    await openPage(page, '/categories', withLongNames(pageApi()));
    const eatingOut = `Eating out${tail}`;
    const groceries = `Groceries${tail}`;
    const row = rows(page).filter({ hasText: 'Pizzeria Beispiel' });
    const picker = row.getByRole('button', { name: /^Category of / });
    const option = page.getByRole('option', { name: groceries });
    const switcher = page.getByRole('combobox', { name: /^Account: / });

    await row.getByRole('checkbox').focus();
    await page.keyboard.press('Tab');
    await expect(tooltip(page)).toHaveText(`Pizzeria Beispiel${tail}`);
    await page.keyboard.press('Tab');
    await expect(picker).toBeFocused();
    await expect(tooltip(page)).toHaveText([eatingOut]);
    await page.keyboard.press('Tab');
    await expect(tooltip(page)).toHaveCount(0);

    // Searching types into a field, which alone would count as keyboard use.
    await picker.click();
    await page.keyboard.type('Groc');
    expect(await restUntilShown(page, option.getByText(groceries), groceries)).toBeGreaterThan(900);
    await option.click();
    await expect(picker).toBeFocused();
    await expect(picker).toHaveAccessibleName(new RegExp(`: ${groceries}`));
    expect(await tooltip(page).count()).toBe(0);

    // The chosen value of a select.
    await page.getByRole('button', { name: 'Next account' }).click();
    expect(await restUntilShown(page, switcher.getByText('Alpha Everyday Account'), `Alpha Everyday Account${tail}`)).toBeGreaterThan(900);
  });

  test('names in a menu, a list, a flow label, a map tile and the edit bar have the tooltip too', async ({ page }) => {
    await openPage(page, '/categories', withLongNames(pageApi()));
    const menu = page.getByRole('menu');
    await page.getByRole('button', { name: /^Account menu/ }).click();
    const user = menu.locator('[data-slot="full-text"]').first();
    await restUntilShown(page, user, (await user.textContent()) ?? '');
    expect(await cutWithoutTooltip(page)).toEqual([]);
    // The first Escape closes the tooltip that lies over the menu.
    await page.mouse.move(0, 0);
    await expect(tooltip(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    const flowLabel = page.locator('[data-flow-label=right] [data-slot="full-text"]').filter({ hasText: 'Groceries' });
    const chartTip = page.locator('.recharts-tooltip-wrapper');
    await restUntilShown(page, flowLabel, `Groceries${tail}`);
    // The chart's own tooltip names the nodes and the bands, never a name that the pointer is on.
    await expect(chartTip).toBeHidden();
    await page.locator('[data-flow-node=right][data-label^=Groceries] > rect').hover();
    await expect(chartTip).toContainText(`Groceries${tail}`);
    await expect(tooltip(page)).toHaveCount(0);
    await flowLabel.hover();
    await expect(chartTip).toBeHidden();

    await page.getByRole('tab', { name: 'Map' }).click();
    const tile = page.locator('foreignObject [data-slot="full-text"]').filter({ hasText: 'Groceries' });
    await restUntilShown(page, tile, `Groceries${tail}`);

    await openPage(page, '/', withLongNames(pageApi()));
    await page.getByRole('button', { name: 'Edit layout' }).click();
    await expect(page.locator('[data-card-frame]').first()).toBeAttached();
    expect(await cutWithoutTooltip(page)).toEqual([]);
  });

  for (const { place, width } of [
    { place: 'docked panel', width: 1440 },
    { place: 'phone sheet', width: 390 },
  ])
    test(`a long account name is cut off in the ${place}, which does not scroll sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPage(page, '/', withLongNames(pageApi()));
      if (width < 1280) await page.getByRole('button', { name: 'Toggle page settings' }).click();
      const settings = width < 1280 ? page.getByRole('dialog') : page.getByRole('complementary', { name: 'Page settings' });
      const accounts = settings.getByRole('group', { name: 'Accounts in the trend' });
      const name = accounts.locator('[data-slot="full-text"]').filter({ hasText: 'Alpha Everyday Account' });
      await expect(accounts.getByText('€').first()).toBeInViewport({ ratio: 1 });
      await restUntilShown(page, name, `Alpha Everyday Account${tail}`);
      expect(await outgrownNames(page)).toEqual([]);
      const sideways = await settings.evaluate(
        (element) =>
          [element, ...element.querySelectorAll('*')].filter(
            (part) => getComputedStyle(part).overflowX === 'auto' && part.scrollWidth > part.clientWidth,
          ).length,
      );
      expect(sideways).toBe(0);
    });

  for (const path of ['/', '/categories', '/forecast', '/goals', '/settings/banks', '/admin/users'])
    test(`every name that ${path} cuts off has the tooltip`, async ({ page }) => {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await openPage(page, path, withLongNames(pageApi()));
        await expect(page.getByRole('main').getByText(tail.trim()).first()).toBeAttached();
        await expect(page.getByRole('main').getByRole('status', { name: /loading$/ })).toHaveCount(0);
        expect(await cutWithoutTooltip(page)).toEqual([]);
        expect(await outgrownNames(page)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      }
    });
});
