import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { migrateDatabase } from '../../src/storage/migrate';

const configuredUrl = process.env.FINANCE_TRACKER_TEST_DATABASE_URL || undefined;
const initdb = Bun.which('initdb');
const pgCtl = Bun.which('pg_ctl');

export const databaseAvailable = configuredUrl !== undefined || (initdb !== null && pgCtl !== null);

if (!databaseAvailable) {
  if (process.env.CI) throw new Error('FINANCE_TRACKER_TEST_DATABASE_URL is required in CI');
  console.warn('Database tests skipped: run them inside nix develop or set FINANCE_TRACKER_TEST_DATABASE_URL');
}

let cluster: Promise<string> | undefined;
let stopCluster: (() => void) | undefined;

function runTool(command: string, args: string[]): void {
  const result = Bun.spawnSync([command, ...args], { stdout: 'ignore', stderr: 'pipe' });
  if (!result.success) throw new Error(`${command} failed: ${result.stderr.toString().trim()}`);
}

async function startCluster(initdbPath: string, pgCtlPath: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'ft-pg-'));
  const data = join(root, 'data');
  stopCluster = () => {
    Bun.spawnSync([pgCtlPath, '-D', data, '-m', 'immediate', 'stop'], { stdout: 'ignore', stderr: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  };
  try {
    runTool(initdbPath, ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync', '--no-instructions']);
    appendFileSync(join(data, 'postgresql.conf'), `listen_addresses = ''\nunix_socket_directories = '${root}'\nfsync = off\n`);
    runTool(pgCtlPath, ['-D', data, '-l', join(root, 'server.log'), '-w', 'start']);
  } catch (error) {
    stopTestDatabase();
    throw error;
  }
  return `postgres://postgres@localhost/postgres?host=${encodeURIComponent(root)}`;
}

export function stopTestDatabase(): void {
  stopCluster?.();
  stopCluster = undefined;
  cluster = undefined;
}

function adminUrl(): Promise<string> {
  if (configuredUrl !== undefined) return Promise.resolve(configuredUrl);
  if (initdb === null || pgCtl === null) return Promise.reject(new Error('no test database available'));
  cluster ??= startCluster(initdb, pgCtl);
  return cluster;
}

function databaseUrl(base: string, name: string): string {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
}

export async function withTestDatabase(run: (url: string) => Promise<void>): Promise<void> {
  const base = await adminUrl();
  const name = `ft_test_${randomBytes(8).toString('hex')}`;
  const admin = new SQL(base);
  try {
    await admin.unsafe(`create database ${name}`);
    try {
      const url = databaseUrl(base, name);
      const db = openDatabase(url);
      try {
        await migrateDatabase(db);
      } finally {
        await closeDatabase(db);
      }
      await run(url);
    } finally {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
    }
  } finally {
    await admin.close();
  }
}
