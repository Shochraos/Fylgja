import type { Category } from './category-reads';
import { hexOf, hsvOf } from './colour-space';
import { presetColours } from './preset-colours';

const [firstColour = '#1a99bf'] = presetColours;

/** Below this saturation a colour looks grey, and its hue says nothing. */
const greySaturation = 0.1;

/**
 * The colour a new category starts with: the hue furthest from those of the user's own categories, which is the middle
 * (rounded down) of the widest gap between them around the circle, the gap that starts at the smallest hue on a tie. The
 * first quick pick while there is no hue to stay away from. Transfer does not count, because it is drawn with its icon.
 */
export function newCategoryColour(categories: readonly Pick<Category, 'builtIn' | 'colour'>[]): string {
  const hues = categories
    .filter(({ builtIn }) => builtIn === null)
    .map(({ colour }) => hsvOf(colour, 0))
    .filter(({ saturation }) => saturation >= greySaturation)
    .map(({ hue }) => hue)
    .sort((a, b) => a - b);
  const [first] = hues;
  if (first === undefined) return firstColour;
  let best = { start: first, width: 0 };
  for (const [index, start] of hues.entries()) {
    // The last gap runs across 360 to the first hue.
    const width = (hues[index + 1] ?? first + 360) - start;
    if (width > best.width) best = { start, width };
  }
  return hexOf({ hue: Math.floor(best.start + best.width / 2) % 360, saturation: 0.6, brightness: 0.8 });
}
