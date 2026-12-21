import type { ChartConfig } from '@/components/ui/chart';
import { categoryColour } from '@/lib/category-colours';
import type { Slice } from '@/lib/spending-shape';

// How a spending slice is drawn in every chart: a category in its hue's
// colour; Uncategorized quiet in `muted-foreground`; Other in `muted-foreground`
// with a dashed outline; Pending as an outline only (ruling 9).

type Drawn = Pick<Slice, 'kind' | 'hue'>;

/** The slice's series key in a chart's config: `s0`, `s1`, … (category IDs are not safe data keys). */
export function seriesKey(index: number): string {
  return `s${index}`;
}

/** The `--color-<key>` of each slice for `ChartContainer`'s `style` (no inline `<style>` under the CSP). */
export function sliceConfig(slices: readonly (Drawn & { readonly label: string })[]): ChartConfig {
  return Object.fromEntries(
    slices.map((slice, index) => [
      seriesKey(index),
      { label: slice.label, color: slice.hue === null ? 'var(--muted-foreground)' : categoryColour(slice.hue) },
    ]),
  );
}

/** SVG paint of a slice drawn as an area (donut sector, stacked column). */
export function slicePaint(slice: Drawn, index: number) {
  const colour = `var(--color-${seriesKey(index)})`;
  switch (slice.kind) {
    case 'pending':
      return { fill: 'transparent', fillOpacity: 1, stroke: colour, strokeWidth: 1.5, strokeDasharray: undefined };
    case 'other':
      return { fill: colour, fillOpacity: 0.2, stroke: colour, strokeWidth: 1.5, strokeDasharray: '3 2' };
    case 'uncategorized':
      return { fill: colour, fillOpacity: 0.45, stroke: undefined, strokeWidth: undefined, strokeDasharray: undefined };
    case 'category':
      return { fill: colour, fillOpacity: 1, stroke: undefined, strokeWidth: undefined, strokeDasharray: undefined };
  }
}

const swatches = {
  uncategorized: 'bg-muted-foreground/45',
  other: 'border border-dashed border-muted-foreground bg-muted-foreground/20',
  pending: 'border border-muted-foreground',
} as const;

/** The classes of a slice's legend dot or ranking bar; a category's takes its hue from `--category-hue` in its `style`. */
export function sliceSwatch(slice: Drawn): string {
  return slice.kind === 'category' ? 'bg-category' : swatches[slice.kind];
}
