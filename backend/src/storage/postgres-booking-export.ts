import { and, asc, eq } from 'drizzle-orm';
import type { ExportRow } from '../exports/bookings-csv';
import type { Database, Transaction } from './database';
import { accountDisplayName } from './item-display-name';
import { accountAccess, accounts, bookingCategories, bookings, categories } from './schema';

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function ownedBookings(tx: Transaction, userId: string): Promise<ExportRow[]> {
  const account = accountDisplayName();
  return tx
    .select({
      account,
      iban: accounts.iban,
      bookingDate: bookings.bookingDate,
      valueDate: bookings.valueDate,
      amountMinor: bookings.amountMinor,
      currency: bookings.currency,
      description: bookings.description,
      bankReference: bookings.bankReference,
      category: categories.name,
    })
    .from(bookings)
    .innerJoin(
      accountAccess,
      and(eq(accountAccess.accountId, bookings.accountId), eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner')),
    )
    .innerJoin(accounts, eq(accounts.id, bookings.accountId))
    .leftJoin(bookingCategories, and(eq(bookingCategories.bookingId, bookings.id), eq(bookingCategories.userId, userId)))
    .leftJoin(categories, and(eq(categories.id, bookingCategories.categoryId), eq(categories.userId, userId)))
    .orderBy(asc(bookings.bookingDate), asc(account), asc(bookings.id));
}

export class PostgresBookingExport {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  rows(userId: string): Promise<ExportRow[]> {
    return this.#db.transaction((tx) => ownedBookings(tx, userId.toLowerCase()), snapshotRead);
  }
}
