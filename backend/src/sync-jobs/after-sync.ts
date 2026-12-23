import type { PostgresGoalRule } from '../storage/postgres-goal-rule';
import type { BalanceForecaster } from './balance-forecaster';
import type { CategorySorter } from './category-sorter';
import type { GoalTagger } from './goal-tagger';

export interface AfterSyncDeps {
  readonly goalRule: Pick<PostgresGoalRule, 'ownersOn'>;
  readonly tagger: Pick<GoalTagger, 'afterSync'>;
  readonly sorter: Pick<CategorySorter, 'afterSync'>;
  readonly forecaster: Pick<BalanceForecaster, 'afterSync'>;
}

/**
 * Tags bookings to savings goals, sorts the new ones and last starts the forecasts of the cash, for every owner. Each of the
 * first two waits only so long for its runs, both at the same time. None stops when another fails, and the forecasts go on
 * after it has returned.
 */
export async function tagSortAndForecast(
  { goalRule, tagger, sorter, forecaster }: AfterSyncDeps,
  loginId: string,
  afterRun: number | null,
): Promise<void> {
  const owners = await goalRule.ownersOn(loginId);
  await Promise.allSettled([tagger.afterSync(owners), sorter.afterSync(owners, loginId, afterRun)]);
  forecaster.afterSync(owners);
}
