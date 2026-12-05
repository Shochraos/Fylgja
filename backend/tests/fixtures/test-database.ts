import { databaseSettingsFromUrl } from '../../scripts/support/database-url';
import {
  createScratchDatabase,
  type EphemeralPostgres,
  ephemeralPostgresAvailable,
  type ScratchDatabase,
  startEphemeralPostgres,
  withScratchDatabase,
} from '../../scripts/support/ephemeral-postgres';
import type { DatabaseSettings } from '../../src/storage/database-settings';

const configuredUrl = process.env.FINANCE_TRACKER_TEST_DATABASE_URL || undefined;

export const configuredTestDatabaseServer = configuredUrl === undefined ? undefined : databaseSettingsFromUrl(configuredUrl);

export const databaseAvailable = configuredTestDatabaseServer !== undefined || ephemeralPostgresAvailable;

if (!databaseAvailable) {
  if (process.env.CI) throw new Error('FINANCE_TRACKER_TEST_DATABASE_URL is required in CI');
  console.warn('Database tests skipped: run them inside nix develop or set FINANCE_TRACKER_TEST_DATABASE_URL');
}

let cluster: EphemeralPostgres | undefined;

export type { ScratchDatabase };

export function stopTestDatabase(): void {
  cluster?.stop();
  cluster = undefined;
}

export function testDatabaseServer(): DatabaseSettings {
  if (configuredTestDatabaseServer !== undefined) return configuredTestDatabaseServer;
  cluster ??= startEphemeralPostgres();
  return cluster.database;
}

export async function withTestDatabase<R>(run: (database: DatabaseSettings) => Promise<R>): Promise<R> {
  return withScratchDatabase(testDatabaseServer(), run);
}

export function createTestDatabase(): Promise<ScratchDatabase> {
  return createScratchDatabase(testDatabaseServer());
}
