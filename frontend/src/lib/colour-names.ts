import { hsvOf } from './colour-space';

// Colour names for screen readers.

/** Each name from its first HSV hue, ascending: a hue takes the name of the last start at or below it. */
const hueNames: readonly (readonly [start: number, name: string])[] = [
  [0, 'Red'],
  [15, 'Orange'],
  [39, 'Yellow'],
  [61, 'Lime'],
  [91, 'Green'],
  [150, 'Teal'],
  [172, 'Cyan'],
  [192, 'Blue'],
  [245, 'Purple'],
  [290, 'Magenta'],
  [325, 'Pink'],
  [353, 'Red'],
];

function colourName(hex: string): string {
  const { hue, saturation, brightness } = hsvOf(hex, 0);
  if (brightness < 0.1) return 'Black';
  if (saturation < 0.1) return brightness >= 0.95 ? 'White' : 'Grey';
  let name = 'Red';
  for (const [start, named] of hueNames) if (start <= hue) name = named;
  if (brightness < 0.6) return `Dark ${name.toLowerCase()}`;
  return saturation < 0.35 ? `Light ${name.toLowerCase()}` : name;
}

/** The colour as the picker and its opener name it: “Blue, #3b82f6”. */
export function colourText(hex: string): string {
  return `${colourName(hex)}, ${hex}`;
}
