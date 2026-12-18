import type { IngAccount, IngDepot } from '../banking/fints/ing-connection';
import { ingBankCode, ingCurrency } from '../banking/fints/ing-reader';
import type { StoreSettings } from '../http/server-settings';
import { closeDatabase, type Database } from '../storage/database';
import { retryUntilReady, type WaitClock } from '../storage/database-wait';
import { openMigratedDatabase } from '../storage/migrated-database';
import { PostgresAccountStore } from '../storage/postgres-account-store';
import { PostgresDepotStore } from '../storage/postgres-depot-store';
import { prepareLoginHolder } from '../storage/postgres-login-holder';

async function holderProblem(db: Database, owner: string | undefined): Promise<BankStoresProblem | undefined> {
  try {
    const result = await prepareLoginHolder(db, { loginKey: ingBankCode, bankCode: ingBankCode }, owner);
    return result === 'ready' ? undefined : result;
  } catch {
    return 'databaseUnavailable';
  }
}

export type BankStoresProblem = 'databaseUnavailable' | 'loginUnowned' | 'ownerUnknown';

export interface BankStoresScope {
  readonly accounts: readonly IngAccount[];
  readonly depots: readonly IngDepot[];
  readonly owner: string | undefined;
}

export async function withBankStores<R>(
  settings: StoreSettings,
  scope: BankStoresScope,
  run: (store: PostgresAccountStore, depots: PostgresDepotStore) => Promise<R>,
  wait: { readonly clock: WaitClock; readonly onWaiting: () => void },
): Promise<R | BankStoresProblem> {
  const db = await retryUntilReady(() => openMigratedDatabase(settings.database), wait.clock, wait.onWaiting);
  if (db === undefined) return 'databaseUnavailable';
  try {
    const problem = await holderProblem(db, scope.owner);
    if (problem !== undefined) return problem;
    const { accounts: configured, depots: configuredDepots } = scope;
    const accounts = configured.map(({ accountKey, iban }) => ({ accountKey, bankCode: ingBankCode, iban, currency: ingCurrency }));
    const depots = configuredDepots.map(({ depotKey, depotNumber }) => ({ depotKey, bankCode: ingBankCode, depotNumber }));
    return await run(
      new PostgresAccountStore(db, settings.sessionKey, accounts, { loginKey: ingBankCode, bankCode: ingBankCode }),
      new PostgresDepotStore(db, ingBankCode, depots),
    );
  } finally {
    await closeDatabase(db);
  }
}
