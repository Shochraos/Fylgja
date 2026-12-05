import { closeDatabase, type Database, openDatabase } from './database';
import type { DatabaseSettings } from './database-settings';
import { migrateDatabase } from './migrate';

const connectionTimeoutSeconds = 5;

export async function openMigratedDatabase(settings: DatabaseSettings): Promise<Database | undefined> {
  let db: Database;
  try {
    db = openDatabase(settings, { connectionTimeoutSeconds });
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
