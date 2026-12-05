import { SQL } from 'bun';
import { type BunSQLDatabase, drizzle } from 'drizzle-orm/bun-sql';
import type { DatabaseSettings } from './database-settings';
import * as schema from './schema';
import { sqlOptions } from './sql-options';

export type Database = BunSQLDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const minimumConnections = 3;
const clients = new WeakMap<Database, SQL>();

export function openDatabase(settings: DatabaseSettings, options: { readonly connectionTimeoutSeconds?: number } = {}): Database {
  const { connectionTimeoutSeconds } = options;
  const timeout = connectionTimeoutSeconds === undefined ? {} : { connectionTimeout: connectionTimeoutSeconds };
  const client = new SQL({ ...sqlOptions(settings), ...timeout });
  if ((client.options.max ?? minimumConnections) < minimumConnections) {
    void client.close();
    throw new Error('the database pool needs at least three connections');
  }
  const db: Database = drizzle({ client, schema });
  clients.set(db, client);
  return db;
}

export async function closeDatabase(db: Database): Promise<void> {
  await clients.get(db)?.close();
  clients.delete(db);
}
