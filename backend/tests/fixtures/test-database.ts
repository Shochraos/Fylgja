import { randomBytes } from 'node:crypto';
import { SQL } from 'bun';
import { databaseSettingsFromUrl } from '../../scripts/support/database-url';
import {
  createScratchDatabase,
  type EphemeralPostgres,
  ephemeralPostgresAvailable,
  type ScratchDatabase,
  startEphemeralPostgres,
} from '../../scripts/support/ephemeral-postgres';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { sqlOptions } from '../../src/storage/sql-options';

const configuredUrl = process.env.FINANCE_TRACKER_TEST_DATABASE_URL || undefined;

export const configuredTestDatabaseServer = configuredUrl === undefined ? undefined : databaseSettingsFromUrl(configuredUrl);

export const databaseAvailable = configuredTestDatabaseServer !== undefined || ephemeralPostgresAvailable;

if (!databaseAvailable) {
  if (process.env.CI) throw new Error('FINANCE_TRACKER_TEST_DATABASE_URL is required in CI');
  console.warn('Database tests skipped: run them inside nix develop or set FINANCE_TRACKER_TEST_DATABASE_URL');
}

let cluster: EphemeralPostgres | undefined;
let template: Promise<ScratchDatabase> | undefined;

export type { ScratchDatabase };

export async function stopTestDatabase(): Promise<void> {
  const migrated = template;
  template = undefined;
  try {
    if (migrated !== undefined) await (await migrated).drop();
  } finally {
    cluster?.stop();
    cluster = undefined;
  }
}

export function testDatabaseServer(): DatabaseSettings {
  if (configuredTestDatabaseServer !== undefined) return configuredTestDatabaseServer;
  cluster ??= startEphemeralPostgres();
  return cluster.database;
}

export async function withTestDatabase<R>(run: (database: DatabaseSettings) => Promise<R>): Promise<R> {
  const scratch = await createTestDatabase();
  try {
    return await run(scratch.database);
  } finally {
    await scratch.drop();
  }
}

export async function createTestDatabase(): Promise<ScratchDatabase> {
  const server = testDatabaseServer();
  template ??= createScratchDatabase(server).catch((error) => {
    template = undefined;
    throw error;
  });
  const source = (await template).database.name;
  const name = `ft_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(sqlOptions(server));
  const drop = async () => {
    try {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
    } finally {
      await admin.close();
    }
  };
  try {
    await admin.unsafe(`create database ${name} template ${source}`);
    return { database: { ...server, name }, drop };
  } catch (error) {
    await drop();
    throw error;
  }
}
