import { expect, type Locator, type Page, test } from '@playwright/test';
import { freeHue, hueName, maxHue, presetHues } from '../src/lib/category-colours';
import { type CategoriesResponse, fixtureCategories } from './support/fixtures';
import { categoryApi, type MockRequest, mockApi } from './support/mock-api';

// The category hue picker (#118) against the stateful category mock: the
// scale on the create form and the row's edit form, its keyboard steps and
// names, the quick picks, the used-hue marks, the start hue of a new
// category, the drawn colour in light and dark, the touch size of the thumb
// and the page CSP. The scale changes the form only: Add and Save send the
// one write.

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');

type Category = CategoriesResponse['categories'][number];

const [transfer] = fixtureCategories.categories;
if (transfer?.builtIn !== 'transfer') throw new Error('The fixture lists Transfer first.');

/** The fixture's own categories' hues: Eating out 42, Groceries 140, Housing 82, Subscriptions 185, Transport 330. */
const ownHues = fixtureCategories.categories.filter(({ builtIn }) => builtIn === null).map(({ hue }) => hue);

const own = (name: string, hue: number, index: number): Category => ({
  id: `0c000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
  name,
  hue,
  builtIn: null,
});

const manager = (page: Page) =>
  page.getByRole('complementary', { name: 'Page settings' }).getByRole('region', { name: 'Categories', exact: true });
const ownList = (page: Page) => manager(page).getByRole('list', { name: 'Your categories' });
const rowOf = (page: Page, name: string) =>
  ownList(page)
    .getByRole('listitem')
    .filter({ has: page.getByText(name, { exact: true }) });
const createTrigger = (page: Page) => manager(page).getByRole('button', { name: /^Colour for the new category/ });
const nameInput = (page: Page) => manager(page).getByRole('textbox', { name: 'New category name' });
const picker = (page: Page) => page.getByRole('group', { name: 'Colour', exact: true });
const thumb = (page: Page) => picker(page).getByRole('slider', { name: 'Hue', exact: true });
const presets = (page: Page) => picker(page).getByRole('radiogroup', { name: 'Preset colours' });
const swatch = (page: Page) => picker(page).locator('[data-slot=hue-swatch]');
const ticks = (page: Page) => picker(page).locator('[data-slot=hue-tick]');

const categoryWrites = (writes: readonly MockRequest[]) =>
  writes.filter((write) => write.path.startsWith('/api/categories')).map(({ method, path, body }) => ({ method, path, body }));

async function openPage(page: Page, categories: readonly Category[] = fixtureCategories.categories) {
  await page.clock.setFixedTime(now);
  const mocked = await mockApi(page, categoryApi({ today, categories }).handlers);
  await page.goto('/categories');
  await expect(manager(page).getByRole('heading', { name: 'Categories', exact: true })).toBeVisible();
  await expect(createTrigger(page)).toBeVisible();
  return mocked;
}

async function fromMenu(page: Page, name: string, item: string) {
  await manager(page)
    .getByRole('button', { name: `Actions for ${name}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

const hueOf = async (slider: Locator) => Number(await slider.getAttribute('aria-valuenow'));

/** Waits for the popover's or form's entry animation, which scales the scale while it runs. */
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every(({ playState }) => playState !== 'running'));

/** The pointer's x on the scale for `hue`: the slider maps its box's width linearly onto 0 to 359. */
async function xOf(page: Page, hue: number): Promise<{ readonly x: number; readonly y: number }> {
  const box = await picker(page).locator('[data-slot=slider]').boundingBox();
  if (box === null) throw new Error('The scale has no box.');
  // The ends a little outside the box, where the slider clamps, so a rounded pointer position cannot miss them.
  const x = hue <= 0 ? box.x - 4 : hue >= maxHue ? box.x + box.width + 4 : box.x + (box.width * hue) / maxHue;
  return { x, y: box.y + box.height / 2 };
}

/**
 * Presses on the thumb, moves the pointer to the scale's place of each hue in `path`, and lets go; answers
 * the hue the thumb ends on. A pixel of the scale spans more than a degree, so it may miss by one.
 */
async function drag(page: Page, path: readonly number[]): Promise<number> {
  await settled(page);
  const start = await xOf(page, await hueOf(thumb(page)));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (const hue of path) {
    const point = await xOf(page, hue);
    await page.mouse.move(point.x, point.y, { steps: 4 });
  }
  await page.mouse.up();
  const hue = await hueOf(thumb(page));
  expect(Math.abs(hue - (path.at(-1) ?? hue)), `dragged to ${hue}`).toBeLessThanOrEqual(1);
  return hue;
}

test.describe('the hue rules', () => {
  test('the free hue is the middle of the widest gap between used hues', () => {
    expect(freeHue([])).toBe(225);
    expect(freeHue([100])).toBe(280);
    expect(freeHue([300])).toBe(120);
    expect(freeHue([0, 90])).toBe(225);
    expect(freeHue([100, 100])).toBe(280);
    // Two gaps of 180: the one starting at the smaller hue.
    expect(freeHue([180, 0])).toBe(90);
    // Every quick pick used: the widest gap runs from 240 to 290.
    expect(freeHue(presetHues)).toBe(265);
    // The gap across 359 and 0 counts too, and the middle is rounded down.
    expect(freeHue([100, 200, 299])).toBe(19);
    expect(freeHue(ownHues)).toBe(257);
  });

  test('hue names follow one table of ranges', () => {
    const names: [number, string][] = [
      [0, 'Pink'],
      [14, 'Pink'],
      [15, 'Red'],
      [39, 'Red'],
      [40, 'Orange'],
      [74, 'Orange'],
      [75, 'Yellow'],
      [104, 'Yellow'],
      [105, 'Lime'],
      [129, 'Lime'],
      [130, 'Green'],
      [159, 'Green'],
      [160, 'Teal'],
      [184, 'Teal'],
      [185, 'Cyan'],
      [214, 'Cyan'],
      [215, 'Blue'],
      [249, 'Blue'],
      [250, 'Indigo'],
      [274, 'Indigo'],
      [275, 'Purple'],
      [309, 'Purple'],
      [310, 'Magenta'],
      [339, 'Magenta'],
      [340, 'Pink'],
      [359, 'Pink'],
    ];
    expect(names.map(([hue]) => [hue, hueName(hue)])).toEqual(names);
  });
});

test.describe('hue picker', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a drag on the create form changes only the form; Add sends one POST with the dragged hue', async ({ page }) => {
    const { writes } = await openPage(page);
    await createTrigger(page).click();
    await expect(thumb(page)).toHaveAttribute('aria-valuenow', '257');
    const dragged = await drag(page, [300, 60]);
    expect(categoryWrites(writes)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(createTrigger(page)).toHaveAccessibleName(`Colour for the new category: Orange, ${dragged} degrees`);

    await nameInput(page).fill('Pets');
    await manager(page).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(rowOf(page, 'Pets')).toBeVisible();
    expect(categoryWrites(writes)).toEqual([{ method: 'POST', path: '/api/categories', body: { name: 'Pets', hue: dragged } }]);
  });

  test('Change colour: two drags and one Save send one PATCH with the final hue', async ({ page }) => {
    const { writes } = await openPage(page);
    await fromMenu(page, 'Transport', 'Change colour');
    await expect(thumb(page)).toBeFocused();
    await expect(thumb(page)).toHaveAttribute('aria-valuenow', '330');
    await drag(page, [200]);
    const dragged = await drag(page, [120]);
    expect(categoryWrites(writes)).toEqual([]);

    await manager(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(picker(page)).toHaveCount(0);
    const id = fixtureCategories.categories.find(({ name }) => name === 'Transport')?.id;
    expect(categoryWrites(writes)).toEqual([{ method: 'PATCH', path: `/api/categories/${id}`, body: { hue: dragged } }]);
    await expect(rowOf(page, 'Transport').locator('.bg-category')).toHaveAttribute('style', new RegExp(`--category-hue:\\s*${dragged}\\b`));
  });

  test('a drag then Cancel, or a drag back to the start then Save, writes nothing', async ({ page }) => {
    // Hue 0 sits at the scale's start, where a pointer finds it exactly.
    const { writes } = await openPage(page, [...fixtureCategories.categories, own('Pets', 0, 1)]);
    await fromMenu(page, 'Transport', 'Change colour');
    await drag(page, [30]);
    await manager(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(picker(page)).toHaveCount(0);

    await fromMenu(page, 'Pets', 'Change colour');
    await expect(thumb(page)).toHaveAttribute('aria-valuenow', '0');
    await drag(page, [200, 0]);
    await expect(thumb(page)).toHaveAttribute('aria-valuenow', '0');
    await manager(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(picker(page)).toHaveCount(0);
    expect(categoryWrites(writes)).toEqual([]);
  });

  test('the keyboard steps by 1 and 15 degrees and stops at 0 and 359', async ({ page }) => {
    await openPage(page);
    await fromMenu(page, 'Transport', 'Change colour');
    const slider = thumb(page);
    await expect(slider).toBeFocused();
    await expect(slider).toHaveAttribute('aria-valuemin', '0');
    await expect(slider).toHaveAttribute('aria-valuemax', '359');
    const steps: [string, number][] = [
      ['ArrowRight', 331],
      ['ArrowLeft', 330],
      ['PageUp', 345],
      ['PageUp', 359],
      ['ArrowRight', 359],
      ['PageDown', 344],
      ['Home', 0],
      ['ArrowLeft', 0],
      ['PageDown', 0],
      ['ArrowUp', 1],
      ['End', 359],
    ];
    for (const [key, hue] of steps) {
      await page.keyboard.press(key);
      await expect(slider, key).toHaveAttribute('aria-valuenow', String(hue));
    }
    await expect(slider).toHaveAttribute('aria-valuetext', 'Pink, 359 degrees');
    await page.keyboard.press('Home');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Pink, 0 degrees');
  });

  test('the quick picks name their colour, say which another category uses, and set the scale', async ({ page }) => {
    await openPage(page);
    await fromMenu(page, 'Transport', 'Change colour');
    // Transport's own 330 and Transfer's 110 are not in use; the other own categories' hues are.
    await expect(presets(page).getByRole('radio')).toHaveCount(10);
    const names = await presets(page)
      .getByRole('radio')
      .evaluateAll((radios) => radios.map((radio) => radio.getAttribute('aria-label')));
    expect(names).toEqual([
      'Blue, 225 degrees',
      'Green, 140 degrees, in use',
      'Yellow, 82 degrees, in use',
      'Orange, 42 degrees, in use',
      'Magenta, 330 degrees',
      'Cyan, 185 degrees, in use',
      'Pink, 10 degrees',
      'Purple, 290 degrees',
      'Blue, 240 degrees',
      'Lime, 110 degrees',
    ]);
    await expect(presets(page).getByRole('radio', { name: 'Magenta, 330 degrees' })).toHaveAttribute('aria-checked', 'true');

    await presets(page).getByRole('radio', { name: 'Blue, 225 degrees' }).click();
    await expect(thumb(page)).toHaveAttribute('aria-valuenow', '225');
    await expect(thumb(page)).toHaveAttribute('aria-valuetext', 'Blue, 225 degrees');
    await expect(presets(page).getByRole('radio', { name: 'Blue, 225 degrees' })).toHaveAttribute('aria-checked', 'true');
    // A hue between the quick picks checks none of them.
    await thumb(page).focus();
    await page.keyboard.press('ArrowRight');
    await expect(presets(page).getByRole('radio', { checked: true })).toHaveCount(0);
  });

  test('the scale marks the hue of every other own category', async ({ page }) => {
    await openPage(page);
    await createTrigger(page).click();
    await expect(ticks(page)).toHaveCount(5);
    await page.keyboard.press('Escape');

    await fromMenu(page, 'Transport', 'Change colour');
    await expect(ticks(page)).toHaveCount(4);
  });

  // The rule itself is in 'the free hue is the middle of the widest gap'; this is its wiring.
  test('a new category starts on the free hue, Transfer not counted', async ({ page }) => {
    await openPage(page, [transfer, own('Pets', 100, 1)]);
    await expect(createTrigger(page)).toHaveAccessibleName('Colour for the new category: Purple, 280 degrees');
    await createTrigger(page).click();
    await expect(thumb(page)).toHaveAttribute('aria-valuenow', '280');
    await expect(thumb(page)).toHaveAttribute('aria-valuetext', 'Purple, 280 degrees');
  });

  test('the swatch, the scale and the charts draw real colours, in light and in dark', async ({ page }) => {
    // The fixture user follows the system theme, so the emulated colour scheme switches the page.
    await openPage(page);
    const charts = page.getByRole('main').getByRole('region', { name: 'Where the money went' });
    await charts.getByRole('tab', { name: 'Share' }).click();
    const share = charts.getByRole('tabpanel', { name: 'Share' });
    await expect(share.getByRole('listitem').filter({ hasText: 'Groceries' })).toBeVisible();
    await createTrigger(page).click();
    const seen: Record<string, string> = {};
    const colourAt = async (key: string, hue: number) => {
      await thumb(page).press(key);
      await expect(thumb(page)).toHaveAttribute('aria-valuenow', String(hue));
      return swatch(page).evaluate((element) => getComputedStyle(element).backgroundColor);
    };
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveAttribute('class', theme === 'dark' ? /\bdark\b/ : /^(?![\s\S]*\bdark\b)/);
      seen[`${theme} 0`] = await colourAt('Home', 0);
      seen[`${theme} 359`] = await colourAt('End', 359);
      await thumb(page).press('Home');
      for (let step = 0; step < 11; step += 1) await thumb(page).press('PageUp');
      seen[`${theme} 180`] = await colourAt('PageUp', 180);
      const muted = await swatch(page).evaluate((element) => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--muted-foreground)';
        element.parentElement?.append(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      });
      for (const hue of [0, 180, 359]) {
        const colour = seen[`${theme} ${hue}`];
        expect(colour, `${theme} ${hue}`).toMatch(/^(rgb|oklch|color)\(/);
        expect(colour, `${theme} ${hue}`).not.toBe('rgba(0, 0, 0, 0)');
        expect(colour, `${theme} ${hue}`).not.toBe(muted);
      }
      expect(seen[`${theme} 0`]).not.toBe(seen[`${theme} 180`]);

      // The scale's gradient resolves: one bad stop would void it and leave the track's plain `bg-muted`.
      const scale = await picker(page)
        .locator('[data-slot=slider-track]')
        .evaluate((element) => getComputedStyle(element).backgroundImage);
      expect(scale, `${theme} scale`).toMatch(/^linear-gradient\(/);

      // A chart series (`categoryColour` through the chart's `--color-<key>`) paints a category as its dot
      // (`bg-category`) does: the donut sector of Groceries against Groceries' dot in the manager.
      const index = await share
        .getByRole('listitem')
        .evaluateAll((items) => items.findIndex((item) => item.textContent?.includes('Groceries')));
      expect(index, 'Groceries in the legend').toBeGreaterThanOrEqual(0);
      const sector = await share
        .locator('.recharts-pie-sector path')
        .nth(index)
        .evaluate((element) => getComputedStyle(element).fill);
      const dot = await rowOf(page, 'Groceries')
        .locator('.bg-category')
        .evaluate((element) => getComputedStyle(element).backgroundColor);
      expect(sector, `${theme} Groceries sector`).not.toBe('rgba(0, 0, 0, 0)');
      expect(sector, `${theme} Groceries sector`).toBe(dot);
      seen[`${theme} sector`] = sector;
    }
    expect(seen['light 180']).not.toBe(seen['dark 180']);
    expect(seen['light sector']).not.toBe(seen['dark sector']);
  });

  test('the picker injects no style element and breaks no CSP rule', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    await openPage(page);
    const styles = () => page.locator('style').count();
    const before = await styles();
    await createTrigger(page).click();
    await drag(page, [100]);
    await thumb(page).press('PageUp');
    await presets(page).getByRole('radio', { name: 'Blue, 225 degrees', exact: true }).click();
    expect(await styles()).toBe(before);
    expect(violations).toEqual([]);

    // The row's menu has its own finding (its scroll lock's style element); only the picker counts here.
    await fromMenu(page, 'Transport', 'Change colour');
    await expect(thumb(page)).toBeFocused();
    const known = violations.length;
    const styled = await styles();
    await drag(page, [100]);
    await thumb(page).press('PageDown');
    expect(await styles()).toBe(styled);
    expect(violations).toHaveLength(known);
  });
});

test.describe('hue picker under a coarse pointer', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true });

  test('the thumb takes a touch 44 px across', async ({ page }) => {
    await openPage(page);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await createTrigger(page).click();
    await expect(thumb(page)).toBeFocused();
    await settled(page);
    const centre = await thumb(page).evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    // Every point of a 44 px square around the thumb's centre hits the thumb.
    const hits = await thumb(page).evaluate((element, { x, y }) => {
      const missed: string[] = [];
      for (const dx of [-21.5, 0, 21.5])
        for (const dy of [-21.5, 0, 21.5]) if (document.elementFromPoint(x + dx, y + dy) !== element) missed.push(`${dx},${dy}`);
      return missed;
    }, centre);
    expect(hits).toEqual([]);
  });
});
