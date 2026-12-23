import { and, desc, eq, gt, isNull, type SQL, sql } from 'drizzle-orm';
import type { SortedBooking } from '../categories/sorted-payees';
import type { OpenBooking } from '../categories/sorting-decisions';
import { neededPayees, type SortingModel } from '../categories/sorting-kinds';
import { payeeKey } from '../payments/payment-key';
import type { Database, Transaction } from './database';
import { ownerOf } from './postgres-booking-locks';
import { accountAccess, accounts, bookingCategories, bookings, categories, categoryRefusals, categorySorting, syncRuns } from './schema';
import { isUuid } from './uuid-text';

/**
 * What starts a run: a sync of a bank login, with the newest run before it, or the user for their older bookings. Null
 * means that the newest run is unknown, so no booking counts as new.
 */
export type SortingScope =
  | { readonly kind: 'sync'; readonly loginId: string; readonly afterRun: number | null }
  | { readonly kind: 'older' };

export interface SortingInput {
  readonly enabled: boolean;
  readonly sorted: readonly SortedBooking[];
  readonly open: readonly OpenBooking[];
  readonly transferId: string | undefined;
}

export interface SortingStatus {
  readonly enabled: boolean;
  readonly ranAt: Date | null;
  readonly model: SortingModel | null;
  readonly set: number;
  readonly suggested: number;
  /** The payees the user sorted by hand, counted up to the number that the model needs. */
  readonly payees: number;
}

interface PayeeRow {
  readonly amountMinor: string;
  readonly counterparty: string | null;
  readonly description: string | null;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const assignmentsPerRead = 1000;

const neverRun: SortingStatus = { enabled: true, ranAt: null, model: null, set: 0, suggested: 0, payees: 0 };

const nothingToSort: SortingInput = { enabled: true, sorted: [], open: [], transferId: undefined };

const newestFirst = [desc(bookings.bookingDate), sql`${bookings.id} collate "C" desc`] as const;

export async function sortingEnabled(tx: Transaction, userId: string): Promise<boolean> {
  const [row] = await tx.select({ enabled: categorySorting.enabled }).from(categorySorting).where(eq(categorySorting.userId, userId));
  return row?.enabled ?? true;
}

function ownedBy(userId: string) {
  return and(eq(accountAccess.accountId, bookings.accountId), ownerOf(userId));
}

function sortedByHand(userId: string) {
  return and(eq(bookingCategories.userId, userId), eq(bookingCategories.source, 'user'));
}

function sortedBookings(tx: Transaction, userId: string): Promise<SortedBooking[]> {
  return tx
    .select({
      id: bookings.id,
      day: bookings.bookingDate,
      categoryId: bookingCategories.categoryId,
      amountMinor: bookings.amountMinor,
      counterparty: bookings.counterparty,
      description: bookings.description,
    })
    .from(bookingCategories)
    .innerJoin(bookings, eq(bookings.id, bookingCategories.bookingId))
    .innerJoin(accountAccess, ownedBy(userId))
    .where(sortedByHand(userId));
}

/** Whether the run may set a category: after a sync, only on what that sync stored first itself. An import counts as older. */
function maySet(scope: SortingScope): SQL<boolean> {
  if (scope.kind === 'older') return sql<boolean>`true`;
  if (scope.afterRun === null || !isUuid(scope.loginId)) return sql<boolean>`false`;
  const isNew = and(
    eq(accounts.loginId, scope.loginId.toLowerCase()),
    gt(bookings.firstSeenRun, scope.afterRun),
    eq(syncRuns.kind, 'sync'),
  );
  return sql<boolean>`coalesce(${isNew}, false)`;
}

function openBookings(tx: Transaction, userId: string, scope: SortingScope): Promise<OpenBooking[]> {
  return tx
    .select({
      id: bookings.id,
      maySet: maySet(scope),
      amountMinor: bookings.amountMinor,
      counterparty: bookings.counterparty,
      description: bookings.description,
    })
    .from(bookings)
    .innerJoin(accountAccess, ownedBy(userId))
    .innerJoin(accounts, eq(accounts.id, bookings.accountId))
    .innerJoin(syncRuns, eq(syncRuns.id, bookings.firstSeenRun))
    .leftJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)))
    .leftJoin(categoryRefusals, and(eq(categoryRefusals.bookingId, bookings.id), eq(categoryRefusals.userId, userId)))
    .where(and(isNull(bookingCategories.bookingId), isNull(categoryRefusals.bookingId)))
    .orderBy(...newestFirst);
}

async function transferOf(tx: Transaction, userId: string): Promise<string | undefined> {
  const [transfer] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.builtIn, 'transfer')));
  return transfer?.id;
}

/** A cursor sorts the assignments once, however many batches it takes to find enough payees. */
async function payeesUpTo(tx: Transaction, userId: string, needed: number): Promise<number> {
  const sorted = tx
    .select({
      amountMinor: sql`${bookings.amountMinor}::text`.as('amountMinor'),
      counterparty: bookings.counterparty,
      description: bookings.description,
    })
    .from(bookingCategories)
    .innerJoin(bookings, eq(bookings.id, bookingCategories.bookingId))
    .innerJoin(accountAccess, ownedBy(userId))
    .where(sortedByHand(userId))
    .orderBy(...newestFirst);
  await tx.execute(sql`declare sorted_bookings no scroll cursor for ${sorted}`);
  const payees = new Set<string>();
  for (;;) {
    const rows = (await tx.execute(
      sql`fetch ${sql.raw(String(assignmentsPerRead))} from sorted_bookings`,
    )) as unknown as readonly PayeeRow[];
    for (const { amountMinor, ...texts } of rows) {
      const payee = payeeKey({ amountMinor: BigInt(amountMinor), ...texts });
      if (payee !== undefined) payees.add(payee);
      if (payees.size === needed) return needed;
    }
    if (rows.length < assignmentsPerRead) return payees.size;
  }
}

export class PostgresSortingReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** What a run decides on: the user's hand-made categories and their open bookings, the newest first, on accounts they own. */
  async input(rawUserId: string, scope: SortingScope): Promise<SortingInput> {
    if (!isUuid(rawUserId)) return nothingToSort;
    const userId = rawUserId.toLowerCase();
    return this.#db.transaction(
      async (tx) => ({
        enabled: await sortingEnabled(tx, userId),
        sorted: await sortedBookings(tx, userId),
        open: await openBookings(tx, userId, scope),
        transferId: await transferOf(tx, userId),
      }),
      snapshotRead,
    );
  }

  async status(rawUserId: string): Promise<SortingStatus> {
    if (!isUuid(rawUserId)) return neverRun;
    const userId = rawUserId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      const [run] = await tx
        .select({
          enabled: categorySorting.enabled,
          ranAt: categorySorting.ranAt,
          model: categorySorting.model,
          set: categorySorting.setCount,
          suggested: categorySorting.suggestedCount,
        })
        .from(categorySorting)
        .where(eq(categorySorting.userId, userId));
      return { ...neverRun, ...run, payees: await payeesUpTo(tx, userId, neededPayees) };
    }, snapshotRead);
  }

  /** The ID of the newest bank read or import of any account, 0 before the first. */
  async newestRun(): Promise<number> {
    const [run] = await this.#db.select({ id: syncRuns.id }).from(syncRuns).orderBy(desc(syncRuns.id)).limit(1);
    return run?.id ?? 0;
  }
}
