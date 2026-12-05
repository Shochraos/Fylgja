import { asc, eq } from 'drizzle-orm';
import type { StoreAccount } from '../banking/account-store-checks';
import type { StoreDepot } from '../banking/depot-store';
import type { Database } from '../storage/database';
import { PostgresAccountStore } from '../storage/postgres-account-store';
import { PostgresDepotStore } from '../storage/postgres-depot-store';
import { accounts, bankLogins, depots, syncState } from '../storage/schema';
import { isStoredUuid } from '../storage/uuid-text';

export interface TrackedStoreAccount extends StoreAccount {
  readonly through: string | null;
}

export interface LoginStores {
  readonly loginKey: string;
  readonly bankCode: string;
  readonly accounts: readonly TrackedStoreAccount[];
  readonly depots: readonly StoreDepot[];
  readonly bankStore: PostgresAccountStore;
  readonly depotStore: PostgresDepotStore;
}

function trackedAccounts(db: Database, loginId: string) {
  return db
    .select({
      accountKey: accounts.accountKey,
      bankCode: accounts.bankCode,
      iban: accounts.iban,
      currency: accounts.currency,
      through: syncState.through,
    })
    .from(accounts)
    .leftJoin(syncState, eq(syncState.accountId, accounts.id))
    .where(eq(accounts.loginId, loginId))
    .orderBy(asc(accounts.createdAt), asc(accounts.id));
}

function trackedDepots(db: Database, loginId: string) {
  return db
    .select({ depotKey: depots.depotKey, bankCode: depots.bankCode, depotNumber: depots.depotNumber })
    .from(depots)
    .where(eq(depots.loginId, loginId))
    .orderBy(asc(depots.createdAt), asc(depots.id));
}

export async function loadLoginStores(db: Database, sessionKey: CryptoKey, loginId: string): Promise<LoginStores | undefined> {
  if (!isStoredUuid(loginId)) return undefined;
  const [login] = await db
    .select({ loginKey: bankLogins.loginKey, bankCode: bankLogins.bankCode })
    .from(bankLogins)
    .where(eq(bankLogins.id, loginId));
  if (login === undefined) return undefined;
  const [accountRows, depotRows] = await Promise.all([trackedAccounts(db, loginId), trackedDepots(db, loginId)]);
  const tracked = accountRows.map((row) => ({ ...row, through: row.through ?? null }));
  const storeAccounts: StoreAccount[] = tracked.map(({ accountKey, bankCode, iban, currency }) => ({
    accountKey,
    bankCode,
    iban,
    currency,
  }));
  const identity = { loginKey: login.loginKey, bankCode: login.bankCode };
  return {
    ...identity,
    accounts: tracked,
    depots: depotRows,
    bankStore: new PostgresAccountStore(db, sessionKey, storeAccounts, { ...identity, existing: true }),
    depotStore: new PostgresDepotStore(db, login.loginKey, depotRows),
  };
}
