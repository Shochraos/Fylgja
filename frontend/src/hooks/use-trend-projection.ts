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
  /** The currency of the balance the projection continues; `null` while there is none. */
  readonly currency: string | null;
}

interface ShownProjection {
  /** `null` while the trend shows no projection, or none is read yet. */
  readonly projection: TrendProjection | null;
  /** A newer answer is on its way. */
  readonly stale: boolean;
}

/**
 * The month trend's projection: read only for the current month with the
 * option on and when every trend account can be forecast (`forecastAccounts`).
 * After another choice of accounts the previous projection stays until the new
 * one arrives.
 */
export function useTrendProjection({
  month,
  current,
  shown,
  overview,
  trendAccounts,
  upcomingLimit,
  currency,
}: TrendProjectionInput): ShownProjection {
  const accounts = shown && month === current ? forecastAccounts(overview, trendAccounts) : null;
  const days = useForecastDays(month, accounts);
  const upcoming = useForecastUpcoming(accounts, upcomingLimit);
  return {
    projection: trendProjection(days.data, upcoming.data, currency),
    stale: days.isPlaceholderData || upcoming.isPlaceholderData,
  };
}
