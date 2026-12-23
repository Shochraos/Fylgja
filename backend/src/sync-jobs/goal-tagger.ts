import { accountDay } from '../banking/fints/checks';
import type { RuleTag } from '../goals/goal-rule';
import { waitAtMost } from '../ml/bounded-wait';
import type { GoalModel } from '../ml/goal-model';
import type { RunQueue } from '../ml/run-queue';
import type { PostgresGoalRule } from '../storage/postgres-goal-rule';
import type { PostgresGoalTaggingReads } from '../storage/postgres-goal-tagging-reads';
import type { PostgresGoalTaggingWrites } from '../storage/postgres-goal-tagging-writes';
import { goalTaggingOutcome } from './goal-tagging-outcome';

export const goalRunNotSaved = 'Savings goals: a run could not be saved.';

const syncWaitMs = 15_000;

export interface GoalTaggerDeps {
  readonly reads: Pick<PostgresGoalTaggingReads, 'input'>;
  readonly writes: Pick<PostgresGoalTaggingWrites, 'store'>;
  readonly rule: Pick<PostgresGoalRule, 'match'>;
  readonly model: GoalModel;
  readonly queue: RunQueue;
  readonly clock: () => Date;
  readonly log: (line: string) => void;
  readonly waitMs?: number;
}

/** The last run that the user asked for on a goal. */
export interface GoalMatch {
  readonly running: boolean;
  /** How many bookings it tagged; null while it goes on, when it failed, and before the first one since the server started. */
  readonly tagged: number | null;
}

type GoalIds = ReadonlySet<string>;

type TagCounts = ReadonlyMap<string, number>;

const nothingTagged: TagCounts = new Map();

function countsOf(tags: readonly RuleTag[]): TagCounts {
  const counts = new Map<string, number>();
  for (const { goalId } of tags) counts.set(goalId, (counts.get(goalId) ?? 0) + 1);
  return counts;
}

/** Tags bookings to the goals of one user at a time, by the model or, where it cannot, by the rule. */
export class GoalTagger {
  readonly #deps: GoalTaggerDeps;
  /** The goals that a user has asked about and no run has taken yet. One user never has two such runs. */
  readonly #waiting = new Map<string, Set<string>>();
  readonly #matches = new Map<string, GoalMatch & { readonly goalIds: GoalIds }>();

  constructor(deps: GoalTaggerDeps) {
    this.#deps = deps;
  }

  /** Queues one run per user for all their goals and waits for them, but not so long that a slow one holds up the bank login. */
  async afterSync(userIds: readonly string[]): Promise<void> {
    const runs = userIds.map((userId) => this.#run(userId, null));
    await waitAtMost(Promise.all(runs), this.#deps.waitMs ?? syncWaitMs);
  }

  /** Asks for a run on one goal. A run of the user that still waits takes it along. */
  match(rawUserId: string, rawGoalId: string): void {
    const [userId, goalId] = [rawUserId.toLowerCase(), rawGoalId.toLowerCase()];
    const waiting = this.#waiting.get(userId);
    const goalIds = waiting ?? new Set<string>();
    goalIds.add(goalId);
    this.#matches.set(goalId, { running: true, tagged: null, goalIds });
    if (waiting !== undefined) return;
    this.#waiting.set(userId, goalIds);
    void this.#runRequested(userId, goalIds);
  }

  matchOf(goalId: string): GoalMatch {
    const { running, tagged } = this.#matches.get(goalId.toLowerCase()) ?? { running: false, tagged: null };
    return { running, tagged };
  }

  /** Drops what is known about the last run on a goal that has been deleted. */
  forget(goalId: string): void {
    this.#matches.delete(goalId.toLowerCase());
  }

  async #runRequested(userId: string, goalIds: GoalIds): Promise<void> {
    const counts = await this.#run(userId, goalIds);
    for (const goalId of goalIds) {
      // A goal that was asked about again meanwhile belongs to the later run.
      if (this.#matches.get(goalId)?.goalIds !== goalIds) continue;
      this.#matches.set(goalId, { running: false, tagged: counts === undefined ? null : (counts.get(goalId) ?? 0), goalIds });
    }
  }

  /** The number of new tags by goal, or none when the run failed or the server stops. Null as the goals means all of the user's. */
  async #run(userId: string, goalIds: GoalIds | null): Promise<TagCounts | undefined> {
    try {
      const counts = await this.#deps.queue.add((signal) => {
        if (this.#waiting.get(userId) === goalIds) this.#waiting.delete(userId);
        return this.#tag(userId, goalIds, signal);
      });
      return counts === 'dropped' ? undefined : counts;
    } catch {
      this.#deps.log(goalRunNotSaved);
      return undefined;
    }
  }

  async #tag(userId: string, goalIds: GoalIds | null, signal: AbortSignal): Promise<TagCounts | undefined> {
    const { reads, writes, model, clock } = this.#deps;
    const found = await goalTaggingOutcome(await reads.input(userId, accountDay(clock())), model, signal);
    if (signal.aborted) return undefined;
    if (found === 'useRule') return this.#tagByRule(userId, goalIds);
    return countsOf(await writes.store(userId, goalIds === null ? found : found.filter(({ goalId }) => goalIds.has(goalId))));
  }

  async #tagByRule(userId: string, goalIds: GoalIds | null): Promise<TagCounts> {
    const { rule } = this.#deps;
    if (goalIds === null) {
      await rule.match(userId, null);
      return nothingTagged;
    }
    const counts = new Map<string, number>();
    for (const goalId of goalIds) {
      const matched = await rule.match(userId, goalId);
      if (typeof matched !== 'string') counts.set(goalId, matched.tagged);
    }
    return counts;
  }
}
