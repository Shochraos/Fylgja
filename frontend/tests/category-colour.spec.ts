import { expect, type Locator, type Page, test } from '@playwright/test';
import { draftOf, draftRefused, pickedDraft, typedDraft } from '../src/lib/colour-draft';
import { colourText } from '../src/lib/colour-names';
import { hexOf, hsvOf, parseHexColour } from '../src/lib/colour-space';
import { newCategoryColour } from '../src/lib/new-category-colour';
import { type CategoriesResponse, fixtureCategories } from './support/fixtures';
import { categoryApi, type MockRequest, mockApi } from './support/mock-api';

// The colour of a category: its HSV values and hex text, the names that screen
// readers hear, the colour a new category starts with, the picker on the create
// form and on a row's edit form, and the exact colour with its outline in the
// list and in every chart. The picker changes the form only: Add and Save send
// the one write.

type Category = CategoriesResponse['categories'][number];

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');
/** Far from the colours of the fixture's own categories. */
const startColour = '#5252cc';
const message = 'Enter a hex colour, for example #3b82f6.';

const own = (name: string, colour: string): Category => ({
  id: `0c000000-0000-4000-8000-00000000${name.length}`,
  name,
  colour,
  builtIn: null,
});

const manager = (page: Page) =>
  page.getByRole('complementary', { name: 'Page settings' }).getByRole('region', { name: 'Categories', exact: true });
const rowOf = (page: Page, name: string) =>
  manager(page)
    .getByRole('list', { name: 'Your categories' })
    .getByRole('listitem')
    .filter({ has: page.getByText(name, { exact: true }) });
const createTrigger = (page: Page) => manager(page).getByRole('button', { name: /^Colour for the new category/ });
const nameInput = (page: Page) => manager(page).getByRole('textbox', { name: 'New category name' });
const press = (page: Page, name: string) => manager(page).getByRole('button', { name, exact: true }).click();

const picker = (page: Page) => page.getByRole('group', { name: 'Colour', exact: true });
const wheel = (page: Page) => picker(page).getByRole('slider', { name: 'Hue and saturation', exact: true });
const brightness = (page: Page) => picker(page).getByRole('slider', { name: 'Brightness', exact: true });
const hexField = (page: Page) => picker(page).getByRole('textbox', { name: 'Hex', exact: true });
const swatch = (page: Page) => picker(page).locator('[data-slot=colour-swatch]');

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;
const fillOf = (area: Locator) => area.evaluate((element) => getComputedStyle(element).fill);
const strokeOf = (area: Locator) => area.evaluate((element) => getComputedStyle(element).stroke);

const categoryWrites = (writes: readonly MockRequest[]) =>
  writes.filter((write) => write.path.startsWith('/api/categories')).map(({ method, path, body }) => ({ method, path, body }));

async function openPage(page: Page, categories: readonly Category[] = fixtureCategories.categories) {
  await page.clock.setFixedTime(now);
  const mocked = await mockApi(page, categoryApi({ today, categories }).handlers);
  await page.goto('/categories');
  await expect(createTrigger(page)).toBeVisible();
  return mocked;
}

async function fromMenu(page: Page, name: string, item: string) {
  await press(page, `Actions for ${name}`);
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Waits for the popover's entry animation, which scales the wheel while it runs. */
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every(({ playState }) => playState !== 'running'));

/** Drags from the handle to the wheel's place of a hue and saturation; answers the hex value the field then shows. */
async function dragTo(page: Page, hue: number, saturation: number): Promise<string> {
  await settled(page);
  const handle = await wheel(page).boundingBox();
  const box = await picker(page).locator('[data-slot=colour-wheel]').boundingBox();
  if (handle === null || box === null) throw new Error('The wheel has no box.');
  const angle = (hue * Math.PI) / 180;
  const reach = (box.width / 2) * saturation;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + reach * Math.sin(angle), box.y + box.height / 2 - reach * Math.cos(angle), { steps: 4 });
  await page.mouse.up();
  return hexField(page).inputValue();
}

/** The wheel, the slider, the field and the swatch show one colour. */
async function expectPicked(page: Page, text: string) {
  const hex = text.slice(-7);
  await expect(hexField(page)).toHaveValue(hex);
  await expect(wheel(page)).toHaveAttribute('aria-valuetext', text);
  await expect(brightness(page)).toHaveAttribute('aria-valuetext', new RegExp(`%, ${text}$`));
  await expect(swatch(page)).toHaveCSS('background-color', rgb(hex));
}

test.describe('the colour rules', () => {
  test('a typed colour is #rrggbb or #rgb, with or without #, in any case, and nothing else', () => {
    for (const text of ['#3b82f6', '3b82f6', '#3B82F6', '3B82f6', ' #3b82f6\n']) expect(parseHexColour(text), text).toBe('#3b82f6');
    for (const text of ['#1af', '1AF']) expect(parseHexColour(text), text).toBe('#11aaff');
    for (const text of ['', '#', '#3b', '#3b82', '#3b82f', '#3b82f60', '#3b82g6', '##3b82f6', '#3b 82f6', 'blue', 'rgb(1, 2, 3)'])
      expect(parseHexColour(text), text).toBeNull();
  });

  test('a colour keeps its hex value through hue, saturation and brightness', () => {
    const known: [string, number, number, number][] = [
      ['#ff0000', 0, 100, 100],
      ['#ffff00', 60, 100, 100],
      ['#008000', 120, 100, 50],
      ['#00ffff', 180, 100, 100],
      ['#4d4d99', 240, 50, 60],
      ['#ff00ff', 300, 100, 100],
      ['#ff0080', 330, 100, 100],
      ['#808080', 0, 0, 50],
      ['#ffffff', 0, 0, 100],
      ['#000000', 0, 0, 0],
    ];
    const rounded = (hex: string) => {
      const { hue, saturation, brightness } = hsvOf(hex, 0);
      return [hex, Math.round(hue), Math.round(saturation * 100), Math.round(brightness * 100)];
    };
    expect(known.map(([hex]) => rounded(hex))).toEqual(known);
    const channels = [0, 1, 26, 127, 128, 200, 254, 255];
    for (const red of channels)
      for (const green of channels)
        for (const blue of channels) {
          const hex = `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
          expect(hexOf(hsvOf(hex, 0))).toBe(hex);
        }
  });

  test('the hue outlives black, white and a typed grey, and a refused text leaves the last colour', () => {
    const blue = draftOf('#3b82f6');
    const black = pickedDraft({ ...blue.hsv, brightness: 0 });
    expect(black.hexText).toBe('#000000');
    expect(pickedDraft({ ...black.hsv, brightness: blue.hsv.brightness }).hexText).toBe('#3b82f6');
    expect(typedDraft(blue, '#fff').hsv).toEqual({ hue: blue.hsv.hue, saturation: 0, brightness: 1 });
    const refused = typedDraft(blue, '#3b82f');
    expect(refused).toEqual({ hsv: blue.hsv, hexText: '#3b82f' });
    expect([draftRefused(refused), draftRefused(blue), draftRefused(typedDraft(blue, '3B8'))]).toEqual([true, false, false]);
  });

  test('a colour is named by its hue, with dark, light and the colours without a hue', () => {
    const names: [string, string][] = [
      ['#ff0000', 'Red'],
      ['#ffa500', 'Orange'],
      ['#ffff00', 'Yellow'],
      ['#80ff00', 'Lime'],
      ['#00ff00', 'Green'],
      ['#00ffaa', 'Teal'],
      ['#00ffff', 'Cyan'],
      ['#3b82f6', 'Blue'],
      ['#8000ff', 'Purple'],
      ['#ff00ff', 'Magenta'],
      ['#ff69b4', 'Pink'],
      ['#ff0011', 'Red'],
      ['#000080', 'Dark blue'],
      ['#cce0ff', 'Light blue'],
      ['#050510', 'Black'],
      ['#808080', 'Grey'],
      ['#ffffff', 'White'],
    ];
    expect(names.map(([hex]) => colourText(hex))).toEqual(names.map(([hex, name]) => `${name}, ${hex}`));
  });

  test('a new category starts in the middle of the widest gap between the hues in use', () => {
    const start = (...colours: string[]) => newCategoryColour(colours.map((colour) => ({ colour, builtIn: null })));
    expect(start()).toBe('#1a99bf');
    expect(newCategoryColour([{ colour: '#ff0000', builtIn: 'transfer' }])).toBe('#1a99bf');
    // Greys have no hue to stay away from.
    expect(start('#000000', '#ffffff', '#808080')).toBe('#1a99bf');
    expect(start('#ff0000')).toBe(hexOf({ hue: 180, saturation: 0.6, brightness: 0.8 }));
    expect(start('#ff0000', '#ff0000', '#808080')).toBe(hexOf({ hue: 180, saturation: 0.6, brightness: 0.8 }));
    // Two gaps of 180: the one that starts at the smaller hue.
    expect(start('#00ffff', '#ff0000')).toBe(hexOf({ hue: 90, saturation: 0.6, brightness: 0.8 }));
    // The gap across red counts too: 240 to 120 leaves its middle at 0.
    expect(start('#0000ff', '#00ff00', '#00ffff')).toBe(hexOf({ hue: 0, saturation: 0.6, brightness: 0.8 }));
    expect(newCategoryColour(fixtureCategories.categories)).toBe(startColour);
  });
});

test.describe('colour picker', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a drag on the create form changes only the form, Reset goes back, and Add sends the dragged colour once', async ({ page }) => {
    const { writes } = await openPage(page);
    await createTrigger(page).click();
    await expect(wheel(page)).toBeFocused();
    await expectPicked(page, `Blue, ${startColour}`);
    await dragTo(page, 120, 0.5);
    await picker(page).getByRole('button', { name: 'Reset' }).click();
    await expectPicked(page, `Blue, ${startColour}`);
    const dragged = await dragTo(page, 30, 0.9);
    await expectPicked(page, `Orange, ${dragged}`);
    await page.keyboard.press('Escape');
    await expect(createTrigger(page)).toBeFocused();
    await expect(createTrigger(page)).toHaveAccessibleName(`Colour for the new category: Orange, ${dragged}`);
    expect(categoryWrites(writes)).toEqual([]);

    await nameInput(page).fill('Pets');
    await press(page, 'Add');
    await expect(rowOf(page, 'Pets')).toBeVisible();
    expect(categoryWrites(writes)).toEqual([{ method: 'POST', path: '/api/categories', body: { name: 'Pets', colour: dragged } }]);
  });

  test('the keyboard moves hue, saturation and brightness, and the hue survives black', async ({ page }) => {
    await openPage(page, [...fixtureCategories.categories, own('Pets', '#ff0000')]);
    await fromMenu(page, 'Pets', 'Change colour');
    await expect(wheel(page)).toBeFocused();
    const hues: [string, number][] = [
      ['ArrowLeft', 359],
      ['ArrowRight', 0],
      ['PageDown', 345],
      ['PageUp', 0],
      ['PageUp', 15],
    ];
    for (const [key, hue] of hues) {
      await page.keyboard.press(key);
      await expect(wheel(page), key).toHaveAttribute('aria-valuenow', String(hue));
    }
    await page.keyboard.press('ArrowUp');
    await expectPicked(page, 'Orange, #ff4000');
    await page.keyboard.press('ArrowDown');
    await expectPicked(page, 'Orange, #ff4203');
    await page.keyboard.press('Tab');
    await expect(brightness(page)).toBeFocused();
    await page.keyboard.press('Home');
    await expectPicked(page, 'Black, #000000');
    await expect(wheel(page)).toHaveAttribute('aria-valuenow', '15');
    await page.keyboard.press('End');
    await expectPicked(page, 'Orange, #ff4203');
  });

  test('a hex text that is no colour is refused at the field, and neither Save nor Add sends it', async ({ page }) => {
    const { writes } = await openPage(page);
    await fromMenu(page, 'Transport', 'Change colour');
    await hexField(page).fill('#12');
    await expect(picker(page).getByText(message)).toHaveCount(0);
    await press(page, 'Save');
    await expect(hexField(page)).toHaveAccessibleDescription(message);
    await expect(hexField(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(hexField(page)).toBeFocused();
    await expect(swatch(page)).toHaveCSS('background-color', rgb('#b977b3'));
    await page.keyboard.press('Enter');
    expect(categoryWrites(writes)).toEqual([]);
    await picker(page).getByRole('button', { name: 'Reset' }).click();
    await expectPicked(page, 'Magenta, #b977b3');
    await expect(picker(page).getByText(message)).toHaveCount(0);
    // A right-click can end without a release; the message does not wait for one.
    await hexField(page).fill('#12');
    await hexField(page).dispatchEvent('pointerdown', { button: 2, isPrimary: true });
    await page.keyboard.press('Tab');
    await expect(hexField(page)).toHaveAccessibleDescription(message);
    await picker(page).getByRole('button', { name: 'Reset' }).click();
    // The colour it opened with is no change.
    await press(page, 'Save');
    await expect(picker(page)).toHaveCount(0);
    expect(categoryWrites(writes)).toEqual([]);

    // The create row's popover keeps the text while it is closed, and Add opens it again at the field.
    await createTrigger(page).click();
    await hexField(page).fill('nothing');
    await page.keyboard.press('Escape');
    await expect(createTrigger(page)).toBeFocused();
    await nameInput(page).fill('Pets');
    await page.keyboard.press('Enter');
    await expect(hexField(page)).toBeFocused();
    await expect(hexField(page)).toHaveValue('nothing');
    await expect(hexField(page)).toHaveAccessibleDescription(message);
    expect(categoryWrites(writes)).toEqual([]);
    await hexField(page).fill('F80');
    await page.keyboard.press('Escape');
    await press(page, 'Add');
    await expect(rowOf(page, 'Pets')).toBeVisible();
    expect(categoryWrites(writes)).toEqual([{ method: 'POST', path: '/api/categories', body: { name: 'Pets', colour: '#ff8800' } }]);
  });

  test('the colours of the other own categories are marked on the wheel and on the quick picks', async ({ page }) => {
    await openPage(page);
    await createTrigger(page).click();
    await expect(picker(page).locator('[data-slot=colour-wheel-mark]')).toHaveCount(5);
    await page.keyboard.press('Escape');
    await fromMenu(page, 'Transport', 'Change colour');
    await expect(picker(page).locator('[data-slot=colour-wheel-mark]')).toHaveCount(4);
    // Transport's own colour and Transfer's are not in use by another category.
    const names = await picker(page)
      .getByRole('radio')
      .evaluateAll((radios) => radios.map((radio) => radio.getAttribute('aria-label')));
    expect(names).toEqual([
      'Blue, #1a99bf',
      'Green, #7eb771, in use',
      'Yellow, #d2a651, in use',
      'Orange, #e58f6e, in use',
      'Magenta, #b977b3',
      'Cyan, #18ada0, in use',
      'Pink, #dc7f8f',
      'Purple, #877bc8',
      'Blue, #3b90c6',
      'Lime, #b0b257',
    ]);
    await expect(picker(page).locator('[data-slot=preset-mark]')).toHaveCount(4);
  });

  test('a typed colour is the exact colour in the list and in every chart, outlined, in light and in dark', async ({ page }) => {
    await openPage(page);
    await fromMenu(page, 'Groceries', 'Change colour');
    await hexField(page).fill('3B82F6');
    await page.keyboard.press('Enter');
    await expect(picker(page)).toHaveCount(0);
    const blue = rgb('#3b82f6');
    const black = 'rgb(0, 0, 0)';
    const charts = page.getByRole('main').getByRole('region', { name: 'Where the money went' });
    const shown = async (area: Locator) => {
      await expect.poll(() => fillOf(area)).toBe(blue);
      expect(await strokeOf(area)).toBe(black);
    };
    const dot = async (mark: Locator) => {
      await expect(mark).toHaveCSS('background-color', blue);
      await expect(mark).toHaveCSS('box-shadow', `${black} 0px 0px 0px 1px inset`);
    };
    for (const colorScheme of ['light', 'dark'] as const) {
      // The fixture user follows the system theme.
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveClass(colorScheme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      await dot(rowOf(page, 'Groceries').locator('.bg-category'));
      for (const view of ['Share', 'Ranking', 'Over time', 'Map', 'Flow']) {
        await charts.getByRole('tab', { name: view, exact: true }).click();
        const panel = charts.getByRole('tabpanel', { name: view, exact: true });
        const entry = panel.getByRole('listitem').filter({ hasText: 'Groceries' }).locator('.bg-category');
        if (view !== 'Map' && view !== 'Flow') await dot(entry);
        if (view === 'Share') await shown(panel.locator(`.recharts-sector[fill="var(--color-s${await groceriesAt(panel)})"]`).last());
        if (view === 'Over time')
          await shown(panel.locator(`[data-segment] path[fill="var(--color-s${await groceriesAt(panel)})"]`).first());
        if (view === 'Map') await shown(panel.locator('g:has(> foreignObject)').filter({ hasText: 'Groceries' }).last().locator('> rect'));
        if (view === 'Flow') await shown(panel.locator('[data-flow-node=right][data-label=Groceries] > rect'));
      }
    }
  });

  test('the picker adds no style element and breaks no CSP rule', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (entry) => {
      if (entry.text().includes('Content Security Policy')) violations.push(entry.text());
    });
    await openPage(page);
    const before = await page.locator('style').count();
    await createTrigger(page).click();
    await dragTo(page, 200, 0.5);
    await brightness(page).press('PageDown');
    await picker(page).getByRole('radio', { name: 'Blue, #1a99bf', exact: true }).click();
    await expect(picker(page)).toHaveCount(0);
    expect(await page.locator('style').count()).toBe(before);
    expect(violations).toEqual([]);
  });
});

/** Groceries' place among the slices of a chart, from its legend. */
async function groceriesAt(panel: Locator): Promise<number> {
  const at = await panel.getByRole('listitem').evaluateAll((items) => items.findIndex((item) => item.textContent?.includes('Groceries')));
  expect(at, 'Groceries in the legend').toBeGreaterThanOrEqual(0);
  return at;
}

test.describe('colour picker in the phone sheet, by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the handles take a touch 44 px across, and the sheet does not scroll sideways', async ({ page }) => {
    await page.clock.setFixedTime(now);
    await mockApi(page, categoryApi({ today }).handlers);
    await page.goto('/categories');
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await page.getByRole('banner').getByRole('button', { name: 'Page settings' }).click();
    const sheet = page.getByRole('dialog');
    const region = sheet.getByRole('region', { name: 'Categories', exact: true });
    const check = async () => {
      // White puts the brightness thumb at the right end, red the wheel's handle at the top, cyan at the bottom.
      for (const hex of ['#ffffff', '#ff0000', '#00ffff']) {
        await hexField(page).fill(hex);
        for (const handle of [wheel(page), brightness(page)]) {
          const missed = await handle.evaluate((element) => {
            element.scrollIntoView({ block: 'center' });
            const box = element.getBoundingClientRect();
            const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            const out: string[] = [];
            for (const dx of [-21.5, 0, 21.5])
              for (const dy of [-21.5, 0, 21.5])
                if (!element.contains(document.elementFromPoint(at.x + dx, at.y + dy))) out.push(`${dx},${dy}`);
            return out;
          });
          expect(missed, hex).toEqual([]);
        }
        // No box around the picker can be pushed sideways.
        const pushed = await picker(page).evaluate((element) => {
          const out: string[] = [];
          for (let box: Element | null = element; box !== null; box = box.parentElement) {
            box.scrollLeft = 50;
            if (box.scrollLeft !== 0) out.push(box.getAttribute('data-slot') ?? box.tagName);
            box.scrollLeft = 0;
          }
          return out;
        });
        expect(pushed, hex).toEqual([]);
      }
    };
    await region.getByRole('button', { name: /^Colour for the new category/ }).click();
    await settled(page);
    await check();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await region.getByRole('button', { name: 'Actions for Transport' }).click();
    await page.getByRole('menuitem', { name: 'Change colour' }).click();
    await expect(wheel(page)).toBeFocused();
    await check();
  });
});
