import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SQL } from 'bun';
import { parseServeArgs, serve, serverPort, startScheduler } from '../../scripts/serve';
import { newSessionToken } from '../../src/auth/session-token';
import { accountDay } from '../../src/banking/fints/checks';
import { configProblemMessage } from '../../src/config/config-messages';
import { addDays } from '../../src/dates/calendar-month';
import { serverMessages } from '../../src/http/server-messages';
import type { ServerSettings } from '../../src/http/server-settings';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { waitingForDatabase } from '../../src/storage/database-wait';
import { PostgresSessionStore } from '../../src/storage/postgres-sessions';
import { withOfflineContext } from '../fixtures/api-routes';
import { newConfigStore } from '../fixtures/config-store';
import { databaseEnv } from '../fixtures/database-env';
import { seedCovered } from '../fixtures/forecast-data';
import { seedBareUser } from '../fixtures/held-data';
import { seedBankAccount, seedLogin } from '../fixtures/net-worth-data';
import { newKey, withClient } from '../fixtures/postgres-store';
import { seedRun } from '../fixtures/read-api-data';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { seedCategory, seedNamed, seedSortedPayees } from '../fixtures/sorting-data';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const script = fileURLToPath(new URL('../../scripts/serve.ts', import.meta.url));
const requestIdPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const canonicalDefault = 'version: 1\nfints:\n  productId: null\nregistration:\n  open: false\nforecast:\n  model: true\noidc: null\n';

let folder: string;
let configPath: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fylgja-serve-start-'));
  configPath = join(folder, 'config.yaml');
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

function freePort(): number {
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const { port } = probe;
  probe.stop(true);
  if (port === undefined) throw new Error('no port');
  return port;
}

function spawnServe(env: Record<string, string>, args: readonly string[] = []) {
  return Bun.spawn([process.execPath, '--no-env-file', script, ...args], {
    env: { TMPDIR: tmpdir(), HOME: tmpdir(), ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

async function waitForHealth(url: string): Promise<Response> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      return await fetch(url);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(100);
    }
  }
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, expected: string, timeoutMs: number): Promise<string> {
  const decoder = new TextDecoder();
  const deadline = Bun.sleep(timeoutMs).then(() => 'timeout' as const);
  let text = '';
  while (!text.includes(expected)) {
    const chunk = await Promise.race([reader.read(), deadline]);
    if (chunk === 'timeout' || chunk.done) return text;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

async function readRest(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return text + decoder.decode();
    text += decoder.decode(chunk.value, { stream: true });
  }
}

test('refuses an invalid public URL with a fixed message and exit 2', async () => {
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    SESSION_KEY: testSessionPassphrase,
    PUBLIC_URL: 'http://SERVE_CANARY.example/path',
  });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await new Response(child.stderr).text()).toBe(`${serverMessages.publicUrlInvalid}\n`);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses a frontend directory without a built page handler with a fixed message and exit 2, before writing the config', async () => {
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    SESSION_KEY: testSessionPassphrase,
    CONFIG_FILE: configPath,
    FRONTEND_DIR: join(folder, 'SERVE_CANARY_FRONTEND'),
  });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await new Response(child.stderr).text()).toBe(`${serverMessages.frontendUnavailable}\n`);
    expect(serverMessages.frontendUnavailable).not.toContain('SERVE_CANARY');
    expect(await Bun.file(configPath).exists()).toBe(false);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses a config with an unknown key with a fixed message and exit 2', async () => {
  const text = `${canonicalDefault}leakedsecretkey: leakedsecretvalue\n`;
  await writeFile(configPath, text);
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    SESSION_KEY: testSessionPassphrase,
    CONFIG_FILE: configPath,
  });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    const stderr = await new Response(child.stderr).text();
    expect(stderr).toBe(`${configProblemMessage({ kind: 'configKeyUnknown' })}\n`);
    for (const leaked of ['leakedsecretkey', 'leakedsecretvalue', folder]) expect(stderr).not.toContain(leaked);
    expect(await readFile(configPath, 'utf8')).toBe(text);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses a config path inside a missing directory with the configUnwritable message and exit 2', async () => {
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    SESSION_KEY: testSessionPassphrase,
    CONFIG_FILE: join(folder, 'absent', 'config.yaml'),
  });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await new Response(child.stderr).text()).toBe(`${configProblemMessage({ kind: 'configUnwritable' })}\n`);
    expect(await readdir(folder, { recursive: true })).toEqual([]);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses a config path that is a directory with the configUnreadable message and exit 2', async () => {
  await mkdir(configPath);
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    SESSION_KEY: testSessionPassphrase,
    CONFIG_FILE: configPath,
  });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await new Response(child.stderr).text()).toBe(`${configProblemMessage({ kind: 'configUnreadable' })}\n`);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses to start while NODE_TLS_REJECT_UNAUTHORIZED switches certificate checks off', async () => {
  const child = spawnServe({ SESSION_KEY: testSessionPassphrase, NODE_TLS_REJECT_UNAUTHORIZED: '0' });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stderr).text()).toBe(`${serverMessages.tlsVerificationDisabled}\n`);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses a missing database password with its fixed message', async () => {
  const child = spawnServe({ SESSION_KEY: testSessionPassphrase });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stderr).text()).toBe(`${serverMessages.databasePasswordMissing}\n`);
  } finally {
    child.kill('SIGKILL');
  }
});

test('creates the default config before the database wait and stops promptly on SIGTERM', async () => {
  const port = freePort();
  const child = spawnServe({
    ...databaseEnv({ ...unusedDatabase, host: '127.0.0.1', port, name: 'unreachable' }),
    SESSION_KEY: testSessionPassphrase,
    CONFIG_FILE: configPath,
  });
  const stderr = child.stderr.getReader();
  try {
    const waiting = await readUntil(stderr, `${waitingForDatabase}\n`, 5_000);
    expect(waiting).toBe(`${waitingForDatabase}\n`);
    expect(await readFile(configPath, 'utf8')).toBe(canonicalDefault);
    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    child.kill('SIGTERM');
    const code = await Promise.race([child.exited, Bun.sleep(5_000).then(() => 'timeout' as const)]);
    expect(code).toBe(0);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await readRest(stderr)).toBe('');
    expect(await readdir(folder)).toEqual(['config.yaml']);
  } finally {
    child.kill('SIGKILL');
  }
}, 15_000);

test('reads no argument as debug off and exactly --debug as on; anything else is a usage error', () => {
  expect(parseServeArgs([])).toEqual({ debug: false });
  expect(parseServeArgs(['--debug'])).toEqual({ debug: true });
  for (const args of [['--debug', '--debug'], ['--verbose'], ['x'], ['--debug=1']]) expect(parseServeArgs(args)).toBe('usage');
});

test('refuses an unknown argument with the usage line and exit 2, before reading settings or waiting for the database', async () => {
  const port = freePort();
  const child = spawnServe(
    {
      ...databaseEnv({ ...unusedDatabase, host: '127.0.0.1', port, name: 'unreachable' }),
      SESSION_KEY: testSessionPassphrase,
      CONFIG_FILE: configPath,
    },
    ['--verbose'],
  );
  try {
    const code = await Promise.race([child.exited, Bun.sleep(5_000).then(() => 'timeout' as const)]);
    expect(code).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await new Response(child.stderr).text()).toBe('Usage: serve.ts [--debug]\n');
    expect(await readdir(folder)).toEqual([]);
  } finally {
    child.kill('SIGKILL');
  }
}, 15_000);

test('listens on port 8080', () => {
  expect(serverPort).toBe(8080);
});

test('the scheduler arms its first tick at start and stop cancels it', async () => {
  await withOfflineContext(async (context) => {
    const armed: { cancelled: boolean }[] = [];
    const timer = {
      set: () => {
        const entry = { cancelled: false };
        armed.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    };
    const stop = startScheduler(context, timer);
    expect(armed).toEqual([{ cancelled: false }]);
    await stop();
    expect(armed).toEqual([{ cancelled: true }]);
  });
});

function portTaken(port: number): boolean {
  try {
    Bun.serve({ port, hostname: '0.0.0.0', fetch: () => new Response() }).stop(true);
    return false;
  } catch {
    return true;
  }
}

async function seedQuestion(sql: SQL, userId: string): Promise<void> {
  const accountId = await seedBankAccount(sql, userId, { loginId: null, key: 'main' });
  await seedSortedPayees(sql, userId, accountId, await seedCategory(sql, userId, 'Food'), await seedCategory(sql, userId, 'Rent'));
  await seedNamed(sql, accountId, await seedRun(sql, accountId), [{ id: 'open', counterparty: 'New one' }]);
}

/** A checking account read over the 200 days up to yesterday. */
async function seedBalances(sql: SQL, userId: string): Promise<void> {
  const accountId = await seedBankAccount(sql, userId, { loginId: await seedLogin(sql, userId, 'main'), key: 'main', kind: 'checking' });
  const now = new Date();
  await seedCovered(sql, accountId, addDays(accountDay(now), -200), 100n, addDays(accountDay(now), -1));
}

const modelStops = [
  { name: 'category', run: '/api/categories/sorting/run', table: 'category_sorting', seed: seedQuestion },
  { name: 'balance', run: '/api/forecast/model/run', table: 'balance_forecasts', seed: seedBalances },
];

describe.skipIf(!databaseAvailable)('serve', () => {
  test('ignores a leftover database URL and PGOPTIONS that would make the database read-only', async () => {
    await withTestDatabase(async (database) => {
      const readOnly = '-c default_transaction_read_only=on';
      const child = spawnServe({
        ...databaseEnv(database),
        SESSION_KEY: testSessionPassphrase,
        CONFIG_FILE: configPath,
        DATABASE_URL: `postgres://leftover:leftover@127.0.0.1:1/leftover?options=${encodeURIComponent(readOnly)}`,
        PGOPTIONS: readOnly,
      });
      const stdout = child.stdout.getReader();
      try {
        const listening = `Listening on port ${serverPort}.\n`;
        const printed = await readUntil(stdout, listening, 30_000);
        if (printed === listening) {
          child.kill('SIGTERM');
          expect(await child.exited).toBe(0);
        } else {
          expect(await child.exited).toBe(1);
          expect(await new Response(child.stderr).text()).toBe(`${serverMessages.startFailed}\n`);
          expect(portTaken(serverPort)).toBe(true);
        }
      } finally {
        child.kill('SIGKILL');
      }
    });
  }, 60_000);

  test.each([
    ['without', undefined, ''],
    ['with', () => {}, 'Debug trace on: every bank run prints a FinTS trace to this log.\\n'],
  ] as const)(
    'listens on the given port %s debug, answers /api/health and returns 0 when stopped',
    async (_name, debug, debugLine) => {
      await withTestDatabase(async (database) => {
        const db = openDatabase(database);
        const port = freePort();
        const settings: ServerSettings = { database, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], configPath: '' };
        let stopServer = () => {};
        const stopped = new Promise<void>((resolve) => {
          stopServer = resolve;
        });
        const written: string[] = [];
        const stdout = spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
          written.push(String(chunk));
          return true;
        });
        try {
          const running = serve(db, settings, await newConfigStore(), { stopped, requested: () => false }, port, undefined, debug);
          const response = await waitForHealth(`http://127.0.0.1:${port}/api/health`);
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ ok: true });
          stopServer();
          expect(await running).toBe(0);
          const accessLine = `GET /api/health 200 \\d+ms ${requestIdPattern}`;
          expect(written.join('')).toMatch(new RegExp(`^${debugLine}Listening on port ${port}\\.\\n${accessLine}\\n$`));
          expect(written.join('')).toContain(`${response.headers.get('x-request-id')}\n`);
          await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
        } finally {
          stdout.mockRestore();
          stopServer();
          await closeDatabase(db);
        }
      });
    },
    60_000,
  );

  test.each(modelStops)(
    'a stop while the $name model runs ends within the limit, leaves no program and stores nothing',
    async ({ run, table, seed }) => {
      const pidFile = join(folder, 'pid');
      const mlPython = join(folder, 'python');
      await writeFile(mlPython, `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 60\n`);
      await chmod(mlPython, 0o700);
      await withTestDatabase(async (database) => {
        const db = openDatabase(database);
        const port = freePort();
        const settings: ServerSettings = {
          database,
          sessionKey: await newKey(),
          publicUrl: undefined,
          trustedProxies: [],
          configPath: '',
          mlPython,
        };
        const stop = Promise.withResolvers<void>();
        const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
        const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
          await withClient(database, async (sql) => {
            const userId = await seedBareUser(sql, 'alice');
            await seed(sql, userId);
            const { token, hash } = newSessionToken();
            await new PostgresSessionStore(db).create(userId, hash, new Date());

            const running = serve(db, settings, await newConfigStore(), { stopped: stop.promise, requested: () => false }, port);
            const origin = `http://127.0.0.1:${port}`;
            await waitForHealth(`${origin}/api/health`);
            const headers = { cookie: `fylgja_session=${token}`, origin, 'content-type': 'application/json' };
            expect((await fetch(`${origin}${run}`, { method: 'POST', headers })).status).toBe(202);
            let pid = 0;
            for (let attempt = 0; attempt < 500 && pid === 0; attempt += 1) {
              pid = Number(await readFile(pidFile, 'utf8').catch(() => ''));
              await Bun.sleep(10);
            }
            expect(() => process.kill(pid, 0)).not.toThrow();
            stop.resolve();
            expect(await Promise.race([running, Bun.sleep(5_000).then(() => 'timeout' as const)])).toBe(0);
            expect(() => process.kill(pid, 0)).toThrow();
            expect(await sql`select count(*)::int as n from ${sql(table)}`).toEqual([{ n: 0 }]);
            expect(stderr.mock.calls).toEqual([]);
          });
        } finally {
          stdout.mockRestore();
          stderr.mockRestore();
          stop.resolve();
          await closeDatabase(db);
        }
      });
    },
    60_000,
  );
});
