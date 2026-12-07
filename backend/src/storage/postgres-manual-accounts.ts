import { asc, count, desc, eq, inArray } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import { requireValid } from '../banking/fints/checks';
import type { ManualAccountKind } from '../manual-accounts/manual-account-kind';
import { manualLimits } from '../manual-accounts/manual-limits';
import type { ManualEntryFigures } from '../net-worth/figures';
import type { Database, Transaction } from './database';
import { lockManualOwner, lockOwnedBank, ownBankId, ownerAccess, ownerRows, readableAccess } from './postgres-manual-owner';
import { sharer, sharerColumns, sharerOf, withSharedBy } from './postgres-shared-by';
import type { SharePerson } from './postgres-user-lookup';
import { manualAccountAccess, manualAccounts, manualBanks, manualEntries } from './schema';
import { isUuid } from './uuid-text';

export interface NewManualAccount {
  readonly bankId: string | null;
  readonly displayName: string;
  readonly kind: ManualAccountKind;
  readonly currency: string;
}

export interface ManualAccountChange {
  readonly displayName?: string;
  readonly kind?: ManualAccountKind;
}

export interface ManualAccountRecord {
  readonly id: string;
  readonly role: AccessRole;
  readonly sharedBy: SharePerson | null;
  readonly bankId: string | null;
  readonly displayName: string;
  readonly kind: ManualAccountKind;
  readonly currency: string;
  readonly latest: ManualEntryFigures | null;
}

export interface ManualListing {
  readonly banks: readonly { readonly id: string; readonly name: string }[];
  readonly accounts: readonly ManualAccountRecord[];
}

export type CreateManualAccountResult = { readonly id: string } | { readonly reason: 'manualLimitReached' | 'notFound' };

const readCommitted = { isolationLevel: 'read committed' } as const;
const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

async function ownedAccountCount(tx: Transaction, userId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(manualAccountAccess).where(ownerRows(userId));
  return row?.n ?? 0;
}

async function lockOwnedAccount(
  tx: Transaction,
  userId: string,
  accountId: string,
  strength: 'update' | 'no key update',
): Promise<boolean> {
  const [row] = await tx
    .select({ id: manualAccounts.id })
    .from(manualAccounts)
    .innerJoin(manualAccountAccess, ownerAccess(userId))
    .where(eq(manualAccounts.id, accountId))
    .for(strength, { of: manualAccounts });
  return row !== undefined;
}

async function insertAccount(tx: Transaction, userId: string, input: NewManualAccount, at: Date): Promise<string> {
  const [row] = await tx
    .insert(manualAccounts)
    .values({ bankId: input.bankId, displayName: input.displayName, kind: input.kind, currency: input.currency, createdAt: at })
    .returning({ id: manualAccounts.id });
  requireValid(row !== undefined, 'stateWriteFailed');
  await tx.insert(manualAccountAccess).values({ accountId: row.id, userId, role: 'owner' });
  return row.id;
}

async function latestEntries(tx: Transaction, accountIds: readonly string[]): Promise<Map<string, ManualEntryFigures>> {
  if (accountIds.length === 0) return new Map();
  const rows = await tx
    .selectDistinctOn([manualEntries.accountId], {
      accountId: manualEntries.accountId,
      day: manualEntries.day,
      amountMinor: manualEntries.amountMinor,
      paidInMinor: manualEntries.paidInMinor,
    })
    .from(manualEntries)
    .where(inArray(manualEntries.accountId, [...accountIds]))
    .orderBy(manualEntries.accountId, desc(manualEntries.day));
  return new Map(rows.map(({ accountId, ...figures }) => [accountId, figures]));
}

export class PostgresManualAccounts {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async create(userId: string, input: NewManualAccount, at: Date): Promise<CreateManualAccountResult> {
    requireValid(isUuid(userId), 'stateWriteFailed');
    if (input.bankId !== null && !isUuid(input.bankId)) return { reason: 'notFound' };
    return this.#db.transaction(async (tx) => {
      requireValid(await lockManualOwner(tx, userId), 'stateWriteFailed');
      if (input.bankId !== null && !(await lockOwnedBank(tx, userId, input.bankId, 'key share'))) return { reason: 'notFound' } as const;
      if ((await ownedAccountCount(tx, userId)) >= manualLimits.accountsPerUser) return { reason: 'manualLimitReached' } as const;
      return { id: await insertAccount(tx, userId, input, at) };
    }, readCommitted);
  }

  async change(userId: string, accountId: string, change: ManualAccountChange): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isUuid(accountId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      if (!(await lockOwnedAccount(tx, userId, accountId, 'no key update'))) return 'notFound';
      const values = {
        ...(change.displayName === undefined ? {} : { displayName: change.displayName }),
        ...(change.kind === undefined ? {} : { kind: change.kind }),
      };
      if (Object.keys(values).length > 0) await tx.update(manualAccounts).set(values).where(eq(manualAccounts.id, accountId));
      return 'done';
    }, readCommitted);
  }

  async remove(userId: string, accountId: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isUuid(accountId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      if (!(await lockManualOwner(tx, userId))) return 'notFound';
      if (!(await lockOwnedAccount(tx, userId, accountId, 'update'))) return 'notFound';
      await tx.delete(manualAccounts).where(eq(manualAccounts.id, accountId));
      return 'done';
    }, readCommitted);
  }

  async list(userId: string): Promise<ManualListing> {
    if (!isUuid(userId)) return { banks: [], accounts: [] };
    return this.#db.transaction(async (tx) => {
      const banks = await tx
        .select({ id: manualBanks.id, name: manualBanks.name })
        .from(manualBanks)
        .where(eq(manualBanks.userId, userId))
        .orderBy(asc(manualBanks.createdAt), asc(manualBanks.id));
      const accounts = await tx
        .select({
          id: manualAccounts.id,
          role: manualAccountAccess.role,
          bankId: manualAccounts.bankId,
          displayName: manualAccounts.displayName,
          kind: manualAccounts.kind,
          currency: manualAccounts.currency,
          ...sharerColumns,
        })
        .from(manualAccounts)
        .innerJoin(manualAccountAccess, readableAccess(userId))
        .leftJoin(sharer, sharerOf(manualAccountAccess.grantedBy))
        .orderBy(asc(manualAccounts.createdAt), asc(manualAccounts.id));
      const latest = await latestEntries(
        tx,
        accounts.map(({ id }) => id),
      );
      return {
        banks,
        accounts: accounts
          .map(withSharedBy)
          .map((account) => ({ ...account, bankId: ownBankId(account), latest: latest.get(account.id) ?? null })),
      };
    }, snapshotRead);
  }
}
