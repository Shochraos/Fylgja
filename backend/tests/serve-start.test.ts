import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { serverMessages } from '../src/http/server-messages';
import { waitingForDatabase } from '../src/live-check/database-wait';
import { databaseEnv } from './fixtures/database-env';
import { testSessionPassphrase } from './fixtures/session-passphrase';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const script = fileURLToPath(new URL('../scripts/serve.ts', import.meta.url));
const unusedDatabase = { host: 'localhost', port: 5432, name: 'unused', user: 'postgres', password: 'unused' };
const requestIdPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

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

test('refuses an invalid sync time with a fixed message and exit 2', async () => {
  const child = spawnServe({
    ...databaseEnv(unusedDatabase),
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
    FINANCE_TRACKER_SYNC_TIME: '6:00',
  });
  try {
    expect(await child.exited).toBe(2);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await new Response(child.stderr).text()).toBe('FINANCE_TRACKER_SYNC_TIME must be HH:MM (24-hour, Europe/Berlin) or off.\n');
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

test('stops promptly with exit 0 when signalled during the database wait', async () => {
  const port = freePort();
  const child = spawnServe({
    ...databaseEnv({ host: '127.0.0.1', port, name: 'unreachable', user: 'postgres', password: 'unused' }),
    FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
  });
  const stderr = child.stderr.getReader();
  try {
    const waiting = await readUntil(stderr, `${waitingForDatabase}\n`, 5_000);
    expect(waiting).toBe(`${waitingForDatabase}\n`);
    child.kill('SIGTERM');
    const code = await Promise.race([child.exited, Bun.sleep(5_000).then(() => 'timeout' as const)]);
    expect(code).toBe(0);
    expect(await new Response(child.stdout).text()).toBe('');
    expect(await readRest(stderr)).toBe('');
  } finally {
    child.kill('SIGKILL');
  }
}, 15_000);

describe.skipIf(!databaseAvailable)('serve', () => {
  test('starts, answers /api/health and stops on SIGTERM with exit 0', async () => {
    await withTestDatabase(async (database) => {
      const port = freePort();
      const child = spawnServe({
        ...databaseEnv(database),
        DATABASE_URL: 'postgres://old:old@127.0.0.1:1/old?sslmode=require&max=1&options=-c%20default_transaction_read_only%3Don',
        PGOPTIONS: '-c default_transaction_read_only=on',
        FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
        FINANCE_TRACKER_PORT: String(port),
      });
      try {
        const response = await waitForHealth(`http://127.0.0.1:${port}/api/health`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        child.kill('SIGTERM');
        expect(await child.exited).toBe(0);
        const accessLine = `GET /api/health 200 \\d+ms ${requestIdPattern}`;
        const stdout = await new Response(child.stdout).text();
        expect(stdout).toMatch(new RegExp(`^Listening on port ${port}\\.\\n${accessLine}\\n$`));
        expect(stdout).toContain(`${response.headers.get('x-request-id')}\n`);
        expect(await new Response(child.stderr).text()).toBe('');
      } finally {
        child.kill('SIGKILL');
      }
    });
  }, 60_000);
});
