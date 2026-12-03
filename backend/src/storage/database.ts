import { SQL } from 'bun';
import { type BunSQLDatabase, drizzle } from 'drizzle-orm/bun-sql';
import * as schema from './schema';

export type Database = BunSQLDatabase<typeof schema>;

const minimumConnections = 2;
const clients = new WeakMap<Database, SQL>();

export function openDatabase(url: string): Database {
  const client = new SQL(url);
  if ((client.options.max ?? minimumConnections) < minimumConnections) {
    void client.close();
    throw new Error('the database pool needs at least two connections');
  }
  const db: Database = drizzle({ client, schema });
  clients.set(db, client);
  return db;
}

export async function closeDatabase(db: Database): Promise<void> {
  await clients.get(db)?.close();
  clients.delete(db);
}
