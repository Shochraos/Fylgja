import type { IngAccount, IngDepot } from '../banking/fints/ing-connection';
import { ingBankCode, ingCurrency } from '../banking/fints/ing-reader';
import { closeDatabase, type Database, openDatabase } from '../storage/database';
import { migrateDatabase } from '../storage/migrate';
import { PostgresAccountStore } from '../storage/postgres-account-store';
import { PostgresDepotStore } from '../storage/postgres-depot-store';
import { retryUntilReady, type WaitClock } from './database-wait';
import type { StoreSettings } from './store-settings';

const connectionTimeoutSeconds = 5;

async function prepare(databaseUrl: string): Promise<Database | undefined> {
  let db: Database;
  try {
    db = openDatabase(databaseUrl, { connectionTimeoutSeconds });
  } catch {
    return undefined;
  }
  try {
    await migrateDatabase(db);
    return db;
  } catch {
    await closeDatabase(db).catch(() => {});
    return undefined;
  }
}

export async function withAccountStore<R>(
  settings: StoreSettings,
  configured: readonly IngAccount[],
  configuredDepots: readonly IngDepot[],
  run: (store: PostgresAccountStore, depots: PostgresDepotStore) => Promise<R>,
  wait: { readonly clock: WaitClock; readonly onWaiting: () => void },
): Promise<R | 'databaseUnavailable'> {
  const db = await retryUntilReady(() => prepare(settings.databaseUrl), wait.clock, wait.onWaiting);
  if (db === undefined) return 'databaseUnavailable';
  try {
    const accounts = configured.map(({ accountKey, iban }) => ({ accountKey, bankCode: ingBankCode, iban, currency: ingCurrency }));
    const depots = configuredDepots.map(({ depotKey, depotNumber }) => ({ depotKey, bankCode: ingBankCode, depotNumber }));
    return await run(
      new PostgresAccountStore(db, settings.sessionKey, accounts, ingBankCode),
      new PostgresDepotStore(db, ingBankCode, depots),
    );
  } finally {
    await closeDatabase(db);
  }
}
