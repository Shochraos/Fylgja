import { type Overview, useForecastDays, useForecastUpcoming } from '@/lib/dashboard-reads';
import { forecastAccounts, type TrendProjection, trendProjection } from '@/lib/month-trend';

interface TrendProjectionInput {
  /** The month the trend shows, `YYYY-MM`. */
  readonly month: string;
  /** The current month: the only one the projection reaches. */
  readonly current: string;
  /** The page's Show projection option. */
  readonly shown: boolean;
  readonly overview: Overview;
  readonly trendAccounts: readonly string[] | null;
  /** Coming up's entry count, so the projection shares its read: the next income is the same for any count. */
  readonly upcomingLimit: number;
}

/**
 * The month trend's projection: read only for the current month with the
 * option on and when every trend account can be forecast (`forecastAccounts`);
 * `null` otherwise and while the days are not read.
 */
export function useTrendProjection({
  month,
  current,
  shown,
  overview,
  trendAccounts,
  upcomingLimit,
}: TrendProjectionInput): TrendProjection | null {
  const accounts = forecastAccounts(overview, trendAccounts);
  const enabled = shown && month === current && accounts !== null;
  const days = useForecastDays(month, accounts ?? [], enabled);
  const upcoming = useForecastUpcoming(accounts ?? [], enabled, upcomingLimit);
  // A held-back query still answers what it cached earlier, so the switch and the month decide here.
  return enabled ? trendProjection(days.data, upcoming.data) : null;
}
