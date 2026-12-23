import { and, asc, count, eq } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import { defaultAssumptions, maxEventsPerUser, type NewPlannedEvent, type PlannedEventChange } from '../forecast/forecast-settings-input';
import { type Assumptions, type PlannedEvent, spendingBasisChoices } from '../forecast/forecast-types';
import type { Database, Transaction } from './database';
import { hasPostgresError } from './postgres-errors';
import { requireReadCommitted } from './read-committed';
import { forecastAssumptions, plannedEvents, users } from './schema';
import { isUuid } from './uuid-text';

export type CreateEventResult = { readonly event: PlannedEvent } | 'eventLimitReached' | 'userMissing';

export type UpdateEventResult = { readonly event: PlannedEvent } | 'notFound';

const readCommitted = { isolationLevel: 'read committed' } as const;
const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
const missingUser = { sqlState: '23503', constraint: 'forecast_assumptions_user_id_users_id_fk' } as const;

const eventColumns = {
  id: plannedEvents.id,
  name: plannedEvents.name,
  day: plannedEvents.day,
  amountMinor: plannedEvents.amountMinor,
  currency: plannedEvents.currency,
  repeat: plannedEvents.repeat,
};

const assumptionColumns = {
  spendingBasis: forecastAssumptions.spendingBasis,
  monthlyIncomeMinor: forecastAssumptions.monthlyIncomeMinor,
  investmentReturn: forecastAssumptions.investmentReturn,
  cashWarningMinor: forecastAssumptions.cashWarningMinor,
};

type AssumptionRow = { readonly [K in keyof Assumptions]: K extends 'spendingBasis' ? string : Assumptions[K] };

function assumptionsOfRow(row: AssumptionRow): Assumptions {
  const spendingBasis = spendingBasisChoices.find((basis) => basis === row.spendingBasis);
  requireValid(spendingBasis !== undefined, 'stateUnreadable');
  return { ...row, spendingBasis };
}

function ownedEvent(userId: string, id: string) {
  return and(eq(plannedEvents.id, id.toLowerCase()), eq(plannedEvents.userId, userId.toLowerCase()));
}

function changedValues(change: PlannedEventChange) {
  const { name, day, amountMinor, currency, repeat } = change;
  return {
    ...(name === undefined ? {} : { name }),
    ...(day === undefined ? {} : { day }),
    ...(amountMinor === undefined ? {} : { amountMinor }),
    ...(currency === undefined ? {} : { currency }),
    ...(repeat === undefined ? {} : { repeat }),
  };
}

/** The user's planned events by day, name and id, inside the caller's transaction. */
export function eventsOf(tx: Transaction, userId: string): Promise<PlannedEvent[]> {
  return tx
    .select(eventColumns)
    .from(plannedEvents)
    .where(eq(plannedEvents.userId, userId.toLowerCase()))
    .orderBy(asc(plannedEvents.day), asc(plannedEvents.name), asc(plannedEvents.id));
}

/** The user's stored assumptions, or the defaults, inside the caller's transaction. */
export async function assumptionsOf(tx: Transaction, userId: string): Promise<Assumptions> {
  const [row] = await tx.select(assumptionColumns).from(forecastAssumptions).where(eq(forecastAssumptions.userId, userId.toLowerCase()));
  return row === undefined ? defaultAssumptions : assumptionsOfRow(row);
}

async function lockUser(tx: Transaction, userId: string): Promise<boolean> {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
  return user !== undefined;
}

async function eventCount(tx: Transaction, userId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(plannedEvents).where(eq(plannedEvents.userId, userId));
  return row?.n ?? 0;
}

export class PostgresForecastSettings {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listEvents(userId: string): Promise<readonly PlannedEvent[]> {
    if (!isUuid(userId)) return [];
    return this.#db.transaction((tx) => eventsOf(tx, userId), snapshotRead);
  }

  async createEvent(userId: string, input: NewPlannedEvent, at: Date): Promise<CreateEventResult> {
    if (!isUuid(userId)) return 'userMissing';
    const owner = userId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      if (!(await lockUser(tx, owner))) return 'userMissing';
      if ((await eventCount(tx, owner)) >= maxEventsPerUser) return 'eventLimitReached';
      const { name, day, amountMinor, currency, repeat } = input;
      const [event] = await tx
        .insert(plannedEvents)
        .values({ userId: owner, name, day, amountMinor, currency, repeat, createdAt: at })
        .returning(eventColumns);
      requireValid(event !== undefined, 'stateWriteFailed');
      return { event };
    }, readCommitted);
  }

  async updateEvent(userId: string, id: string, change: PlannedEventChange): Promise<UpdateEventResult> {
    if (!isUuid(userId) || !isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const values = changedValues(change);
      const [event] =
        Object.keys(values).length === 0
          ? await tx.select(eventColumns).from(plannedEvents).where(ownedEvent(userId, id))
          : await tx.update(plannedEvents).set(values).where(ownedEvent(userId, id)).returning(eventColumns);
      return event === undefined ? 'notFound' : { event };
    }, readCommitted);
  }

  async deleteEvent(userId: string, id: string): Promise<'deleted' | 'notFound'> {
    if (!isUuid(userId) || !isUuid(id)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const removed = await tx.delete(plannedEvents).where(ownedEvent(userId, id)).returning({ id: plannedEvents.id });
      return removed.length === 0 ? 'notFound' : 'deleted';
    }, readCommitted);
  }

  async assumptions(userId: string): Promise<Assumptions> {
    if (!isUuid(userId)) return defaultAssumptions;
    return this.#db.transaction((tx) => assumptionsOf(tx, userId), snapshotRead);
  }

  async replaceAssumptions(userId: string, assumptions: Assumptions): Promise<Assumptions | 'userMissing'> {
    if (!isUuid(userId)) return 'userMissing';
    const { spendingBasis, monthlyIncomeMinor, investmentReturn, cashWarningMinor } = assumptions;
    const values = { spendingBasis, monthlyIncomeMinor, investmentReturn, cashWarningMinor };
    try {
      return await this.#db.transaction(async (tx) => {
        await requireReadCommitted(tx);
        const [row] = await tx
          .insert(forecastAssumptions)
          .values({ userId: userId.toLowerCase(), ...values })
          .onConflictDoUpdate({ target: forecastAssumptions.userId, set: values })
          .returning(assumptionColumns);
        requireValid(row !== undefined, 'stateWriteFailed');
        return assumptionsOfRow(row);
      }, readCommitted);
    } catch (error) {
      if (hasPostgresError(error, missingUser)) return 'userMissing';
      throw error;
    }
  }
}
