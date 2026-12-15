import type { Me } from './session';

// The seven colour schemes the account can choose, in the order the settings
// show them. Only this list and the stylesheet name schemes; components use
// tokens. The backend owns the set: a value it adds fails the typecheck here.

export type ColourScheme = Me['preferences']['colourScheme'];

interface SchemeLabel {
  readonly name: string;
  /** The names of its light and dark variants. */
  readonly variants: string;
}

export const schemeLabels: Readonly<Record<ColourScheme, SchemeLabel>> = {
  mono: { name: 'Mono', variants: 'Paper and Ink' },
  kanagawa: { name: 'Kanagawa', variants: 'Lotus and Wave' },
  catppuccin: { name: 'Catppuccin', variants: 'Latte and Mocha' },
  nord: { name: 'Nord', variants: 'Snow Storm and Polar Night' },
  gruvbox: { name: 'Gruvbox', variants: 'Light and Dark' },
  'rose-pine': { name: 'Rosé Pine', variants: 'Dawn and Main' },
  petrol: { name: 'Petrol', variants: 'Light and Dark' },
};

export const colourSchemes = Object.keys(schemeLabels) as readonly ColourScheme[];

export function isColourScheme(value: string): value is ColourScheme {
  return Object.hasOwn(schemeLabels, value);
}
