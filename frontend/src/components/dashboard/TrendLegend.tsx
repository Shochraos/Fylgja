// The month trend's legend: the balance, the dashed projection when the chart
// draws it, and the dotted month before when it is compared.

interface TrendLegendProps {
  /** The chart draws the dashed projection. */
  readonly projected: boolean;
  /** The month before's name, for the dotted series; `null` without it. */
  readonly previous: string | null;
}

export function TrendLegend({ projected, previous }: TrendLegendProps) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-0.5 w-4 rounded-full bg-chart-1" />
        Balance
      </li>
      {projected ? (
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="w-4 border-t-2 border-dashed border-chart-1" />
          Projection
        </li>
      ) : null}
      {previous === null ? null : (
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="w-4 border-t-2 border-dotted border-muted-foreground" />
          {previous}
        </li>
      )}
    </ul>
  );
}
