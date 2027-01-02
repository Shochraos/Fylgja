import type { SQL } from 'bun';
import { type AssignmentSource, neededPayees } from '../../src/categories/sorting-kinds';
import { seedRun } from './read-api-data';

export async function seedCategory(sql: SQL, userId: string, name: string): Promise<string> {
  const [row]: { id: string }[] =
    await sql`insert into categories (user_id, name, colour) values (${userId}, ${name}, '#1a99bf') returning id`;
  if (row === undefined) throw new Error('no category');
  return row.id;
}

export async function seedAssigned(
  sql: SQL,
  userId: string,
  bookingId: string,
  categoryId: string,
  source: AssignmentSource,
): Promise<void> {
  await sql`
    insert into booking_categories (user_id, booking_id, category_id, source) values (${userId}, ${bookingId}, ${categoryId}, ${source})`;
}

export async function seedSuggestion(sql: SQL, userId: string, bookingId: string, categoryId: string): Promise<void> {
  await sql`insert into category_suggestions (user_id, booking_id, category_id) values (${userId}, ${bookingId}, ${categoryId})`;
}

export async function seedRefusal(sql: SQL, userId: string, bookingId: string): Promise<void> {
  await sql`insert into category_refusals (user_id, booking_id) values (${userId}, ${bookingId})`;
}

export function refusalsOf(sql: SQL, userId: string): Promise<{ booking_id: string }[]> {
  return sql`select booking_id from category_refusals where user_id = ${userId} order by booking_id collate "C"`;
}

export interface NamedBooking {
  readonly id: string;
  readonly counterparty: string | null;
  readonly description?: string;
  readonly day?: string;
  readonly amountMinor?: bigint;
}

/** Stores the bookings as first seen by the run. */
export async function seedNamed(sql: SQL, accountId: string, runId: string, rows: readonly NamedBooking[]): Promise<void> {
  for (const { id, counterparty, description = `text of ${id}`, day = '2026-01-05', amountMinor = -100n } of rows)
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, counterparty,
        match_key, occurrence, text_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${id}, ${accountId}, ${day}, ${day}, ${amountMinor.toString()}, 'EUR', 'booked', ${description}, ${counterparty}, ${id}, 1,
        'text', ${runId}, ${runId}, now())`;
}

export function suggestionsOf(sql: SQL, userId: string): Promise<{ booking_id: string; category_id: string }[]> {
  return sql`select booking_id, category_id from category_suggestions where user_id = ${userId} order by booking_id collate "C"`;
}

export function assignmentsOf(sql: SQL, userId: string): Promise<{ booking_id: string; category_id: string; source: string }[]> {
  return sql`select booking_id, category_id, source from booking_categories where user_id = ${userId} order by booking_id collate "C"`;
}

/** Twenty payees on the account that the user sorted by hand, by turns into the two categories: enough for the model to run. */
export async function seedSortedPayees(sql: SQL, userId: string, accountId: string, first: string, second: string): Promise<void> {
  const runId = await seedRun(sql, accountId);
  for (let index = 0; index < neededPayees; index += 1) {
    const id = `payee-${userId}-${index}`;
    await seedNamed(sql, accountId, runId, [{ id, counterparty: `Shop ${String.fromCharCode(97 + index)}` }]);
    await seedAssigned(sql, userId, id, index % 2 === 0 ? first : second, 'user');
  }
}
