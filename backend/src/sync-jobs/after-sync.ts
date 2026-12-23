import type { PostgresGoalRule } from '../storage/postgres-goal-rule';
import type { BalanceForecaster } from './balance-forecaster';
import type { CategorySorter } from './category-sorter';
import { tagGoalPayments } from './goal-tagging';

export interface AfterSyncDeps {
  readonly goalRule: Pick<PostgresGoalRule, 'match' | 'ownersOn'>;
  readonly sorter: Pick<CategorySorter, 'afterSync'>;
  readonly forecaster: Pick<BalanceForecaster, 'afterSync'>;
}

/**
 * Tags the new payments to savings goals, sorts the new bookings and last starts the forecasts of the cash, for every owner.
 * None stops when another fails, and the forecasts go on after it has returned.
 */
export async function tagSortAndForecast(
  { goalRule, sorter, forecaster }: AfterSyncDeps,
  loginId: string,
  afterRun: number | null,
): Promise<void> {
  try {
    await tagGoalPayments(goalRule, loginId);
  } catch {}
  const owners = await goalRule.ownersOn(loginId);
  try {
    await sorter.afterSync(owners, loginId, afterRun);
  } catch {}
  forecaster.afterSync(owners);
}
