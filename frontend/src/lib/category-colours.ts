// A category's colour slot (1 to 10) as the `category-N` tokens: the only
// colours a category may take. Each class is written out in full so Tailwind
// generates it.

/** The number of colour slots (`colourSlots` in backend/src/categories/category-rules.ts). */
export const colourSlots = 10;

export const colourSlotList: readonly number[] = Array.from({ length: colourSlots }, (_, index) => index + 1);

const swatches: Readonly<Record<number, string>> = {
  1: 'bg-category-1',
  2: 'bg-category-2',
  3: 'bg-category-3',
  4: 'bg-category-4',
  5: 'bg-category-5',
  6: 'bg-category-6',
  7: 'bg-category-7',
  8: 'bg-category-8',
  9: 'bg-category-9',
  10: 'bg-category-10',
};

/** A filled dot or swatch in the slot's colour. */
export function categorySwatch(slot: number): string {
  return swatches[slot] ?? 'bg-muted-foreground';
}

/** The slot's colour as a CSS value, for chart fills set through `ChartContainer`'s `style` variables. */
export function categoryColour(slot: number): string {
  return slot >= 1 && slot <= colourSlots ? `var(--category-${slot})` : 'var(--muted-foreground)';
}

/** The lowest slot no category uses; slot 1 when every slot is taken (ruling 15). */
export function lowestFreeSlot(categories: readonly { readonly colour: number }[]): number {
  const used = new Set(categories.map(({ colour }) => colour));
  return colourSlotList.find((slot) => !used.has(slot)) ?? 1;
}
