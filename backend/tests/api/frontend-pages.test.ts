import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { type FrontendHandler, loadFrontend } from '../../src/http/frontend-pages';
import { createServerApp } from '../../src/http/server-app';
import { serverMessages } from '../../src/http/server-messages';
import { readServerSettings } from '../../src/http/server-settings';
import { withOfflineContext } from '../fixtures/api-routes';
import { testSessionPassphrase } from '../fixtures/session-passphrase';

type Call = (path: string, init?: RequestInit) => Promise<Response>;

const fixtures = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const stubDir = fixtures('frontend-handler');
const apiCsp = "default-src 'none'; frame-ancestors 'none'";
const requestId = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const storeEnv = { DATABASE_PASSWORD: 'frontend-pages-test', FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase };

async function loaded(dir: string): Promise<FrontendHandler> {
  const handler = await loadFrontend(dir);
  if (handler === 'frontendUnavailable') throw new Error(`no frontend in ${dir}`);
  return handler;
}

function counted(handler: FrontendHandler): { handler: FrontendHandler; calls: string[] } {
  const calls: string[] = [];
  const fetch = (request: Request) => {
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
    return handler.fetch(request);
  };
  return { handler: { fetch }, calls };
}

async function withApp(frontend: FrontendHandler | undefined, log: string[], run: (call: Call) => Promise<void>): Promise<void> {
  await withOfflineContext(async (context) => {
    const options = { accessLog: (line: string) => log.push(line), ...(frontend === undefined ? {} : { frontend }) };
    const app = createServerApp(context, options);
    await run(async (path, init) => app.request(path, init));
  });
}

async function capturedStderr(run: () => Promise<void>): Promise<string> {
  const original = process.stderr.write;
  let captured = '';
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    await run();
  } finally {
    process.stderr.write = original;
  }
  return captured;
}

async function expectApiFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')?.split(';')[0]).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-security-policy')).toBe(apiCsp);
  expect(await response.json()).toEqual({ error: reason });
}

describe('the API server with a built frontend', () => {
  test('non-API GET and HEAD reach the frontend, keep its own page headers and are logged without the path', async () => {
    const { handler, calls } = counted(await loaded(stubDir));
    const log: string[] = [];
    await withApp(handler, log, async (call) => {
      const page = await call('/');
      expect(page.status).toBe(200);
      expect(await page.text()).toBe('GET /');
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(page.headers.get('cache-control')).toBe('no-cache');
      expect(page.headers.get('content-security-policy')).toBe("default-src 'self'");
      const head = await call('/categories', { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers.get('x-frontend-stub')).toBe('HEAD /categories');
      expect(await head.text()).toBe('');
      expect(await (await call('/apiary/x')).text()).toBe('GET /apiary/x');
    });
    expect(calls).toEqual(['GET /', 'HEAD /categories', 'GET /apiary/x']);
    expect(log).toHaveLength(3);
    for (const line of log) expect(line).toMatch(new RegExp(`^(GET|HEAD) - 200 \\d+ms ${requestId}\\n$`));
  });

  test('every /api path and every non-API write keep the API answer and never reach the frontend', async () => {
    const { handler, calls } = counted(await loaded(stubDir));
    await withApp(handler, [], async (call) => {
      const health = await call('/api/health');
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });
      expect(health.headers.get('cache-control')).toBe('no-store');
      expect(health.headers.get('content-security-policy')).toBe(apiCsp);
      await expectApiFailure(await call('/api/nope'), 404, 'notFound');
      await expectApiFailure(await call('/api'), 404, 'notFound');
      const headMiss = await call('/api/nope', { method: 'HEAD' });
      expect(headMiss.status).toBe(404);
      expect(headMiss.headers.get('content-security-policy')).toBe(apiCsp);
      await expectApiFailure(await call('/api/health', { method: 'DELETE' }), 405, 'methodNotAllowed');
      await expectApiFailure(await call('/elsewhere', { method: 'POST' }), 404, 'notFound');
      await expectApiFailure(await call('/', { method: 'PUT' }), 404, 'notFound');
      await expectApiFailure(await call('/categories', { method: 'OPTIONS' }), 404, 'notFound');
    });
    expect(calls).toEqual([]);
  });

  test('a frontend handler that throws or rejects answers the fixed 500 with the API headers and no error text', async () => {
    const throwing = await loaded(fixtures('frontend-handler-throws'));
    const rejecting: FrontendHandler = { fetch: () => Promise.reject(new Error('FRONTEND_HANDLER_CANARY')) };
    const written = await capturedStderr(async () => {
      for (const handler of [throwing, rejecting]) {
        await withApp(handler, [], async (call) => expectApiFailure(await call('/'), 500, 'internalError'));
      }
    });
    expect(written).not.toContain('FRONTEND_HANDLER_CANARY');
    expect(written.split('\n').filter((line) => line !== '')).toHaveLength(2);
  });

  test('without a frontend every non-API path answers 404 notFound as before', async () => {
    await withApp(undefined, [], async (call) => {
      await expectApiFailure(await call('/'), 404, 'notFound');
      await expectApiFailure(await call('/categories'), 404, 'notFound');
    });
  });
});

describe('loading the built frontend', () => {
  test('a missing directory or a module without a fetch function is frontendUnavailable', async () => {
    expect(await loadFrontend(fixtures('frontend-handler-missing'))).toBe('frontendUnavailable');
    expect(await loadFrontend(fixtures('frontend-handler-malformed'))).toBe('frontendUnavailable');
    expect(typeof (await loadFrontend(stubDir))).toBe('object');
  });

  test('FINANCE_TRACKER_FRONTEND_DIR names the directory; unset or empty means API only', async () => {
    const set = await readServerSettings({ ...storeEnv, FINANCE_TRACKER_FRONTEND_DIR: '/app/frontend' });
    if (typeof set === 'string') throw new Error(set);
    expect(set.frontendDir).toBe('/app/frontend');
    for (const env of [storeEnv, { ...storeEnv, FINANCE_TRACKER_FRONTEND_DIR: '' }]) {
      const unset = await readServerSettings(env);
      if (typeof unset === 'string') throw new Error(unset);
      expect(unset.frontendDir).toBeUndefined();
    }
    expect(serverMessages.frontendUnavailable).toContain('FINANCE_TRACKER_FRONTEND_DIR');
  });
});
