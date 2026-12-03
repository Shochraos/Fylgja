import {
  createScratchDatabase,
  type EphemeralPostgres,
  ephemeralPostgresAvailable,
  type ScratchDatabase,
  startEphemeralPostgres,
  withScratchDatabase,
} from '../../scripts/support/ephemeral-postgres';

const configuredUrl = process.env.FINANCE_TRACKER_TEST_DATABASE_URL || undefined;

export const databaseAvailable = configuredUrl !== undefined || ephemeralPostgresAvailable;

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

export function testDatabaseServerUrl(): string {
  if (configuredUrl !== undefined) return configuredUrl;
  cluster ??= startEphemeralPostgres();
  return cluster.url;
}

export async function withTestDatabase<R>(run: (url: string) => Promise<R>): Promise<R> {
  return withScratchDatabase(testDatabaseServerUrl(), run);
}

export function createTestDatabase(): Promise<ScratchDatabase> {
  return createScratchDatabase(testDatabaseServerUrl());
}
