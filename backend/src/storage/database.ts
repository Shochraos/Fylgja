import { SQL } from 'bun';
import { type BunSQLDatabase, drizzle } from 'drizzle-orm/bun-sql';
import type { DatabaseSettings } from './database-settings';
import * as schema from './schema';
import { sqlOptions } from './sql-options';

export type Database = BunSQLDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const clients = new WeakMap<Database, SQL>();

export function openDatabase(settings: DatabaseSettings, options: { readonly connectionTimeoutSeconds?: number } = {}): Database {
  const { connectionTimeoutSeconds } = options;
  const timeout = connectionTimeoutSeconds === undefined ? {} : { connectionTimeout: connectionTimeoutSeconds };
  const client = new SQL({ ...sqlOptions(settings), ...timeout });
  const db: Database = drizzle({ client, schema });
  clients.set(db, client);
  return db;
}

export async function closeDatabase(db: Database): Promise<void> {
  await clients.get(db)?.close();
  clients.delete(db);
}
