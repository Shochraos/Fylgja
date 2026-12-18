import { eq } from 'drizzle-orm';
import type { Baseline } from '../imports/import-plan';
import { balanceAt } from '../net-worth/account-day-balance';
import type { Database } from './database';
import { heldLoginOf } from './postgres-held-login';
import { accountHistoryIn } from './postgres-net-worth-reads';
import { accounts, bankLogins, syncState } from './schema';
import { isUuid } from './uuid-text';

/** An account the user may import into: one tracked under a bank login the user holds. */
export interface ImportTarget {
  readonly accountId: string;
  readonly loginId: string;
  readonly accountKey: string;
  readonly bankCode: string;
  readonly iban: string;
  readonly currency: string;
}

const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

export async function heldImportTarget(db: Database, userId: string, accountId: string): Promise<ImportTarget | undefined> {
  if (!isUuid(userId) || !isUuid(accountId)) return undefined;
  const [row] = await db
    .select({
      accountId: accounts.id,
      loginId: bankLogins.id,
      accountKey: accounts.accountKey,
      bankCode: accounts.bankCode,
      iban: accounts.iban,
      currency: accounts.currency,
    })
    .from(accounts)
    .innerJoin(bankLogins, heldLoginOf(accounts.loginId, userId.toLowerCase()))
    .where(eq(accounts.id, accountId.toLowerCase()));
  return row;
}

/** Undefined when the account has a checkpoint but no closing balance to anchor its coverage. */
export function importBaseline(db: Database, rawAccountId: string): Promise<Baseline | undefined> {
  const accountId = rawAccountId.toLowerCase();
  return db.transaction(async (tx) => {
    const [state] = await tx.select({ through: syncState.through }).from(syncState).where(eq(syncState.accountId, accountId));
    if (state?.through === null || state?.through === undefined) return { kind: 'empty' } as const;
    const history = await accountHistoryIn(tx, accountId);
    if (history === null) return undefined;
    const atStart = balanceAt(history, history.coverageFrom);
    if (atStart === null) return undefined;
    const onStart = history.dailySums.find((sum) => sum.day === history.coverageFrom)?.amountMinor ?? 0n;
    return { kind: 'covered', through: state.through, coverageFrom: history.coverageFrom, balanceBeforeMinor: atStart - onStart } as const;
  }, snapshotRead);
}
