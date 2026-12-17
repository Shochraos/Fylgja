const maxPeriodDays = 366;

const dayMillis = 86_400_000;

export interface Period {
  readonly from: string;
  readonly to: string;
}

function daySpan({ from, to }: Period): number {
  return (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / dayMillis + 1;
}

/** Whether a period of calendar days runs forwards and spans at most 366 days, as the spending and transaction reads require. */
export function isReadablePeriod(period: Period): boolean {
  return period.from <= period.to && daySpan(period) <= maxPeriodDays;
}
