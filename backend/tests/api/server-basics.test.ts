import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { LogWriter } from '../../src/http/access-log';
import type { ApiEnv } from '../../src/http/api-env';
import { fail } from '../../src/http/api-failure';
import { type ApiReason, apiReasons } from '../../src/http/api-reasons';
import type { AppContext } from '../../src/http/app-context';
import { serverMessages } from '../../src/http/server-messages';
import { readServerSettings } from '../../src/http/server-settings';
import { sessionGuard } from '../../src/http/session-guard';
import { writeGuards } from '../../src/http/write-guards';
import { setupMessages } from '../../src/live-check/settings';
import { apiServerStart, withServer } from '../fixtures/api-server';
import { signedIn } from '../fixtures/read-api-data';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const canary = 'SERVER_BASICS_CANARY';
const handlerCanary = 'SYNTHETIC_HANDLER_CANARY';
const oversized = 'x'.repeat(65_537);
const hostile = { origin: 'http://evil.test', 'content-type': 'text/plain' };

const securityHeaders = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=15552000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-dns-prefetch-control': 'off',
  'x-download-options': 'noopen',
  'x-frame-options': 'DENY',
  'x-permitted-cross-domain-policies': 'none',
  'x-xss-protection': '0',
};

const reasonStatuses = [
  'signInRequired 401',
  'adminRequired 403',
  'passwordChangeRequired 403',
  'originRejected 403',
  'invalidRequest 400',
  'notFound 404',
  'methodNotAllowed 405',
  'setupClosed 403',
  'registrationClosed 403',
  'usernameInvalid 400',
  'passwordInvalid 400',
  'usernameTaken 409',
  'credentialsRejected 401',
  'accountDisabled 403',
  'tooManyAttempts 429',
  'currentPasswordRejected 400',
  'displayNameInvalid 400',
  'lastAdmin 403',
  'selfAction 403',
  'syncRunning 409',
  'oidcNotConfigured 400',
  'oidcDiscoveryFailed 502',
  'oidcFlowInvalid 400',
  'oidcRejected 403',
  'publicUrlMissing 400',
  'identityInUse 409',
  'lastSignInMethod 409',
  'credentialsInvalid 400',
  'labelInvalid 400',
  'loginDuplicate 409',
  'loginLimitReached 409',
  'runInProgress 409',
  'bankUnsupported 400',
  'recoveryFailed 500',
  'notInListing 400',
  'entryUnsupported 400',
  'trackLimitReached 409',
  'alreadyTracked 409',
  'kindRequired 400',
  'kindInvalid 400',
  'categoryNameInvalid 400',
  'categoryNameTaken 409',
  'colourInvalid 400',
  'categoryBuiltIn 409',
  'categoryLimitReached 409',
  'nameInvalid 400',
  'currencyInvalid 400',
  'amountInvalid 400',
  'dayInvalid 400',
  'manualLimitReached 409',
  'eventLimitReached 409',
  'userNotFound 404',
  'alreadyShared 409',
  'ibanTracked 409',
  'holderAccess 409',
  'shareLimitReached 409',
  'settingsWriteFailed 500',
  'photoInvalid 400',
  'photoTooLarge 413',
  'preferencesInvalid 400',
  'viewOptionsInvalid 400',
  'importFormatUnsupported 400',
  'importUnreadable 400',
  'importAccountMismatch 400',
  'importCurrencyMismatch 400',
  'importTooLarge 413',
  'importGap 409',
  'importBalanceMismatch 409',
  'importFailed 500',
  'internalError 500',
];

const storeEnv = { DATABASE_PASSWORD: 'fixture database password', FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase };

function testRoutes(app: AppContext): Hono<ApiEnv> {
  const writes = writeGuards(app.settings.publicUrl);
  return new Hono<ApiEnv>()
    .get('/ok', (c) => c.json({ ok: true }))
    .get('/raw', () => new Response('raw', { headers: { 'cache-control': 'max-age=60', 'x-powered-by': 'synthetic' } }))
    .get('/public', (c) => c.json({ ip: c.var.clientIp }))
    .get('/session', sessionGuard(app), (c) => c.json({ user: c.var.user.username }))
    .get('/items/:id', (c) => c.json({ id: c.req.param('id') }))
    .post('/items/:id', writes, async (c) => c.json({ size: (await c.req.text()).length }))
    .post('/things', writes, (c) => c.json({ ok: true }))
    .get('/fail/:reason', (c) => fail(c, c.req.param('reason') as ApiReason))
    .get('/throws', () => {
      throw new Error(handlerCanary);
    })
    .post('/throws', writes, async (c) => {
      throw new Error(`${handlerCanary} ${await c.req.text()}`);
    })
    .get('/empty', () => new Response(null, { status: 204 }))
    .delete('/empty', writes, () => new Response(null, { status: 204 }))
    .get('/throws-value', () => {
      throw 'SYNTHETIC_VALUE_CANARY';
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

function fixedHeaders(response: Response): Record<string, unknown> {
  const varying = ['x-request-id', 'date', 'content-length'];
  return Object.fromEntries(Object.entries(response.headers.toJSON()).filter(([name]) => !varying.includes(name)));
}

function expectGlobalHeaders(response: Response): void {
  for (const [name, value] of Object.entries(securityHeaders)) expect(`${name}: ${response.headers.get(name)}`).toBe(`${name}: ${value}`);
  expect(response.headers.get('x-powered-by')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-request-id')).toMatch(new RegExp(`^${uuid}$`));
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')?.split(';')[0]).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ error: reason });
}

describe.skipIf(!databaseAvailable)('server basics', () => {
  let writeLine: LogWriter = () => undefined;
  const server = sharedServer({ testRoutes, accessLog: (line) => writeLine(line) });
  const call = (path: string, init: RequestInit = {}): Promise<Response> => fetch(`${server().base}${path}`, init);
  const json = (): Record<string, string> => ({ origin: server().origin, 'content-type': 'application/json' });

  test('GET /api/health answers ok with the full security header set, no-store and a request ID', async () => {
    const response = await call('/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(fixedHeaders(response)).toEqual({ ...securityHeaders, 'cache-control': 'no-store', 'content-type': 'application/json' });
    expect(response.headers.get('x-request-id')).toMatch(new RegExp(`^${uuid}$`));
  });

  test('security headers, request ID and no-store on success, a raw or empty handler response, 4xx, 404, 405 and 500', async () => {
    const answers: [string, RequestInit, number][] = [
      ['/api/test/ok', {}, 200],
      ['/api/test/raw', {}, 200],
      ['/api/health', {}, 200],
      ['/api/test/session', {}, 401],
      ['/api/test/items/1', { method: 'POST', body: '{}' }, 403],
      ['/api/nothing', {}, 404],
      ['/elsewhere', {}, 404],
      ['/', {}, 404],
      ['/api/health', { method: 'DELETE' }, 405],
      ['/api/health', { method: 'OPTIONS' }, 405],
      ['/api/test/empty', {}, 204],
      ['/api/test/empty', { method: 'DELETE', headers: json() }, 204],
      ['/api/test/throws', {}, 500],
    ];
    await capturedStderr(async () => {
      for (const [path, init, status] of answers) {
        const response = await call(path, init);
        expect(`${init.method ?? 'GET'} ${path} ${response.status}`).toBe(`${init.method ?? 'GET'} ${path} ${status}`);
        expectGlobalHeaders(response);
      }
    });
  });

  test('every response gets a fresh request ID and a client value is ignored', async () => {
    const ids = new Set<string>();
    for (const path of ['/api/health', '/api/test/raw', '/api/missing']) {
      const response = await call(path, { headers: { 'x-request-id': 'client-chosen-id' } });
      expect(response.headers.get('x-request-id')).toMatch(new RegExp(`^${uuid}$`));
      ids.add(response.headers.get('x-request-id') ?? '');
    }
    expect(ids.size).toBe(3);
    expect(ids.has('client-chosen-id')).toBe(false);
  });

  test('every failure reason answers its fixed status with a JSON error body', async () => {
    const answered: string[] = [];
    for (const reason of apiReasons) {
      const response = await call(`/api/test/fail/${reason}`);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe(`{"error":"${reason}"}`);
      answered.push(`${reason} ${response.status}`);
    }
    expect(answered).toEqual(reasonStatuses);
  });

  test('unknown paths answer 404 notFound inside and outside /api, before any guard', async () => {
    const requests: [string, RequestInit][] = [
      ['/api/nothing', {}],
      ['/elsewhere', {}],
      ['/', {}],
      ['/elsewhere', { method: 'POST' }],
      ['/api/test/nothing', { method: 'POST', body: oversized, headers: hostile }],
    ];
    for (const [path, init] of requests) await expectFailure(await call(path, init), 404, 'notFound');
  });

  test('a known path with another method answers 405 methodNotAllowed before any guard, and a registered route still answers', async () => {
    const requests: [string, RequestInit][] = [
      ['/api/test/ok', { method: 'OPTIONS' }],
      ['/api/test/ok', { method: 'PATCH' }],
      ['/api/test/ok', { method: 'PUT' }],
      ['/api/test/ok', { method: 'DELETE' }],
      ['/api/health', { method: 'DELETE', headers: { origin: server().origin } }],
      ['/api/test/things', {}],
      ['/api/test/things', { method: 'DELETE' }],
      ['/api/test/items/abc', { method: 'PATCH' }],
      ['/api/test/items/abc', { method: 'OPTIONS' }],
      ['/api/test/session', { method: 'PUT', body: oversized, headers: hostile }],
      ['/api/test/ok', { method: 'POST', body: oversized, headers: hostile }],
    ];
    for (const [path, init] of requests) await expectFailure(await call(path, init), 405, 'methodNotAllowed');
    const head = await call('/api/test/things', { method: 'HEAD' });
    expect(head.status).toBe(405);
    expect(await head.text()).toBe('');
    expect(await (await call('/api/test/items/abc-1')).json()).toEqual({ id: 'abc-1' });
  });

  test('HEAD on a GET route answers like GET without a body', async () => {
    const got = await call('/api/health');
    const head = await call('/api/health', { method: 'HEAD' });
    expect(head.status).toBe(got.status);
    expect(head.headers.get('content-type')).toBe(got.headers.get('content-type'));
    expectGlobalHeaders(head);
    expect(await head.text()).toBe('');
    const signedOut = await call('/api/test/session', { method: 'HEAD' });
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get('content-type')?.split(';')[0]).toBe('application/json');
    expect(await signedOut.text()).toBe('');
    const { app } = server();
    const user = await app.users.create({ username: 'head', displayName: 'head', passwordHash: null, isAdmin: false }, apiServerStart);
    if (user === 'usernameTaken') throw new Error('taken');
    const signedInHead = await call('/api/test/session', { method: 'HEAD', headers: { cookie: await signedIn(app, user.id) } });
    expect(signedInHead.status).toBe(200);
    expect(await signedInHead.text()).toBe('');
  });

  test('the access log writes one line per request with method, route pattern, status, duration and request ID, never request data', async () => {
    const lines: string[] = [];
    writeLine = (line) => {
      lines.push(line);
    };
    try {
      const health = await call('/api/health');
      const missing = await call(`/api/${canary}?code=${canary}`, { headers: { 'x-request-id': canary } });
      const other = await call('/api/health', { method: 'PROPFIND' });
      const headers = { ...json(), cookie: `ft_session=${canary}`, 'x-note': canary, 'x-request-id': canary };
      const posted = await call(`/api/test/items/${canary}?code=${canary}`, { method: 'POST', body: `{"p":"${canary}"}`, headers });
      expect([health.status, missing.status, other.status, posted.status]).toEqual([200, 404, 405, 200]);
      const ids = [health, missing, other, posted].map((response) => response.headers.get('x-request-id'));
      expect(lines.map((line) => line.replace(/ \d+ms /, ' Nms '))).toEqual([
        `GET /api/health 200 Nms ${ids[0]}\n`,
        `GET - 404 Nms ${ids[1]}\n`,
        `OTHER - 405 Nms ${ids[2]}\n`,
        `POST /api/test/items/:id 200 Nms ${ids[3]}\n`,
      ]);
      for (const line of lines) expect(line).toMatch(new RegExp(`^(GET|OTHER|POST) \\S+ \\d{3} \\d+ms ${uuid}\\n$`));
      expect(lines.join('').includes(canary)).toBe(false);
    } finally {
      writeLine = () => undefined;
    }
  });

  test('a failing access-log writer keeps the response and its headers and reports only the request ID', async () => {
    writeLine = () => {
      throw new Error(canary);
    };
    const responses: Response[] = [];
    let stderr = '';
    try {
      const requests: [string, RequestInit][] = [
        ['/api/test/ok', {}],
        ['/api/nothing', {}],
        ['/api/test/session', {}],
        ['/api/test/items/1', { method: 'POST', body: '{}', headers: json() }],
      ];
      stderr = await capturedStderr(async () => {
        for (const [path, init] of requests) responses.push(await call(path, init));
      });
    } finally {
      writeLine = () => undefined;
    }
    expect(responses.map((response) => response.status)).toEqual([200, 404, 401, 200]);
    for (const response of responses) expectGlobalHeaders(response);
    expect(await Promise.all(responses.map((response) => response.json()))).toEqual([
      { ok: true },
      { error: 'notFound' },
      { error: 'signInRequired' },
      { size: 2 },
    ]);
    expect(stderr).toBe(responses.map((response) => `Access log write failed: ${response.headers.get('x-request-id')}\n`).join(''));
    expect(stderr.includes(canary)).toBe(false);
  });

  test('a thrown handler answers 500 internalError and logs only method, route pattern and request ID', async () => {
    const responses: Response[] = [];
    const stderr = await capturedStderr(async () => {
      const headers = { ...json(), cookie: `ft_session=${canary}`, 'x-note': canary };
      responses.push(await call(`/api/test/throws?q=${canary}`, { method: 'POST', body: `{"p":"${canary}"}`, headers }));
      responses.push(await call(`/api/test/throws?q=${canary}`, { headers: { cookie: `ft_session=${canary}`, 'x-note': canary } }));
    });
    const [posted, got] = responses;
    for (const response of responses) {
      expectGlobalHeaders(response);
      expect(await response.clone().text()).toBe('{"error":"internalError"}');
      await expectFailure(response, 500, 'internalError');
    }
    expect(stderr).toBe(
      `Request failed: POST /api/test/throws ${posted?.headers.get('x-request-id')}\nRequest failed: GET /api/test/throws ${got?.headers.get('x-request-id')}\n`,
    );
    expect(stderr.includes(canary)).toBe(false);
    expect(stderr.includes(handlerCanary)).toBe(false);
  });

  test('a thrown non-Error value gets the fallback 500 with the static app headers and no request ID', async () => {
    const health = await call('/api/health');
    const response = await call('/api/test/throws-value');
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('{"error":"internalError"}');
    expect(Object.keys(fixedHeaders(health)).length).toBeGreaterThanOrEqual(13);
    expect(fixedHeaders(response)).toEqual(fixedHeaders(health));
    expect(response.headers.get('x-request-id')).toBeNull();
  });

  test('the client address is the peer, and a forwarded entry counts only behind a trusted proxy from the environment', async () => {
    const direct = await call('/api/test/public', { headers: { 'x-forwarded-for': '198.51.100.7' } });
    expect(direct.status).toBe(200);
    expect(direct.headers.get('cache-control')).toBe('no-store');
    expect(await direct.json()).toEqual({ ip: '127.0.0.1' });
    const settings = await readServerSettings({ ...storeEnv, FINANCE_TRACKER_TRUSTED_PROXY: '127.0.0.1, 10.0.0.0/8' });
    if (typeof settings === 'string') throw new Error(settings);
    await withServer(
      async ({ base }) => {
        const forwarded = { 'x-forwarded-for': '203.0.113.1, 198.51.100.7, 10.2.3.4' };
        expect(await (await fetch(`${base}/api/test/public`, { headers: forwarded })).json()).toEqual({ ip: '198.51.100.7' });
      },
      { testRoutes, settings: { trustedProxies: settings.trustedProxies } },
    );
  });
});

describe('server settings', () => {
  test('the server reads its settings from the environment with fixed defaults and ignores the removed variables', async () => {
    const settings = await readServerSettings(storeEnv);
    if (typeof settings === 'string') throw new Error(settings);
    expect(settings.database).toEqual({
      host: 'postgres',
      port: 5432,
      name: 'finance',
      user: 'finance',
      password: storeEnv.DATABASE_PASSWORD,
    });
    expect(settings.publicUrl).toBeUndefined();
    expect(settings.trustedProxies).toEqual([]);
    expect(settings.configPath).toBe('/config/config.yaml');
    expect(Object.keys(settings).sort()).toEqual(['configPath', 'database', 'publicUrl', 'sessionKey', 'trustedProxies']);
    const configured = await readServerSettings({ ...storeEnv, FINANCE_TRACKER_CONFIG_FILE: '/srv/ft/config.yaml' });
    if (typeof configured === 'string') throw new Error(configured);
    expect(configured.configPath).toBe('/srv/ft/config.yaml');
    const empty = await readServerSettings({
      ...storeEnv,
      FINANCE_TRACKER_PUBLIC_URL: '',
      FINANCE_TRACKER_TRUSTED_PROXY: '',
      FINANCE_TRACKER_CONFIG_FILE: '',
    });
    if (typeof empty === 'string') throw new Error(empty);
    expect({ ...empty, sessionKey: null }).toEqual({ ...settings, sessionKey: null });
    const removed = await readServerSettings({
      ...storeEnv,
      FINANCE_TRACKER_PORT: '1',
      FINANCE_TRACKER_SYNC_TIME: 'garbage',
      FINANCE_TRACKER_PRODUCT_ID: 'bad!',
    });
    if (typeof removed === 'string') throw new Error(removed);
    expect({ ...removed, sessionKey: null }).toEqual({ ...settings, sessionKey: null });
    expect(Object.keys(serverMessages)).not.toContain('portInvalid');
    expect(Object.keys(serverMessages)).not.toContain('syncTimeInvalid');
    expect(Object.keys(serverMessages)).not.toContain('productIdInvalid');
    for (const message of Object.values(serverMessages)) {
      expect(message).not.toContain('FINANCE_TRACKER_PORT');
      expect(message).not.toContain('FINANCE_TRACKER_SYNC_TIME');
      expect(message).not.toContain('FINANCE_TRACKER_PRODUCT_ID');
    }
  });

  test('a setting problem is refused with a fixed message: the live check text for the store, the variable name otherwise', async () => {
    expect(await readServerSettings({})).toBe('databasePasswordMissing');
    expect(await readServerSettings({ ...storeEnv, DATABASE_PORT: '0' })).toBe('databasePortInvalid');
    expect(await readServerSettings({ ...storeEnv, DATABASE_USER: 'fin\tance' })).toBe('databaseSettingInvalid');
    expect(await readServerSettings({ DATABASE_PASSWORD: storeEnv.DATABASE_PASSWORD })).toBe('sessionKeyMissing');
    for (const off of ['0', 'false', 'no']) {
      expect(await readServerSettings({ ...storeEnv, NODE_TLS_REJECT_UNAUTHORIZED: off })).toBe('tlsVerificationDisabled');
    }
    for (const on of ['1', '']) {
      expect(typeof (await readServerSettings({ ...storeEnv, NODE_TLS_REJECT_UNAUTHORIZED: on }))).toBe('object');
    }
    for (const problem of [
      'databasePasswordMissing',
      'databasePasswordPlaceholder',
      'tlsVerificationDisabled',
      'databasePortInvalid',
      'databaseSettingInvalid',
      'sessionKeyMissing',
      'sessionKeyInvalid',
      'databaseUnavailable',
    ] as const) {
      expect(serverMessages[problem]).toBe(setupMessages[problem]);
    }
    const proxies = await readServerSettings({ ...storeEnv, FINANCE_TRACKER_TRUSTED_PROXY: '172.18.0.0/16, 10.0.0.1,fd00::/8, ::1' });
    if (typeof proxies === 'string') throw new Error(proxies);
    expect(proxies.trustedProxies).toHaveLength(4);
    for (const value of ['172.18.0.0/33', 'proxy', '10.0.0.1,,10.0.0.2', '10.0.0.256', 'fd00::/129', '10.0.0.1/']) {
      expect(`${value} ${await readServerSettings({ ...storeEnv, FINANCE_TRACKER_TRUSTED_PROXY: value })}`).toBe(
        `${value} trustedProxyInvalid`,
      );
    }
    expect(serverMessages.trustedProxyInvalid).toContain('FINANCE_TRACKER_TRUSTED_PROXY');
    expect(serverMessages.publicUrlInvalid).toContain('FINANCE_TRACKER_PUBLIC_URL');
  });
});
