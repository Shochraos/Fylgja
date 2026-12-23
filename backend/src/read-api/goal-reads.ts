import { accountDay } from '../banking/fints/checks';
import type { AutomaticTagState, TagSource } from '../goals/goal-kinds';
import { type GoalProgress, goalProgress } from '../goals/goal-progress';
import { bankAmounts, manualAmounts, type SavedAmounts, taggedAmounts } from '../goals/saved-amounts';
import { taggingPlaces } from '../goals/tagging-places';
import type { GoalRecord, GoalSnapshot, PostgresGoalReads, TaggedBooking } from '../storage/postgres-goal-reads';

export interface GoalAccount {
  readonly id: string;
  readonly displayName: string;
  readonly source: 'bank' | 'manual';
}

export interface GoalView {
  readonly goal: GoalRecord;
  readonly account: GoalAccount | null;
  readonly progress: GoalProgress;
  readonly tags: Readonly<Record<TagSource, number>> | null;
  readonly automatic: AutomaticTagState | null;
}

/** The account a goal names, while the user owns it, with its balance. */
interface OwnedAccount {
  readonly account: GoalAccount;
  readonly balance: SavedAmounts | null;
}

function ownedAccount({ accounts, manual }: GoalSnapshot, goal: GoalRecord): OwnedAccount | null {
  const bank = accounts.find(({ id, role }) => id === goal.accountId && role === 'owner');
  if (bank !== undefined) {
    const { id, displayName, current, history } = bank;
    return { account: { id, displayName, source: 'bank' }, balance: bankAmounts(current?.amountMinor ?? null, history) };
  }
  const entered = manual.find(({ id, role }) => id === goal.manualAccountId && role === 'owner');
  if (entered === undefined) return null;
  const { id, displayName, entries } = entered;
  return { account: { id, displayName, source: 'manual' }, balance: manualAmounts(entries) };
}

function savedFor(goal: GoalRecord, owned: OwnedAccount | null, tagged: readonly TaggedBooking[]): SavedAmounts | null {
  const { kind, startingMinor, createdDay } = goal;
  if (kind === 'balance') return owned?.balance ?? null;
  if (kind === 'account' && owned === null) return null;
  return taggedAmounts({ kind, startingMinor, createdDay, bookings: tagged });
}

function goalView(goal: GoalRecord, snapshot: GoalSnapshot, today: string): GoalView {
  const owned = ownedAccount(snapshot, goal);
  const tagged = snapshot.tagged.filter((booking) => booking.goalId === goal.id);
  const progress = goalProgress(goal, savedFor(goal, owned, tagged), today);
  const base = { goal, account: owned?.account ?? null, progress };
  if (goal.kind === 'balance') return { ...base, tags: null, automatic: null };
  const taggedBy = (source: TagSource) => tagged.filter((booking) => booking.source === source);
  const byUser = taggedBy('user');
  const tags = { user: byUser.length, rule: taggedBy('rule').length, model: taggedBy('model').length };
  return { ...base, tags, automatic: taggingPlaces(byUser).size > 0 ? 'active' : 'notEnoughTags' };
}

/** Composes one snapshot and the goal rules for the goals of one user. */
export class GoalReads {
  readonly #snapshots: Pick<PostgresGoalReads, 'snapshot'>;
  readonly #clock: () => Date;

  constructor(snapshots: Pick<PostgresGoalReads, 'snapshot'>, clock: () => Date) {
    this.#snapshots = snapshots;
    this.#clock = clock;
  }

  async list(userId: string): Promise<readonly GoalView[]> {
    const today = accountDay(this.#clock());
    const snapshot = await this.#snapshots.snapshot(userId, today);
    return snapshot.goals.map((goal) => goalView(goal, snapshot, today));
  }
}
