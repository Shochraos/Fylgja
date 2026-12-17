import { and, asc, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import type { ManualAccountKind } from '../manual-accounts/manual-account-kind';
import type { ManualEntryFigures } from '../net-worth/figures';
import { newestEntry } from '../net-worth/manual-balance';
import type { ManualBank } from '../read-api/overview-shapes';
import type { Database, Transaction } from './database';
import { ownBankId, readableAccess } from './postgres-manual-owner';
import { sharer, sharerColumns, sharerOf, withSharedBy } from './postgres-shared-by';
import type { SharePerson } from './postgres-user-lookup';
import { manualAccountAccess, manualAccounts, manualBanks, manualEntries } from './schema';

export interface ManualFigures {
  readonly id: string;
  readonly role: AccessRole;
  readonly sharedBy: SharePerson | null;
  readonly bankId: string | null;
  readonly displayName: string;
  readonly accountKind: ManualAccountKind;
  readonly currency: string;
  readonly entries: readonly ManualEntryFigures[];
  readonly latest: ManualEntryFigures | null;
}

export interface ManualHoldings {
  readonly banks: readonly ManualBank[];
  readonly accounts: readonly ManualFigures[];
}

interface EntryRow extends ManualEntryFigures {
  readonly accountId: string;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

const entryColumns = {
  accountId: manualEntries.accountId,
  day: manualEntries.day,
  amountMinor: manualEntries.amountMinor,
  paidInMinor: manualEntries.paidInMinor,
};

function byAccount(rows: readonly EntryRow[]): Map<string, ManualEntryFigures[]> {
  const grouped = new Map<string, ManualEntryFigures[]>();
  for (const { accountId, ...entry } of rows) {
    const key = accountId.toLowerCase();
    const entries = grouped.get(key);
    if (entries === undefined) grouped.set(key, [entry]);
    else entries.push(entry);
  }
  return grouped;
}

/** The user's manual banks and every manual account they can read with its entries, inside the caller's transaction. */
export async function manualFiguresIn(tx: Transaction, userId: string, since: string): Promise<ManualHoldings> {
  const banks = await tx
    .select({ id: manualBanks.id, name: manualBanks.name })
    .from(manualBanks)
    .where(eq(manualBanks.userId, userId))
    .orderBy(asc(manualBanks.createdAt), asc(manualBanks.id));
  const rows = await tx
    .select({
      id: manualAccounts.id,
      role: manualAccountAccess.role,
      bankId: manualAccounts.bankId,
      displayName: manualAccounts.displayName,
      accountKind: manualAccounts.kind,
      currency: manualAccounts.currency,
      ...sharerColumns,
    })
    .from(manualAccounts)
    .innerJoin(manualAccountAccess, readableAccess(userId))
    .leftJoin(sharer, sharerOf(manualAccountAccess.grantedBy))
    .orderBy(asc(manualAccounts.createdAt), asc(manualAccounts.id));
  if (rows.length === 0) return { banks, accounts: [] };
  const entries = byAccount(
    await manualEntriesOf(
      tx,
      rows.map(({ id }) => id),
      since,
    ),
  );
  return {
    banks,
    accounts: rows.map(withSharedBy).map((row) => {
      const own = entries.get(row.id.toLowerCase()) ?? [];
      return { ...row, bankId: ownBankId(row), entries: own, latest: newestEntry(own) };
    }),
  };
}

async function manualEntriesOf(tx: Transaction, ids: readonly string[], since: string): Promise<EntryRow[]> {
  const before = await tx
    .selectDistinctOn([manualEntries.accountId], entryColumns)
    .from(manualEntries)
    .where(and(inArray(manualEntries.accountId, [...ids]), lte(manualEntries.day, since)))
    .orderBy(manualEntries.accountId, desc(manualEntries.day));
  const after = await tx
    .select(entryColumns)
    .from(manualEntries)
    .where(and(inArray(manualEntries.accountId, [...ids]), gt(manualEntries.day, since)))
    .orderBy(manualEntries.accountId, asc(manualEntries.day));
  return [...before, ...after];
}

export class PostgresManualReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  figures(userId: string, since: string): Promise<ManualHoldings> {
    return this.#db.transaction((tx) => manualFiguresIn(tx, userId, since), snapshotRead);
  }
}
