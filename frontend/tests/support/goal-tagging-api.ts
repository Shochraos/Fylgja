import type { BookedEntry, TransactionEntry } from '../../src/lib/category-reads';
import { type GoalFixture, goalApi } from './goal-api';
import { type CategoryApi, categoryApi, type MockApi } from './mock-api';

// The category routes and the goal routes over one set of tags: a tag write changes the goal that the next read of the
// transactions names. The write takes and refuses bookings as the API does.

export type GoalTagFixture = NonNullable<BookedEntry['goal']>;

export interface TaggingApiOptions {
  /** The day the entries are listed as of. */
  readonly today: string;
  readonly goals: readonly GoalFixture[];
  /** The tags at the start, by booking ID. */
  readonly tags?: Readonly<Record<string, GoalTagFixture>>;
  /** The category routes under the tags; fresh ones by default. */
  readonly categories?: CategoryApi;
}

export interface TaggingApi {
  readonly handlers: MockApi;
  /** The tags as the next read of the transactions names them, by booking ID. */
  readonly tags: ReadonlyMap<string, GoalTagFixture>;
}

export function taggingApi({ today, goals, tags: initial = {}, categories = categoryApi({ today }) }: TaggingApiOptions): TaggingApi {
  const listTransactions = categories.handlers['GET /api/transactions'];
  if (listTransactions === undefined) throw new Error('The category mock answers the transactions.');
  const tags = new Map(Object.entries(initial));
  // Every booking a page has listed; only those can be tagged.
  const listed = new Map<string, BookedEntry>();

  const fits = (goal: GoalFixture, booking: BookedEntry) =>
    !goal.archived &&
    goal.kind !== 'balance' &&
    goal.currency === booking.currency &&
    (goal.kind === 'elsewhere' || goal.account?.id === booking.account.id);

  const handlers: MockApi = {
    ...categories.handlers,
    ...goalApi({ goals, today }).handlers,
    'GET /api/transactions': async (request) => {
      const reply = await listTransactions(request);
      const answer = reply.json as { transactions?: readonly TransactionEntry[] };
      if (answer.transactions === undefined) return reply;
      const transactions = answer.transactions.map((entry) => {
        if (entry.kind !== 'booked') return entry;
        listed.set(entry.id, entry);
        return { ...entry, goal: tags.get(entry.id) ?? null };
      });
      return { ...reply, json: { ...answer, transactions } };
    },
    'PUT /api/goals/tags': ({ body }) => {
      const { bookings, goalId } = body as { bookings: readonly string[]; goalId: string | null };
      if (bookings.length < 1 || bookings.length > 500) return { status: 400, json: { error: 'invalidRequest' } };
      const chosen = bookings.map((id) => listed.get(id));
      const goal = goals.find(({ id }) => id === goalId);
      if (chosen.includes(undefined) || (goalId !== null && goal === undefined)) return { status: 404, json: { error: 'notFound' } };
      if (goal !== undefined && !chosen.every((booking) => booking !== undefined && fits(goal, booking)))
        return { status: 400, json: { error: 'goalMismatch' } };
      for (const id of bookings) {
        if (goal === undefined) tags.delete(id);
        else tags.set(id, { id: goal.id, source: 'user' });
      }
      return { status: 204 };
    },
  };
  return { handlers, tags };
}
