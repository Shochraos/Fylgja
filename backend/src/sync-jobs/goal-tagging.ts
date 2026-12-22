import type { PostgresGoalRule } from '../storage/postgres-goal-rule';

/** Runs the goal rule for every owner of the login's accounts, one after the other; one owner's failure stops no other. */
export async function tagGoalPayments(rule: Pick<PostgresGoalRule, 'match' | 'ownersOn'>, loginId: string): Promise<void> {
  for (const userId of await rule.ownersOn(loginId)) {
    try {
      await rule.match(userId, null);
    } catch {}
  }
}
