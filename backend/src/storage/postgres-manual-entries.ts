import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ManualAccountKind } from '../manual-accounts/manual-account-kind';
import { isEntryDay } from '../manual-accounts/manual-input';
import { manualLimits } from '../manual-accounts/manual-limits';
import type { ManualEntryFigures } from '../net-worth/figures';
import type { Database, Transaction } from './database';
import { lockManualOwner, lockOwnedBank, ownerAccess } from './postgres-manual-owner';
import { manualAccountAccess, manualAccounts, manualEntries } from './schema';
import { isUuid } from './uuid-text';

export interface BatchEntry {
  readonly accountId: string;
  readonly amountMinor: bigint;
  readonly paidInMinor: bigint | null;
}

export interface ManualEntryList {
  readonly kind: ManualAccountKind;
  readonly entries: readonly ManualEntryFigures[];
}

export type PutEntryResult = 'done' | 'notFound' | 'manualLimitReached' | 'amountInvalid';

interface EntryRow {
  readonly accountId: string;
  readonly kind: ManualAccountKind;
  readonly amountMinor: bigint;
  readonly paidInMinor: bigint | null;
}

const readCommitted = { isolationLevel: 'read committed' } as const;
const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

async function lockOwnedAccounts(
  tx: Transaction,
  userId: string,
  accountIds: readonly string[],
  bankId: string | null,
): Promise<Map<string, ManualAccountKind>> {
  const rows = await tx
    .select({ id: manualAccounts.id, kind: manualAccounts.kind })
    .from(manualAccounts)
    .innerJoin(manualAccountAccess, ownerAccess(userId))
    .where(and(inArray(manualAccounts.id, [...accountIds]), bankId === null ? undefined : eq(manualAccounts.bankId, bankId)))
    .orderBy(asc(manualAccounts.id))
    .for('no key update', { of: manualAccounts });
  return new Map(rows.map((row) => [row.id, row.kind]));
}

async function anyFull(tx: Transaction, accountIds: readonly string[], day: string): Promise<boolean> {
  const rows = await tx
    .select({ n: count(), hasDay: sql<boolean>`bool_or(${manualEntries.day} = ${day})` })
    .from(manualEntries)
    .where(inArray(manualEntries.accountId, [...accountIds]))
    .groupBy(manualEntries.accountId);
  return rows.some((row) => !row.hasDay && row.n >= manualLimits.entriesPerAccount);
}

async function upsertEntries(tx: Transaction, day: string, rows: readonly EntryRow[], at: Date): Promise<void> {
  await tx
    .insert(manualEntries)
    .values(rows.map(({ accountId, amountMinor, paidInMinor }) => ({ accountId, day, amountMinor, paidInMinor, enteredAt: at })))
    .onConflictDoUpdate({
      target: [manualEntries.accountId, manualEntries.day],
      set: {
        amountMinor: sql`excluded.amount_minor`,
        paidInMinor: sql`excluded.paid_in_minor`,
        enteredAt: sql`excluded.entered_at`,
      },
    });
}

async function writeEntries(tx: Transaction, day: string, rows: readonly EntryRow[], at: Date): Promise<PutEntryResult> {
  if (rows.some((row) => row.paidInMinor !== null && row.kind !== 'securities')) return 'amountInvalid';
  const accountIds = rows.map((row) => row.accountId);
  if (await anyFull(tx, accountIds, day)) return 'manualLimitReached';
  await upsertEntries(tx, day, rows, at);
  return 'done';
}

export class PostgresManualEntries {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async put(userId: string, accountId: string, entry: ManualEntryFigures, at: Date): Promise<PutEntryResult> {
    if (!isUuid(userId) || !isUuid(accountId) || !isEntryDay(entry.day)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      const id = accountId.toLowerCase();
      const kind = (await lockOwnedAccounts(tx, userId, [id], null)).get(id);
      if (kind === undefined) return 'notFound';
      return writeEntries(tx, entry.day, [{ accountId: id, kind, amountMinor: entry.amountMinor, paidInMinor: entry.paidInMinor }], at);
    }, readCommitted);
  }

  async putBatch(userId: string, bankId: string, day: string, entries: readonly BatchEntry[], at: Date): Promise<PutEntryResult> {
    const malformed = !isUuid(userId) || !isUuid(bankId) || !isEntryDay(day) || !entries.every((entry) => isUuid(entry.accountId));
    if (malformed || entries.length === 0) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      const bank = bankId.toLowerCase();
      if (!(await lockOwnedBank(tx, userId, bank, 'no key update'))) return 'notFound';
      const batch = entries.map((entry) => ({ ...entry, accountId: entry.accountId.toLowerCase() }));
      const kinds = await lockOwnedAccounts(
        tx,
        userId,
        batch.map((entry) => entry.accountId),
        bank,
      );
      const rows = batch.flatMap((entry) => {
        const kind = kinds.get(entry.accountId);
        return kind === undefined ? [] : [{ ...entry, kind }];
      });
      if (kinds.size !== batch.length || rows.length !== batch.length) return 'notFound';
      return writeEntries(tx, day, rows, at);
    }, readCommitted);
  }

  async remove(userId: string, accountId: string, day: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isUuid(accountId) || !isEntryDay(day)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      const id = accountId.toLowerCase();
      if (!(await lockOwnedAccounts(tx, userId, [id], null)).has(id)) return 'notFound';
      const rows = await tx
        .delete(manualEntries)
        .where(and(eq(manualEntries.accountId, id), eq(manualEntries.day, day)))
        .returning({ day: manualEntries.day });
      return rows.length === 0 ? 'notFound' : 'done';
    }, readCommitted);
  }

  async list(userId: string, accountId: string): Promise<ManualEntryList | 'notFound'> {
    if (!isUuid(userId) || !isUuid(accountId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      const [account] = await tx
        .select({ kind: manualAccounts.kind })
        .from(manualAccounts)
        .innerJoin(manualAccountAccess, eq(manualAccountAccess.accountId, manualAccounts.id))
        .where(and(eq(manualAccounts.id, accountId), eq(manualAccountAccess.userId, userId)));
      if (account === undefined) return 'notFound';
      const entries = await tx
        .select({ day: manualEntries.day, amountMinor: manualEntries.amountMinor, paidInMinor: manualEntries.paidInMinor })
        .from(manualEntries)
        .where(eq(manualEntries.accountId, accountId))
        .orderBy(desc(manualEntries.day));
      return { kind: account.kind, entries };
    }, snapshotRead);
  }
}
