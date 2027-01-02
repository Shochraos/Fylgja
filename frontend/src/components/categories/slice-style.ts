import type { ChartConfig } from '@/components/ui/chart';
import type { Slice } from '@/lib/spending-shape';

// How a spending slice is drawn in every chart: a category in its exact
// colour with a thin black outline; Uncategorized quiet in `muted-foreground`;
// Other in `muted-foreground` with a dashed outline (ruling 9).

type Drawn = Pick<Slice, 'kind' | 'colour'>;

/**
 * The opacity of a slice's colour under text: Map's tiles and Flow's bands. Muted text over it keeps 4.5:1 for any
 * category colour in every scheme (contrast.spec.ts).
 */
export const tintOpacity = 0.1;

/** Whether an area this many pixels thick still shows its colour between two lines of the outline; a thinner one has none. */
export function outlineFits(thickness: number): boolean {
  return thickness >= 3;
}

/**
 * The order in which touching slices paint, lowest first. Neighbours share the line between them, and the later one covers
 * half of it: the categories come after the quiet slices, which keeps their outline whole, and a slice too thin for an
 * outline comes last, which keeps its colour in sight.
 */
export function paintRank(kind: Slice['kind'], thickness: number): number {
  if (!outlineFits(thickness)) return 2;
  return kind === 'category' ? 1 : 0;
}

/** The slice's series key in a chart's config: `s0`, `s1`, … (category IDs are not safe data keys). */
export function seriesKey(index: number): string {
  return `s${index}`;
}

/** The `--color-<key>` of each slice for `ChartContainer`'s `style` (no inline `<style>` under the CSP). */
export function sliceConfig(slices: readonly (Drawn & { readonly label: string })[]): ChartConfig {
  return Object.fromEntries(
    slices.map((slice, index) => [seriesKey(index), { label: slice.label, color: slice.colour ?? 'var(--muted-foreground)' }]),
  );
}

/** SVG paint of a slice drawn as an area (donut sector, stacked column, Flow node). */
export function slicePaint(slice: Drawn, index: number) {
  const colour = `var(--color-${seriesKey(index)})`;
  switch (slice.kind) {
    case 'other':
      return { fill: colour, fillOpacity: 0.2, stroke: colour, strokeWidth: 1.5, strokeDasharray: '3 2' };
    case 'uncategorized':
      return { fill: colour, fillOpacity: 0.45, stroke: undefined, strokeWidth: undefined, strokeDasharray: undefined };
    case 'category':
      return { fill: colour, fillOpacity: 1, stroke: 'var(--category-outline)', strokeWidth: 1, strokeDasharray: undefined };
  }
}

const swatches = {
  uncategorized: 'bg-muted-foreground/45',
  other: 'border border-dashed border-muted-foreground bg-muted-foreground/20',
} as const;

/** The classes of a slice's legend dot or ranking bar; a category's takes its colour from `--category-colour` in its `style`. */
export function sliceSwatch(slice: Drawn): string {
  return slice.kind === 'category' ? 'bg-category' : swatches[slice.kind];
}
