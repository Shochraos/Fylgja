import { parseDisplayLabel } from '../banking/display-label';

export const builtInCategories = ['transfer'] as const;

export type BuiltInCategory = (typeof builtInCategories)[number];

/** A stored colour: `#rrggbb` in lower case. */
export const colourPattern = /^#[0-9a-f]{6}$/;

/** An sRGB colour that passed `parseColour`; the type keeps it apart from a refusal's reason. */
export type Colour = `#${string}`;

export const maxCategoriesPerUser = 100;

export const maxAssignedBookings = 500;

export const transferCategory = { name: 'Transfer', colour: '#b0b257', builtIn: 'transfer' } as const satisfies {
  name: string;
  colour: Colour;
  builtIn: BuiltInCategory;
};

const reservedNames: ReadonlySet<string> = new Set(['uncategorized', 'transfer']);

export function parseCategoryName(
  value: unknown,
): { readonly name: string } | { readonly reason: 'categoryNameInvalid' | 'categoryNameTaken' } {
  const name = parseDisplayLabel(value);
  if (name === undefined) return { reason: 'categoryNameInvalid' };
  return reservedNames.has(name.toLowerCase()) ? { reason: 'categoryNameTaken' } : { name };
}

/** Takes `#rrggbb` in upper or lower case and gives it in lower case, as it is stored. */
export function parseColour(value: unknown): Colour | 'colourInvalid' {
  const colour = typeof value === 'string' ? value.toLowerCase() : '';
  return isColour(colour) ? colour : 'colourInvalid';
}

function isColour(text: string): text is Colour {
  return colourPattern.test(text);
}
