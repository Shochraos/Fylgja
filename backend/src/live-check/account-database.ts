import { ingBankCode, ingCurrency } from '../banking/fints/ing-reader';
import { closeDatabase, type Database, openDatabase } from '../storage/database';
import { migrateDatabase } from '../storage/migrate';
import { PostgresAccountStore } from '../storage/postgres-account-store';
import { retryUntilReady, type WaitClock } from './database-wait';
import type { LiveConfig } from './settings';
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
  config: LiveConfig,
  run: (store: PostgresAccountStore) => Promise<R>,
  wait: { readonly clock: WaitClock; readonly onWaiting: () => void },
): Promise<R | 'databaseUnavailable'> {
  const db = await retryUntilReady(() => prepare(settings.databaseUrl), wait.clock, wait.onWaiting);
  if (db === undefined) return 'databaseUnavailable';
  try {
    const account = { accountKey: config.accountKey, bankCode: ingBankCode, iban: config.iban, currency: ingCurrency };
    return await run(new PostgresAccountStore(db, settings.sessionKey, account));
  } finally {
    await closeDatabase(db);
  }
}
