import { reasonOf } from './api-errors';
import { messageFor } from './auth-messages';
import type { BookedEntry } from './category-reads';
import { type Goal, useGoals } from './goal-reads';
import { type GoalTag, useTagBookings, useUnsettledTags } from './goal-writes';
import { isSessionReason } from './session';
import { showToast } from './toast';

// Tagging bookings to savings goals from the transactions table. A tag shows
// at once and goes back when its write fails, which a toast then explains.

/** A booking as far as goals look at it. */
export type TaggableBooking = Pick<BookedEntry, 'id' | 'account' | 'currency' | 'goal'>;

function takesBookings(goal: Goal): boolean {
  return !goal.archived && goal.kind !== 'balance';
}

/** The goals that take every one of `bookings` (`goalTakes` in backend/src/goals/goal-fit.ts). */
export function goalsFor(goals: readonly Goal[], bookings: readonly TaggableBooking[]): readonly Goal[] {
  return goals.filter(
    (goal) =>
      takesBookings(goal) &&
      bookings.every(
        ({ account, currency }) => currency === goal.currency && (goal.kind === 'elsewhere' || goal.account?.id === account.id),
      ),
  );
}

export interface GoalTagging {
  /** Every goal of the user, archived ones included, because bookings stay tagged to those. */
  readonly goals: readonly Goal[];
  /** A tag write is running. */
  readonly busy: boolean;
  /** The goal the booking is tagged to, with the writes that are still running. */
  readonly goalOf: (booking: TaggableBooking) => Goal | undefined;
  /** Tags the bookings to the goal, or takes them off their goals; answers whether that went through. */
  readonly tag: (bookings: readonly TaggableBooking[], goal: Goal | null) => Promise<boolean>;
}

/** The booking's tag as it will be once the running writes have gone through. */
function tagOf({ id, goal }: TaggableBooking, unsettled: readonly GoalTag[]): TaggableBooking['goal'] {
  const write = unsettled.filter(({ bookings }) => bookings.includes(id)).at(-1);
  if (write === undefined) return goal;
  return write.goalId === null ? null : { id: write.goalId, source: 'user' };
}

/** Whether choosing `goal` changes the tag; choosing an automatic tag's own goal confirms it. */
function changes(tag: TaggableBooking['goal'], goal: Goal | null): boolean {
  return goal === null ? tag !== null : tag?.id !== goal.id || tag.source !== 'user';
}

/**
 * `null` when the user has no active goal that takes bookings or the goals cannot be read, and `undefined` until the
 * first read of the goals has answered or failed. A later try keeps `null`, so the table stays while it runs. `onTagged`
 * gets each saved tag.
 */
export function useGoalTagging(onTagged?: (tag: GoalTag) => void): GoalTagging | null | undefined {
  const read = useGoals();
  const write = useTagBookings(onTagged);
  const unsettled = useUnsettledTags();
  const goals = read.data;
  if (goals === undefined) return read.failureCount === 0 && !read.isFetched ? undefined : null;
  if (!goals.some(takesBookings)) return null;
  return {
    goals,
    busy: unsettled.length > 0,
    goalOf: (booking) => {
      const tag = tagOf(booking, unsettled);
      return tag === null ? undefined : goals.find(({ id }) => id === tag.id);
    },
    tag: async (bookings, goal) => {
      const changed = bookings.filter((booking) => changes(tagOf(booking, unsettled), goal));
      if (changed.length === 0) return true;
      try {
        await write.mutateAsync({ bookings: changed.map(({ id }) => id), goalId: goal?.id ?? null });
        return true;
      } catch (error) {
        const reason = reasonOf(error);
        if (!isSessionReason(reason))
          showToast({ title: `Nothing was ${goal === null ? 'removed' : 'tagged'}. ${messageFor(reason)}`, tone: 'failure' });
        return false;
      }
    },
  };
}
