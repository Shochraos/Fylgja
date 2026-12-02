import { SQL } from 'bun';
import { type BunSQLDatabase, drizzle } from 'drizzle-orm/bun-sql';
import * as schema from './schema';

export type Database = BunSQLDatabase<typeof schema>;

const clients = new WeakMap<Database, SQL>();

export function openDatabase(url: string): Database {
  const client = new SQL(url);
  const db: Database = drizzle({ client, schema });
  clients.set(db, client);
  return db;
}

export async function closeDatabase(db: Database): Promise<void> {
  await clients.get(db)?.close();
  clients.delete(db);
}
