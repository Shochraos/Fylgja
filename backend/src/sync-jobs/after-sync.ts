import type { PostgresGoalRule } from '../storage/postgres-goal-rule';
import type { CategorySorter } from './category-sorter';
import { tagGoalPayments } from './goal-tagging';

export interface AfterSyncDeps {
  readonly goalRule: Pick<PostgresGoalRule, 'match' | 'ownersOn'>;
  readonly sorter: Pick<CategorySorter, 'afterSync'>;
}

/** Tags the new payments to savings goals and sorts the new bookings, for every owner; neither stops when the other fails. */
export async function tagAndSort({ goalRule, sorter }: AfterSyncDeps, loginId: string, afterRun: number | null): Promise<void> {
  try {
    await tagGoalPayments(goalRule, loginId);
  } catch {}
  try {
    await sorter.afterSync(await goalRule.ownersOn(loginId), loginId, afterRun);
  } catch {}
}
