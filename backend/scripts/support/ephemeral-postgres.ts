import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { migrateDatabase } from '../../src/storage/migrate';
import { sqlOptions } from '../../src/storage/sql-options';
import { defaultDatabasePort, unusedDatabasePassword } from './test-database-defaults';

export interface EphemeralPostgres {
  readonly database: DatabaseSettings;
  stop(): void;
}

const initdb = Bun.which('initdb');
const pgCtl = Bun.which('pg_ctl');

export const ephemeralPostgresAvailable = initdb !== null && pgCtl !== null;

function runTool(command: string, args: string[]): void {
  const result = Bun.spawnSync([command, ...args], { stdout: 'ignore', stderr: 'pipe' });
  if (!result.success) throw new Error(`${command} failed: ${result.stderr.toString().trim()}`);
}

export function startEphemeralPostgres(): EphemeralPostgres {
  if (initdb === null || pgCtl === null) throw new Error('initdb and pg_ctl are not on PATH');
  const root = mkdtempSync(join(tmpdir(), 'fylgja-pg-'));
  const data = join(root, 'data');
  let running = true;
  const stop = () => {
    if (!running) return;
    running = false;
    Bun.spawnSync([pgCtl, '-D', data, '-m', 'immediate', 'stop'], { stdout: 'ignore', stderr: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  };
  try {
    runTool(initdb, ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync', '--no-instructions']);
    appendFileSync(join(data, 'postgresql.conf'), `listen_addresses = ''\nunix_socket_directories = '${root}'\nfsync = off\n`);
    runTool(pgCtl, ['-D', data, '-l', join(root, 'server.log'), '-w', 'start']);
  } catch (error) {
    stop();
    throw error;
  }
  return {
    database: { host: root, port: defaultDatabasePort, name: 'postgres', user: 'postgres', password: unusedDatabasePassword },
    stop,
  };
}

export interface ScratchDatabase {
  readonly database: DatabaseSettings;
  drop(): Promise<void>;
}

export async function createScratchDatabase(server: DatabaseSettings): Promise<ScratchDatabase> {
  const name = `fylgja_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(sqlOptions(server));
  const drop = async () => {
    try {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
    } finally {
      await admin.close();
    }
  };
  try {
    await admin.unsafe(`create database ${name}`);
    const database = { ...server, name };
    const db = openDatabase(database);
    try {
      await migrateDatabase(db);
    } finally {
      await closeDatabase(db);
    }
    return { database, drop };
  } catch (error) {
    await drop();
    throw error;
  }
}

export async function withScratchDatabase<R>(server: DatabaseSettings, run: (database: DatabaseSettings) => Promise<R>): Promise<R> {
  const scratch = await createScratchDatabase(server);
  try {
    return await run(scratch.database);
  } finally {
    await scratch.drop();
  }
}
