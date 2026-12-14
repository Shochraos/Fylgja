import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, serverPort, startScheduler } from '../../scripts/serve';
import { configProblemMessage } from '../../src/config/config-messages';
import { serverMessages } from '../../src/http/server-messages';
import type { ServerSettings } from '../../src/http/server-settings';
import { waitingForDatabase } from '../../src/live-check/database-wait';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { withOfflineContext } from '../fixtures/api-routes';
import { newConfigStore } from '../fixtures/config-store';
import { databaseEnv } from '../fixtures/database-env';
import { newKey } from '../fixtures/postgres-store';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const script = fileURLToPath(new URL('../../scripts/serve.ts', import.meta.url));
const requestIdPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const canonicalDefault =
  'version: 1\nsync:\n  enabled: true\n  time: 06:00\nfints:\n  productId: null\nregistration:\n  open: false\noidc: null\n';
const oldVariables = { FINANCE_TRACKER_PORT: '1', FINANCE_TRACKER_SYNC_TIME: 'garbage', FINANCE_TRACKER_PRODUCT_ID: 'bad!' };

let folder: string;
let configPath: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ft-serve-start-'));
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

function spawnServe(env: Record<string, string>) {
  return Bun.spawn([process.execPath, '--no-env-file', script], {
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
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_PUBLIC_URL: 'http://SERVE_CANARY.example/path',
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
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_CONFIG_FILE: configPath,
    FINANCE_TRACKER_FRONTEND_DIR: join(folder, 'SERVE_CANARY_FRONTEND'),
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

test('refuses a config with an unknown key with a fixed message and exit 2, with the removed variables set', async () => {
  const text = `${canonicalDefault}leakedsecretkey: leakedsecretvalue\n`;
  await writeFile(configPath, text);
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_CONFIG_FILE: configPath,
    ...oldVariables,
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
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_CONFIG_FILE: join(folder, 'absent', 'config.yaml'),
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
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_CONFIG_FILE: configPath,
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
  const child = spawnServe({ FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase, NODE_TLS_REJECT_UNAUTHORIZED: '0' });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stderr).text()).toBe(`${serverMessages.tlsVerificationDisabled}\n`);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses a missing database password with the live check text', async () => {
  const child = spawnServe({ FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stderr).text()).toBe(`${serverMessages.databasePasswordMissing}\n`);
  } finally {
    child.kill('SIGKILL');
  }
});

test('creates the default config before the database wait and stops promptly on SIGTERM, with the removed variables set', async () => {
  const port = freePort();
  const child = spawnServe({
    ...databaseEnv({ ...unusedDatabase, host: '127.0.0.1', port, name: 'unreachable' }),
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_CONFIG_FILE: configPath,
    ...oldVariables,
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

test('listens on port 8080', () => {
  expect(serverPort).toBe(8080);
});

test('the scheduler follows sync changes in the config until it is stopped', async () => {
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
    const pending = () => armed.filter((entry) => !entry.cancelled).length;
    const stop = startScheduler(context, timer);
    expect(pending()).toBe(1);
    const disabled = await context.config.update((current) => ({ ...current, sync: { ...current.sync, enabled: false } }));
    expect(disabled).toBe('saved');
    expect(pending()).toBe(0);
    await context.config.update((current) => ({ ...current, sync: { ...current.sync, enabled: true } }));
    expect(pending()).toBe(1);
    expect(armed).toHaveLength(2);
    await stop();
    expect(pending()).toBe(0);
    await context.config.update((current) => ({ ...current, sync: { enabled: true, time: { hour: 7, minute: 0 } } }));
    expect(armed).toHaveLength(2);
    expect(pending()).toBe(0);
  });
});

test('the scheduler keeps its armed timer when a save leaves the sync settings unchanged', async () => {
  await withOfflineContext(async (context) => {
    const armed: { dueAt: number; cancelled: boolean }[] = [];
    const timer = {
      set: (_callback: () => void, ms: number) => {
        const entry = { dueAt: Date.now() + ms, cancelled: false };
        armed.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    };
    const stop = startScheduler(context, timer);
    try {
      expect(armed).toHaveLength(1);
      const first = armed[0];
      await context.config.update((current) => ({ ...current, productId: 'SCHEDULERKEEP1' }));
      await context.config.update((current) => ({ ...current, registrationOpen: true }));
      await context.config.update((current) => ({ ...current, sync: { ...current.sync } }));
      expect(armed).toEqual([{ dueAt: first?.dueAt ?? 0, cancelled: false }]);
      await context.config.update((current) => ({ ...current, sync: { ...current.sync, time: { hour: 7, minute: 30 } } }));
      expect(armed).toHaveLength(2);
      expect(first?.cancelled).toBe(true);
      expect(armed[1]?.cancelled).toBe(false);
    } finally {
      await stop();
    }
  });
});

test('a scheduler built from a disabled config arms nothing', async () => {
  await withOfflineContext(async (context) => {
    await context.config.update((current) => ({ ...current, sync: { ...current.sync, enabled: false } }));
    let armed = 0;
    const stop = startScheduler(context, {
      set: () => {
        armed += 1;
        return () => undefined;
      },
    });
    expect(armed).toBe(0);
    await stop();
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

describe.skipIf(!databaseAvailable)('serve', () => {
  test('ignores a leftover database URL and PGOPTIONS that would make the database read-only', async () => {
    await withTestDatabase(async (database) => {
      const readOnly = '-c default_transaction_read_only=on';
      const child = spawnServe({
        ...databaseEnv(database),
        FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
        FINANCE_TRACKER_CONFIG_FILE: configPath,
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

  test('listens on the given port, answers /api/health and returns 0 when stopped', async () => {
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
        const running = serve(db, settings, await newConfigStore(), { stopped, requested: () => false }, port);
        const response = await waitForHealth(`http://127.0.0.1:${port}/api/health`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        stopServer();
        expect(await running).toBe(0);
        const accessLine = `GET /api/health 200 \\d+ms ${requestIdPattern}`;
        expect(written.join('')).toMatch(new RegExp(`^Listening on port ${port}\\.\\n${accessLine}\\n$`));
        expect(written.join('')).toContain(`${response.headers.get('x-request-id')}\n`);
        await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
      } finally {
        stdout.mockRestore();
        stopServer();
        await closeDatabase(db);
      }
    });
  }, 60_000);
});
