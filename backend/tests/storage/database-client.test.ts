import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQL } from 'bun';
import { serverMessages } from '../../src/http/server-messages';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { clearDatabaseClientEnvironment } from '../../src/storage/database-client-environment';
import { type DatabaseSettings, type DatabaseSettingsProblem, readDatabaseSettings } from '../../src/storage/database-settings';
import { openMigratedDatabase } from '../../src/storage/migrated-database';
import { poolConnections, sqlOptions } from '../../src/storage/sql-options';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const environmentModule = fileURLToPath(new URL('../../src/storage/database-client-environment.ts', import.meta.url));
const sqlOptionsModule = fileURLToPath(new URL('../../src/storage/sql-options.ts', import.meta.url));

const password = 'p@ss:/w#%?& rd"\'';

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
  MYSQL_URL: 'mysql://m:mpw@mhost:3306/mdb',
};

const leftoverValues = [
  'oldpw',
  'oldhost',
  'olddb',
  '6543',
  'ppw',
  'phost',
  'pdb',
  'pgpw',
  'pghost',
  'pguser',
  'pgdb',
  '7777',
  'mysql',
  'mpw',
  'mhost',
  '3306',
  'mdb',
];

const queryEnv = {
  DATABASE_URL:
    'postgres://old:oldpw@oldhost:6543/olddb?sslmode=require&max=1&prepare=false&idle_timeout=7&options=-c%20search_path%3Devil',
  PGOPTIONS: '-c search_path=evil2',
};

function clientFor(env: Record<string, string>) {
  const settings = readDatabaseSettings(env);
  if (typeof settings === 'string') throw new Error(settings);
  return sqlOptions(settings);
}

async function spawnedClientOptions(
  settings: DatabaseSettings,
  env: Record<string, string>,
  clearFirst = false,
): Promise<Record<string, unknown>> {
  const code = `import { SQL } from 'bun';
import { clearDatabaseClientEnvironment } from ${JSON.stringify(environmentModule)};
import { sqlOptions } from ${JSON.stringify(sqlOptionsModule)};
if (${clearFirst}) clearDatabaseClientEnvironment();
console.log(JSON.stringify(new SQL(sqlOptions(JSON.parse(process.argv[1]))).options));`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', code, JSON.stringify(settings)], {
    env: { PATH: process.env.PATH ?? '', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [text, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(exitCode).toBe(0);
  return JSON.parse(text) as Record<string, unknown>;
}

const clientOf = (db: Database) => (db as Database & { $client: SQL }).$client;

test('only a password gives the default TCP client with TLS off, empty settings fall back to it, and every setting can be overridden', () => {
  const defaults = {
    hostname: 'postgres',
    port: 5432,
    database: 'finance',
    username: 'finance',
    password,
    tls: false,
    adapter: 'postgres',
  } as const;
  expect(clientFor({ DATABASE_PASSWORD: password })).toEqual(defaults);
  expect(clientFor({ DATABASE_PASSWORD: password, DATABASE_PORT: '', DATABASE_HOST: '', DATABASE_NAME: '', DATABASE_USER: '' })).toEqual(
    defaults,
  );
  expect(
    clientFor({
      DATABASE_HOST: tcp.host,
      DATABASE_PORT: String(tcp.port),
      DATABASE_NAME: tcp.name,
      DATABASE_USER: tcp.user,
      DATABASE_PASSWORD: tcp.password,
    }),
  ).toEqual({
    hostname: 'db.example.test',
    port: 6432,
    database: 'ledger',
    username: 'owner',
    password: tcp.password,
    tls: false,
    adapter: 'postgres',
  });
});

test('an absolute host is a socket directory and the client connects to the socket file in it', () => {
  expect(
    clientFor({
      DATABASE_HOST: socket.host,
      DATABASE_PORT: String(socket.port),
      DATABASE_NAME: socket.name,
      DATABASE_USER: socket.user,
      DATABASE_PASSWORD: socket.password,
    }),
  ).toEqual({
    path: '/run/ft-socket/.s.PGSQL.5433',
    hostname: 'localhost',
    port: 5433,
    database: 'finance',
    username: 'finance',
    password: 'unused',
    tls: false,
    adapter: 'postgres',
  });
});

test('a missing or empty password is missing, and a password reaches the client byte for byte', () => {
  expect(readDatabaseSettings({})).toBe('databasePasswordMissing');
  expect(readDatabaseSettings({ DATABASE_PASSWORD: '' })).toBe('databasePasswordMissing');
  expect(clientFor({ DATABASE_PASSWORD: password }).password).toBe(password);
  expect(clientFor({ DATABASE_PASSWORD: '  spaced  ' }).password).toBe('  spaced  ');
});

test('the placeholder password of .env.example is refused, and a password that only contains it is not', () => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: 'CHANGE_ME' })).toBe('databasePasswordPlaceholder');
  expect(clientFor({ DATABASE_PASSWORD: 'CHANGE_ME ' }).password).toBe('CHANGE_ME ');
  expect(serverMessages.databasePasswordPlaceholder).toBe(
    'Replace the placeholder CHANGE_ME in DATABASE_PASSWORD with the database password first.',
  );
});

test.each(['0', '65536', 'abc', ' 5432', '5432 ', '-1', '1.5', '123456'])('port %p is invalid', (port) => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: password, DATABASE_PORT: port })).toBe('databasePortInvalid');
});

test('ports 1 and 65535 are valid and an empty port is the default', () => {
  const portOf = (text: string) => {
    const settings = readDatabaseSettings({ DATABASE_PASSWORD: password, DATABASE_PORT: text });
    return typeof settings === 'string' ? settings : settings.port;
  };
  expect(portOf('1')).toBe(1);
  expect(portOf('65535')).toBe(65_535);
  expect(portOf('')).toBe(5432);
});

test.each([
  ['DATABASE_HOST', 'db\nhost'],
  ['DATABASE_NAME', 'fin\u0000ance'],
  ['DATABASE_USER', 'fin\u007fance'],
  ['DATABASE_USER', 'fin\u0085ance'],
])('a control character in %s is invalid', (name, value) => {
  expect(readDatabaseSettings({ DATABASE_PASSWORD: password, [name]: value })).toBe('databaseSettingInvalid');
});

test('no database message contains the password', () => {
  const problems: readonly DatabaseSettingsProblem[] = [
    'databasePasswordMissing',
    'databasePasswordPlaceholder',
    'databasePortInvalid',
    'databaseSettingInvalid',
  ];
  for (const problem of problems) {
    expect(serverMessages[problem]).not.toContain(password);
    expect(serverMessages[problem]).not.toContain('p@ss');
  }
  expect(serverMessages.databasePasswordMissing).toBe('Set DATABASE_PASSWORD to the database password first.');
  expect(serverMessages.databasePortInvalid).toBe('DATABASE_PORT must be a whole number from 1 to 65535.');
  expect(serverMessages.databaseSettingInvalid).toBe(
    'DATABASE_HOST, DATABASE_NAME and DATABASE_USER must not be empty or contain control characters.',
  );
  expect(serverMessages.databaseUnavailable).toBe(
    'Could not open or migrate the database at DATABASE_HOST. Check that it is running and reachable.',
  );
});

test('openDatabase bounds each connection attempt only when asked to', async () => {
  const bounded = openDatabase(unusedDatabase, { connectionTimeoutSeconds: 5 });
  const unbounded = openDatabase(unusedDatabase);
  const plain = new SQL(sqlOptions(unusedDatabase));
  try {
    expect(clientOf(bounded).options.connectionTimeout).toBe(5000);
    expect(clientOf(unbounded).options.connectionTimeout).toBe(plain.options.connectionTimeout);
  } finally {
    await closeDatabase(bounded);
    await closeDatabase(unbounded);
    await plain.close();
  }
});

test('openMigratedDatabase answers undefined for a database that cannot be reached and for settings the client refuses', async () => {
  const socketDirectory = mkdtempSync(join(tmpdir(), 'ft-no-pg-'));
  try {
    const missing = { ...unusedDatabase, host: socketDirectory, name: 'missing' };
    expect(await openMigratedDatabase(missing)).toBeUndefined();
  } finally {
    rmSync(socketDirectory, { recursive: true, force: true });
  }
  expect(await openMigratedDatabase({ ...unusedDatabase, port: 70_000 })).toBeUndefined();
});

describe.skipIf(!databaseAvailable)('openMigratedDatabase', () => {
  test('opens and migrates a fresh database', async () => {
    await withTestDatabase(async (database) => {
      const db = await openMigratedDatabase(database);
      if (db === undefined) throw new Error('not opened');
      try {
        await withClient(database, async (sql) => {
          expect(await sql`select to_regclass('users') is not null as present`).toEqual([{ present: true }]);
          expect(await sql`select to_regclass('app_settings') as name`).toEqual([{ name: null }]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});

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

test('without clearing, a leftover DATABASE_URL changes the client', async () => {
  const options = await spawnedClientOptions(tcp, queryEnv);
  expect(options.max).toBe(1);
  expect(options.prepare).toBe(false);
});

test('after clearing, the client holds only our settings and Bun defaults', async () => {
  const options = await spawnedClientOptions(tcp, queryEnv, true);
  expect(options).toMatchObject({
    hostname: 'db.example.test',
    port: 6432,
    database: 'ledger',
    username: 'owner',
    password: tcp.password,
    max: poolConnections,
    prepare: true,
    query: '',
    sslMode: 0,
  });
  expect(options.idleTimeout ?? 0).toBe(0);
  for (const value of ['old', 'evil', '6543']) expect(JSON.stringify(options)).not.toContain(value);
});

test('leftover connection variables do not reach a TCP or a socket client', async () => {
  const tcpOptions = await spawnedClientOptions(tcp, leftoverEnv);
  expect(tcpOptions).toMatchObject({
    hostname: 'db.example.test',
    port: 6432,
    database: 'ledger',
    username: 'owner',
    password: tcp.password,
    sslMode: 0,
    adapter: 'postgres',
  });
  expect(tcpOptions.path ?? '').toBe('');
  const socketOptions = await spawnedClientOptions(socket, leftoverEnv);
  expect(socketOptions).toMatchObject({
    path: '/run/ft-socket/.s.PGSQL.5433',
    hostname: 'localhost',
    port: 5433,
    database: 'finance',
    username: 'finance',
    password: 'unused',
    sslMode: 0,
    adapter: 'postgres',
  });
  for (const options of [tcpOptions, socketOptions])
    for (const value of leftoverValues) expect(JSON.stringify(options)).not.toContain(value);
});

test('a leftover MYSQL_URL alone does not switch the adapter', async () => {
  for (const settings of [tcp, socket]) {
    const options = await spawnedClientOptions(settings, { MYSQL_URL: leftoverEnv.MYSQL_URL });
    expect(options).toMatchObject({ adapter: 'postgres', database: settings.name, username: settings.user, port: settings.port });
    for (const value of leftoverValues) expect(JSON.stringify(options)).not.toContain(value);
  }
});
