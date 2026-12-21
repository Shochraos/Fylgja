import { type SQL, sql } from 'drizzle-orm';

/**
 * The day period reads place a pending entry on: `today` in Europe/Berlin, whatever booking or value date the bank
 * gave it. Pending entries are the bank's list as of the last sync, so they belong to the period that holds today.
 */
export function pendingEntryDay(today: string): SQL<string> {
  return sql<string>`${today}::date`;
}
