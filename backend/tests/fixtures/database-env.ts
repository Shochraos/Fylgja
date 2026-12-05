import type { DatabaseSettings } from '../../src/storage/database-settings';

export function databaseEnv(database: DatabaseSettings): Record<string, string> {
  return {
    DATABASE_HOST: database.host,
    DATABASE_PORT: String(database.port),
    DATABASE_NAME: database.name,
    DATABASE_USER: database.user,
    DATABASE_PASSWORD: database.password,
  };
}
