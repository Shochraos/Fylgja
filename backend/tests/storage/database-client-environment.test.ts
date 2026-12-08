import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { clearDatabaseClientEnvironment } from '../../src/storage/database-client-environment';
import type { DatabaseSettings } from '../../src/storage/database-settings';

const environmentModule = fileURLToPath(new URL('../../src/storage/database-client-environment.ts', import.meta.url));
const sqlOptionsModule = fileURLToPath(new URL('../../src/storage/sql-options.ts', import.meta.url));

const settings: DatabaseSettings = { host: 'db.example.test', port: 6432, name: 'ledger', user: 'owner', password: 'fixture password' };

const leftoverEnv = {
  DATABASE_URL:
    'postgres://old:oldpw@oldhost:6543/olddb?sslmode=require&max=1&prepare=false&idle_timeout=7&options=-c%20search_path%3Devil',
  PGOPTIONS: '-c search_path=evil2',
};

test('removes the client URL variables and every PG variable', () => {
  const env: NodeJS.ProcessEnv = {
    DATABASE_URL: 'postgres://old@oldhost/olddb',
    POSTGRES_URL: 'postgres://p@phost/pdb',
    PGURL: 'postgres://u@h/d',
    PG_URL: 'postgres://u@h/d',
    TLS_DATABASE_URL: 'postgres://u@h/d',
    TLS_POSTGRES_DATABASE_URL: 'postgres://u@h/d',
    PGHOST: 'pghost',
    PGPASSWORD: 'pgpw',
    PGSSLMODE: 'require',
    PGOPTIONS: '-c search_path=evil',
    PG: 'bare',
    DATABASE_PASSWORD: 'kept password',
    DATABASE_HOST: 'kept-host',
    FINANCE_TRACKER_TEST_DATABASE_URL: 'postgres://kept@localhost/kept',
    PATH: '/usr/bin',
    HOME: '/home/finance',
    pgLower: 'kept',
  };
  clearDatabaseClientEnvironment(env);
  expect(env).toEqual({
    DATABASE_PASSWORD: 'kept password',
    DATABASE_HOST: 'kept-host',
    FINANCE_TRACKER_TEST_DATABASE_URL: 'postgres://kept@localhost/kept',
    PATH: '/usr/bin',
    HOME: '/home/finance',
    pgLower: 'kept',
  });
});

test('never reads the values it removes', () => {
  const env = new Proxy<NodeJS.ProcessEnv>(
    { DATABASE_URL: 'x', PGHOST: 'y', DATABASE_PASSWORD: 'z' },
    {
      get: () => {
        throw new Error('read');
      },
    },
  );
  clearDatabaseClientEnvironment(env);
  expect(Object.keys(env)).toEqual(['DATABASE_PASSWORD']);
});

async function clientOptions(clearFirst: boolean): Promise<Record<string, unknown>> {
  const code = `import { SQL } from 'bun';
import { clearDatabaseClientEnvironment } from ${JSON.stringify(environmentModule)};
import { sqlOptions } from ${JSON.stringify(sqlOptionsModule)};
if (${clearFirst}) clearDatabaseClientEnvironment();
console.log(JSON.stringify(new SQL(sqlOptions(JSON.parse(process.argv[1]))).options));`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', code, JSON.stringify(settings)], {
    env: { PATH: process.env.PATH ?? '', ...leftoverEnv },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [text, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(exitCode).toBe(0);
  return JSON.parse(text) as Record<string, unknown>;
}

test('without clearing, a leftover DATABASE_URL changes the client', async () => {
  const options = await clientOptions(false);
  expect(options.max).toBe(1);
  expect(options.prepare).toBe(false);
});

test('after clearing, the client holds only our settings and Bun defaults', async () => {
  const options = await clientOptions(true);
  expect(options).toMatchObject({
    hostname: 'db.example.test',
    port: 6432,
    database: 'ledger',
    username: 'owner',
    password: 'fixture password',
    max: 10,
    prepare: true,
    query: '',
    sslMode: 0,
  });
  expect(options.idleTimeout ?? 0).toBe(0);
  for (const value of ['old', 'evil', '6543']) expect(JSON.stringify(options)).not.toContain(value);
});
