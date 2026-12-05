import { and, eq, sql } from 'drizzle-orm';
import type { DepotOutcome } from '../banking/depot-sync';
import type { FailureReason } from '../banking/fints/types';
import type { ListedEntry } from '../banking/listed-entry';
import type { RunKind } from '../banking/run-kind';
import type { RunSummary } from '../banking/run-summary';
import type { Database } from './database';
import { bankLoginListing, bankLogins, depots } from './schema';
import { isStoredUuid } from './uuid-text';

type ListingRow = typeof bankLoginListing.$inferInsert;

function hasIdentity(entry: ListedEntry<unknown>): boolean {
  return entry.entryKind === 'account' ? entry.iban !== null : entry.depotNumber !== null;
}

function listingRows(loginId: string, entries: readonly ListedEntry<unknown>[], listedAt: Date): ListingRow[] {
  return entries.filter(hasIdentity).map((entry, index) => ({
    loginId,
    position: index + 1,
    entryKind: entry.entryKind,
    iban: entry.entryKind === 'account' ? entry.iban : null,
    depotNumber: entry.entryKind === 'depot' ? entry.depotNumber : null,
    currency: entry.currency,
    bankKind: entry.bankKind,
    supported: entry.supported,
    listedAt,
  }));
}

function approvalAfter(summary: RunSummary, at: Date) {
  if (summary.approvalRequested) return sql`coalesce(${bankLogins.approvalNeededAt}, ${at.toISOString()}::timestamptz)`;
  if (summary.result === 'complete' || summary.result === 'partial') return null;
  return sql`${bankLogins.approvalNeededAt}`;
}

export class PostgresLoginRuns {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async start(loginId: string, kind: RunKind, at: Date): Promise<void> {
    if (!isStoredUuid(loginId)) return;
    await this.#db
      .update(bankLogins)
      .set({ lastRunKind: kind, lastRunStartedAt: at, lastRunFinishedAt: null, lastRunResult: null, lastRunReason: null })
      .where(eq(bankLogins.id, loginId));
  }

  async finish(loginId: string, summary: RunSummary, at: Date): Promise<void> {
    if (!isStoredUuid(loginId)) return;
    await this.#db
      .update(bankLogins)
      .set({
        lastRunFinishedAt: at,
        lastRunResult: summary.result,
        lastRunReason: summary.reason,
        approvalNeededAt: approvalAfter(summary, at),
      })
      .where(eq(bankLogins.id, loginId));
  }

  async recordDepot(
    loginId: string,
    depotKey: string,
    result: DepotOutcome['result']['kind'],
    reason: FailureReason | null,
    at: Date,
  ): Promise<void> {
    if (!isStoredUuid(loginId)) return;
    await this.#db
      .update(depots)
      .set({ lastRunAt: at, lastResult: result, lastReason: reason })
      .where(and(eq(depots.loginId, loginId), eq(depots.depotKey, depotKey)));
  }

  async replaceListing(loginId: string, entries: readonly ListedEntry<unknown>[], at: Date): Promise<void> {
    if (!isStoredUuid(loginId)) return;
    const rows = listingRows(loginId, entries, at);
    await this.#db.transaction(async (tx) => {
      await tx.delete(bankLoginListing).where(eq(bankLoginListing.loginId, loginId));
      if (rows.length > 0) await tx.insert(bankLoginListing).values(rows);
    });
  }
}
