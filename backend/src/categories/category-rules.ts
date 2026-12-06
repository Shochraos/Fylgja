import { parseDisplayLabel } from '../banking/display-label';

export const builtInCategories = ['transfer'] as const;

export type BuiltInCategory = (typeof builtInCategories)[number];

export const colourSlots = 10;

export const maxCategoriesPerUser = 100;

export const maxAssignedBookings = 500;

export const transferCategory = { name: 'Transfer', colour: 10, builtIn: 'transfer' } as const satisfies {
  name: string;
  colour: number;
  builtIn: BuiltInCategory;
};

const reservedNames: ReadonlySet<string> = new Set(['uncategorized', 'transfer']);

export function parseCategoryName(value: unknown): string | 'categoryNameInvalid' | 'categoryNameTaken' {
  const name = parseDisplayLabel(value);
  if (name === undefined) return 'categoryNameInvalid';
  return reservedNames.has(name.toLowerCase()) ? 'categoryNameTaken' : name;
}

export function parseColour(value: unknown): number | 'colourInvalid' {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= colourSlots ? value : 'colourInvalid';
}
