import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSettings } from '../src/storage/database-settings';
import { sqlOptions } from '../src/storage/sql-options';

const sqlOptionsModule = fileURLToPath(new URL('../src/storage/sql-options.ts', import.meta.url));

const tcp: DatabaseSettings = { host: 'db.example.test', port: 6432, name: 'ledger', user: 'owner', password: 'p@ss:/w#%?& rd"\'' };
const socket: DatabaseSettings = { host: '/run/ft-socket', port: 5433, name: 'finance', user: 'finance', password: 'unused' };

const leftoverEnv = {
  DATABASE_URL: 'postgres://old:oldpw@oldhost:6543/olddb?sslmode=require',
  POSTGRES_URL: 'postgres://p:ppw@phost/pdb',
  PGSSLMODE: 'require',
  PGPASSWORD: 'pgpw',
  PGHOST: 'pghost',
  PGUSER: 'pguser',
  PGDATABASE: 'pgdb',
  PGPORT: '7777',
};

const leftoverValues = ['oldpw', 'oldhost', 'olddb', '6543', 'ppw', 'phost', 'pdb', 'pgpw', 'pghost', 'pguser', 'pgdb', '7777'];

test('a host name gives TCP options with TLS off', () => {
  expect(sqlOptions(tcp)).toEqual({
    hostname: 'db.example.test',
    port: 6432,
    database: 'ledger',
    username: 'owner',
    password: tcp.password,
    tls: false,
  });
});

test('an absolute host gives the socket path in that directory', () => {
  expect(sqlOptions(socket)).toEqual({
    path: '/run/ft-socket/.s.PGSQL.5433',
    hostname: 'localhost',
    port: 5433,
    database: 'finance',
    username: 'finance',
    password: 'unused',
    tls: false,
  });
});

async function clientOptions(settings: DatabaseSettings): Promise<Record<string, unknown>> {
  const code = `import { SQL } from 'bun';
import { sqlOptions } from ${JSON.stringify(sqlOptionsModule)};
const client = new SQL(sqlOptions(JSON.parse(process.argv[1])));
console.log(JSON.stringify(client.options));`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', code, JSON.stringify(settings)], {
    env: { PATH: process.env.PATH ?? '', ...leftoverEnv },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [text, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(exitCode).toBe(0);
  return JSON.parse(text) as Record<string, unknown>;
}

test('leftover connection variables do not reach a TCP client', async () => {
  const options = await clientOptions(tcp);
  expect(options).toMatchObject({
    hostname: 'db.example.test',
    port: 6432,
    database: 'ledger',
    username: 'owner',
    password: tcp.password,
    sslMode: 0,
  });
  expect(options.path ?? '').toBe('');
  for (const value of leftoverValues) expect(JSON.stringify(options)).not.toContain(value);
});

test('leftover connection variables do not reach a socket client', async () => {
  const options = await clientOptions(socket);
  expect(options).toMatchObject({
    path: '/run/ft-socket/.s.PGSQL.5433',
    hostname: 'localhost',
    port: 5433,
    database: 'finance',
    username: 'finance',
    password: 'unused',
    sslMode: 0,
  });
  for (const value of leftoverValues) expect(JSON.stringify(options)).not.toContain(value);
});

const backendRoot = fileURLToPath(new URL('../', import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(join(backendRoot, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(directory, name));
}

test('every SQL client in src and scripts is built from sqlOptions', () => {
  const clients = [...sourceFiles('src'), ...sourceFiles('scripts')].flatMap((file) =>
    [...readFileSync(join(backendRoot, file), 'utf8').matchAll(/new SQL\(([^\n]*)/g)].map((match) => ({ file, call: match[1] ?? '' })),
  );
  expect(clients.length).toBeGreaterThan(0);
  expect(clients.filter(({ call }) => !call.includes('sqlOptions(')).map(({ file }) => file)).toEqual([]);
});
