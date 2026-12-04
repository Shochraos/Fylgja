import { closeDatabase, type Database, openDatabase } from './database';
import { migrateDatabase } from './migrate';

const connectionTimeoutSeconds = 5;

export async function openMigratedDatabase(databaseUrl: string): Promise<Database | undefined> {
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
