// A category's colour is its hue, 0 to 359 (`hue` in backend/src/categories/category-rules.ts); the theme
// gives lightness and chroma per mode (`--category-l`, `--category-l-swing`, `--category-c` in
// styles/app.css), so every hue stays readable in light and dark and in every colour scheme. An element
// takes its hue through `--category-hue` in its `style` attribute and the `bg-category` utility.

/** The highest hue; the lowest is 0. */
export const maxHue = 359;

/** The quick picks: the ten former colour slots' hues, in slot order. */
export const presetHues: readonly number[] = [225, 140, 82, 42, 330, 185, 10, 290, 240, 110];

/** A new category's hue while no category uses any. */
const firstHue = 225;

/**
 * The hue as a CSS colour in the mode's tone, for chart fills set through `ChartContainer`'s `style`
 * variables; `bg-category` in styles/app.css draws the same with the hue from `--category-hue`.
 */
export function categoryColour(hue: number): string {
  return `oklch(calc(var(--category-l) + var(--category-l-swing) * cos((${hue} - 85) * 1deg)) var(--category-c) ${hue})`;
}

/**
 * The hue furthest from the used ones: the middle (rounded down) of the widest gap between them around the
 * circle, the gap that starts at the smallest hue on a tie; 225 when none is used.
 */
export function freeHue(used: readonly number[]): number {
  const hues = [...new Set(used)].sort((a, b) => a - b);
  const first = hues[0] ?? 0;
  let best: { readonly start: number; readonly width: number } | null = null;
  for (const [index, start] of hues.entries()) {
    // The last gap runs across 359 to the first hue.
    const width = (hues[index + 1] ?? first + 360) - start;
    if (best === null || width > best.width) best = { start, width };
  }
  return best === null ? firstHue : Math.floor(best.start + best.width / 2) % 360;
}

/** Each name from its first hue, ascending: a hue takes the name of the last start at or below it. */
const hueNames: readonly (readonly [start: number, name: string])[] = [
  [0, 'Pink'],
  [15, 'Red'],
  [40, 'Orange'],
  [75, 'Yellow'],
  [105, 'Lime'],
  [130, 'Green'],
  [160, 'Teal'],
  [185, 'Cyan'],
  [215, 'Blue'],
  [250, 'Indigo'],
  [275, 'Purple'],
  [310, 'Magenta'],
  [340, 'Pink'],
];

/** The colour name of a hue in OKLCH hue space. */
export function hueName(hue: number): string {
  let name = 'Pink';
  for (const [start, named] of hueNames) if (start <= hue) name = named;
  return name;
}

/** The hue as the picker's scale and quick picks name it: “Blue, 225 degrees”. */
export function hueText(hue: number): string {
  return `${hueName(hue)}, ${hue} degrees`;
}
