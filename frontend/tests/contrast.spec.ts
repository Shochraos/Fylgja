import { expect, type Page, test } from '@playwright/test';
import { tintOpacity } from '../src/components/categories/slice-style';
import { hexOf } from '../src/lib/colour-space';
import { mockApi } from './support/mock-api';

// The contrast rules of docs/frontend.md ("Colour schemes") for every
// scheme in light and dark, measured on the built stylesheet. The browser
// resolves each token and composites the layers on a canvas, the way it paints
// them; the test turns the sRGB bytes into WCAG contrast ratios.

const schemes = ['mono', 'kanagawa', 'catppuccin', 'nord', 'gruvbox', 'rose-pine', 'petrol'] as const;
const variants = ['light', 'dark'] as const;

/** One paint layer: a token, or with `colour` a category's colour (`bg-category`), at an opacity. A stack paints bottom to top. */
interface Layer {
  readonly token: string;
  readonly alpha: number;
  readonly colour?: string;
}
type Stack = readonly Layer[];

const layer = (token: string, alpha = 1): Layer => ({ token, alpha });
const over = (backdrop: Stack, token: string, alpha = 1): Stack => [...backdrop, layer(token, alpha)];
const overCategory = (backdrop: Stack, colour: string, alpha: number): Stack => [...backdrop, { token: 'category', alpha, colour }];

/** The category colours the checks sample: the grey axis from black to white, and every 30 degrees of hue in full and at half brightness. */
const sampledColours = [
  ...Array.from({ length: 18 }, (_, step) => hexOf({ hue: 0, saturation: 0, brightness: step / 17 })),
  ...[1, 0.5].flatMap((brightness) => Array.from({ length: 12 }, (_, step) => hexOf({ hue: step * 30, saturation: 1, brightness }))),
];

const background: Stack = [layer('background')];
const card = over(background, 'card');
const popover = over(background, 'popover');
const sidebar = over(background, 'sidebar');
const hoverRow = over(card, 'muted', 0.6);
const selectedRow = over(card, 'accent', 0.6);
const solid = (token: string): Stack => over(background, token);
/** The forecast calendar's lowest day, at rest and under the pointer. */
const lowestDay = over(card, 'warning-subtle');
const hoveredLowestDay = over(lowestDay, 'warning', 0.1);

type Pair = readonly [name: string, foreground: Stack, backdrop: Stack];

function textPairs(): Pair[] {
  const pairs: Pair[] = [];
  for (const [surfaceName, surface] of Object.entries({ background, card, popover })) {
    for (const token of ['foreground', 'muted-foreground', 'positive', 'negative', 'destructive', 'warning-foreground', 'primary']) {
      pairs.push([`${token} on ${surfaceName}`, over(surface, token), surface]);
    }
  }
  pairs.push(
    ['muted-foreground on muted', solid('muted-foreground'), over(card, 'muted')],
    ['muted-foreground on secondary', solid('muted-foreground'), over(card, 'secondary')],
    ['muted-foreground on hover row', solid('muted-foreground'), hoverRow],
    // At rest a suggested category is muted; under the pointer it takes the text colour, as the Automatic badge has it.
    ['muted-foreground on selected row', solid('muted-foreground'), selectedRow],
    ['foreground on selected row', solid('foreground'), selectedRow],
    ['positive on hover row', solid('positive'), hoverRow],
    ['positive on selected row', solid('positive'), selectedRow],
    ['foreground on muted', solid('foreground'), over(card, 'muted')],
    ['accent-foreground on accent', solid('accent-foreground'), over(card, 'accent')],
    ['accent-foreground on active tile', solid('accent-foreground'), over(card, 'accent', 0.5)],
    ['secondary-foreground on secondary', solid('secondary-foreground'), over(card, 'secondary')],
    ['primary-foreground on primary', solid('primary-foreground'), solid('primary')],
    ['background on foreground (pill)', background, solid('foreground')],
    ['foreground on warning-subtle', solid('foreground'), solid('warning-subtle')],
    ['foreground on destructive-subtle', solid('foreground'), solid('destructive-subtle')],
    ['foreground on planned chip', solid('foreground'), over(card, 'chart-5', 0.15)],
    ['foreground on today cell', solid('foreground'), over(card, 'primary', 0.15)],
    ['sidebar-foreground on sidebar', solid('sidebar-foreground'), sidebar],
    ['sidebar-foreground on summary box', solid('sidebar-foreground'), over(sidebar, 'sidebar-accent', 0.5)],
    ['sidebar-accent-foreground on sidebar-accent', solid('sidebar-accent-foreground'), over(sidebar, 'sidebar-accent')],
    ['sidebar-primary-foreground on sidebar-primary', solid('sidebar-primary-foreground'), solid('sidebar-primary')],
  );
  // A calendar day: its balance or its count of further entries, and the booked chips.
  pairs.push(
    ['foreground on hover row', solid('foreground'), hoverRow],
    ['positive on positive-subtle', solid('positive'), over(card, 'positive-subtle')],
  );
  for (const [name, surface] of Object.entries({ 'lowest day': lowestDay, 'hovered lowest day': hoveredLowestDay })) {
    for (const token of ['foreground', 'warning-foreground']) pairs.push([`${token} on ${name}`, solid(token), surface]);
    pairs.push([`foreground on planned chip on ${name}`, solid('foreground'), over(surface, 'chart-5', 0.15)]);
  }
  // A name (foreground) and an amount (muted) over a Map tile or a Flow band: any category's colour, the muted slices and
  // transfers, and in Flow what was left over and the balance.
  for (const text of ['foreground', 'muted-foreground']) {
    for (const colour of sampledColours) pairs.push([`${text} on ${colour} tint`, solid(text), overCategory(card, colour, tintOpacity)]);
    for (const token of ['muted-foreground', 'positive', 'negative'])
      pairs.push([`${text} on ${token} tint`, solid(text), over(card, token, tintOpacity)]);
  }
  return pairs;
}

const shapePairs: Pair[] = [
  ['chart-1 on card', solid('chart-1'), card],
  ['primary on card', solid('primary'), card],
  ['muted-foreground on card (control border)', solid('muted-foreground'), card],
  ['sidebar-primary on sidebar-accent (active icon)', solid('sidebar-primary'), over(sidebar, 'sidebar-accent')],
  // The calendar's dots, the outlines of expected entries and the legend's marks, on every surface a day can have.
  ...Object.entries({ card, 'hovered day': hoverRow, 'lowest day': lowestDay, 'hovered lowest day': hoveredLowestDay }).flatMap(
    ([name, surface]) =>
      ['positive', 'muted-foreground', 'foreground'].map((token): Pair => [`${token} mark on ${name}`, solid(token), surface]),
  ),
];

/** Colour tokens every scheme shares: the state colours and the line around category colours. */
const sharedTokens = [
  'destructive',
  'destructive-foreground',
  'destructive-subtle',
  'positive',
  'positive-subtle',
  'negative',
  'warning',
  'warning-foreground',
  'warning-subtle',
  'category-outline',
];

/** Tokens that tell one scheme from another. */
const ownTokens = ['background', 'primary', 'sidebar'];

type Rgb = readonly [number, number, number];

/** Paints each stack on a canvas in the page's current scheme and returns its sRGB bytes. */
async function paint(page: Page, stacks: readonly Stack[]): Promise<Rgb[]> {
  return page.evaluate((input) => {
    const probe = document.createElement('span');
    document.body.append(probe);
    // A category's colour as the app draws it: `bg-category` with the colour in `--category-colour`.
    const tile = document.createElement('span');
    tile.className = 'bg-category';
    document.body.append(tile);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) throw new Error('No 2D canvas.');
    const resolved = new Map<string, string>();
    const categoryColour = (chosen: string): string => {
      tile.style.setProperty('--category-colour', chosen);
      const colour = getComputedStyle(tile).backgroundColor;
      // An unresolved colour (no utility) would paint nothing and pass every check.
      if (colour === 'rgba(0, 0, 0, 0)') throw new Error(`${chosen} draws no colour.`);
      return colour;
    };
    const colourOf = (token: string): string => {
      const known = resolved.get(token);
      if (known !== undefined) return known;
      // An undefined token would leave `color` inherited and measure the wrong colour.
      if (getComputedStyle(probe).getPropertyValue(`--${token}`).trim() === '') throw new Error(`--${token} is not defined.`);
      probe.style.color = `var(--${token})`;
      const colour = getComputedStyle(probe).color;
      resolved.set(token, colour);
      return colour;
    };
    const result = input.map((stack) => {
      context.globalAlpha = 1;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 1, 1);
      for (const { token, alpha, colour } of stack) {
        context.globalAlpha = alpha;
        context.fillStyle = colour === undefined ? colourOf(token) : categoryColour(colour);
        context.fillRect(0, 0, 1, 1);
      }
      const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
      return [red, green, blue] as [number, number, number];
    });
    probe.remove();
    tile.remove();
    return result;
  }, stacks);
}

const linear = (byte: number) => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = ([red, green, blue]: Rgb) => 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);

function contrast(first: Rgb, second: Rgb): number {
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

async function showScheme(page: Page, scheme: string, variant: (typeof variants)[number]) {
  await page.evaluate(
    ([name, dark]) => {
      document.documentElement.dataset.scheme = name;
      document.documentElement.classList.toggle('dark', dark);
    },
    [scheme, variant === 'dark'] as const,
  );
}

async function failedPairs(page: Page, pairs: readonly Pair[], minimum: number): Promise<string[]> {
  const colours = await paint(
    page,
    pairs.flatMap(([, foreground, backdrop]) => [foreground, backdrop]),
  );
  return pairs.flatMap(([name], index) => {
    const ratio = contrast(colours[2 * index] as Rgb, colours[2 * index + 1] as Rgb);
    return ratio < minimum ? [`${name} ${ratio.toFixed(2)} (needs ${minimum})`] : [];
  });
}

async function tokenColours(page: Page, tokens: readonly string[]): Promise<Record<string, Rgb>> {
  const colours = await paint(
    page,
    tokens.map((token) => solid(token)),
  );
  return Object.fromEntries(tokens.map((token, index) => [token, colours[index] as Rgb]));
}

test.beforeEach(async ({ page }) => {
  await mockApi(page);
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('every scheme defines its own light and dark tokens', async ({ page }) => {
  const seen = new Map<string, string>();
  for (const scheme of schemes) {
    for (const variant of variants) {
      await showScheme(page, scheme, variant);
      const key = JSON.stringify(await tokenColours(page, ownTokens));
      expect(seen.get(key), `${scheme} ${variant} repeats another variant's tokens`).toBeUndefined();
      seen.set(key, `${scheme} ${variant}`);
    }
  }
});

test('state colours and the category outline are the same in every scheme', async ({ page }) => {
  for (const variant of variants) {
    await showScheme(page, 'mono', variant);
    const mono = await tokenColours(page, sharedTokens);
    for (const scheme of schemes) {
      await showScheme(page, scheme, variant);
      expect(await tokenColours(page, sharedTokens), `${scheme} ${variant}`).toEqual(mono);
    }
  }
});

for (const scheme of schemes) {
  for (const variant of variants) {
    test(`${scheme} ${variant} meets the contrast rules`, async ({ page }) => {
      await showScheme(page, scheme, variant);
      const failed = [...(await failedPairs(page, textPairs(), 4.5)), ...(await failedPairs(page, shapePairs, 3))];
      expect(failed).toEqual([]);
    });
  }
}
