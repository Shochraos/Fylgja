import { and, eq, sql } from 'drizzle-orm';
import type { SortedBooking } from '../../src/categories/sorted-payees';
import type { Database, Transaction } from '../../src/storage/database';
import { accountAccess, bookingCategories, bookings, categories, users } from '../../src/storage/schema';

export interface CategoryHistory {
  readonly sorted: readonly SortedBooking[];
  readonly transferId: string | undefined;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

/** An earlier release stores no source, because every category was chosen by hand. */
async function hasSources(tx: Transaction): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from information_schema.columns
    where table_schema = current_schema() and table_name = 'booking_categories' and column_name = 'source'`)) as unknown as readonly unknown[];
  return rows.length > 0;
}

/** The categories the user chose by hand for bookings on accounts they own, in no order, or nothing without the user. */
export function categoryHistory(db: Database, username: string): Promise<CategoryHistory | undefined> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.username, username.toLowerCase()));
    if (user === undefined) return undefined;
    const byHand = (await hasSources(tx)) ? eq(bookingCategories.source, 'user') : undefined;
    const sorted = await tx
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
      .innerJoin(
        accountAccess,
        and(eq(accountAccess.accountId, bookings.accountId), eq(accountAccess.userId, user.id), eq(accountAccess.role, 'owner')),
      )
      .where(and(eq(bookingCategories.userId, user.id), byHand));
    const [transfer] = await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.userId, user.id), eq(categories.builtIn, 'transfer')));
    return { sorted, transferId: transfer?.id };
  }, snapshotRead);
}
