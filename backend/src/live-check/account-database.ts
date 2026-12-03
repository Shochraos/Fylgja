import { ingBankCode, ingCurrency } from '../banking/fints/ing-reader';
import { closeDatabase, type Database, openDatabase } from '../storage/database';
import { migrateDatabase } from '../storage/migrate';
import { PostgresAccountStore } from '../storage/postgres-account-store';
import type { LiveConfig } from './settings';
import type { StoreSettings } from './store-settings';

async function prepare(databaseUrl: string): Promise<Database | undefined> {
  let db: Database;
  try {
    db = openDatabase(databaseUrl);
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
): Promise<R | 'databaseUnavailable'> {
  const db = await prepare(settings.databaseUrl);
  if (db === undefined) return 'databaseUnavailable';
  try {
    const account = { accountKey: config.accountKey, bankCode: ingBankCode, iban: config.iban, currency: ingCurrency };
    return await run(new PostgresAccountStore(db, settings.sessionKey, account));
  } finally {
    await closeDatabase(db);
  }
}
