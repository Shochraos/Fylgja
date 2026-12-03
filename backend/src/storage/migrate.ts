import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import type { Database } from './database';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

export async function migrateDatabase(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder });
}
