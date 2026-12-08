import { describe, expect, spyOn, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import type { UserRecord } from '../../src/auth/auth-store';
import { hashPassword } from '../../src/auth/password-hashing';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { ingWebSignInRule } from '../../src/banking/fints/ing-web-sign-in';
import { syncWindow } from '../../src/banking/sync-window';
import type { AppContext } from '../../src/http/app-context';
import { createBankLoginRoutes } from '../../src/http/bank-login-routes';
import { routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, sessionCookieOf, withServer } from '../fixtures/api-server';
import { withHeldLock } from '../fixtures/held-data';
import { databaseAvailable } from '../fixtures/test-database';

const password = 'a long enough passphrase';
const bankCode = '50010517';
const newLogin = { bank: 'ing', label: 'Giro login', username: fakeIng.userId, pin: fakeIng.pin };
const otherCredentials = { username: 'second-customer', pin: 'second-secret' };
const newCredentials = { username: 'third-customer', pin: 'third-secret' };
const missing = '00000000-0000-4000-8000-000000000000';
const now = fakeNow().toISOString();
const dueAt = new Date(fakeNow().getTime() + ingWebSignInRule.intervalDays * 86_400_000).toISOString();
const earlier = new Date('2026-01-10T08:00:00.000Z');
const syncedWindow = syncWindow(null, accountDay(fakeNow()));
const credentialCanaries = [fakeIng.pin, fakeIng.userId];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface RunJson {
  readonly kind: string;
  readonly startedAt: string;
}

interface WebSignInJson {
  readonly confirmedAt: string | null;
  readonly dueAt: string | null;
  readonly status: string;
}

interface LoginBody {
  readonly id: string;
  readonly bank: string;
  readonly label: string;
  readonly credentials: string;
  readonly authHalted: boolean;
  readonly approvalNeededSince: string | null;
  readonly webSignIn: WebSignInJson | null;
  readonly interrupted: boolean;
  readonly run: RunJson | null;
  readonly lastRun: Record<string, unknown> | null;
  readonly accounts: readonly Record<string, unknown>[];
  readonly depots: readonly Record<string, unknown>[];
}

interface Harness {
  readonly server: ApiServer;
  readonly bank: SwitchableBank;
  readonly lines: readonly string[];
  readonly bodies: readonly string[];
  readonly call: (method: Method, path: string, cookie: string, body?: unknown) => Promise<Response>;
  readonly raw: (path: string, init: RequestInit) => Promise<Response>;
}

interface SwitchableBank {
  readonly transport: () => FinTSTransport;
  readonly use: (exchange: FinTSTransport) => void;
  readonly built: () => number;
}

interface Gate {
  readonly exchange: FinTSTransport;
  readonly open: () => void;
}

const loginRoutes: readonly (readonly [Method, string, unknown])[] = [
  ['GET', '', undefined],
  ['PATCH', '', { label: 'Renamed' }],
  ['PUT', '/credentials', otherCredentials],
  ['DELETE', '', undefined],
  ['POST', '/listing', undefined],
  ['POST', '/sync', undefined],
  ['POST', '/recover', undefined],
  ['POST', '/web-sign-in', undefined],
  ['GET', '/listing', undefined],
  ['POST', '/accounts', { iban: fakeIng.iban, displayName: 'Giro' }],
  ['POST', '/depots', { depotNumber: '0000000045', displayName: 'Depot' }],
];

const writeRoutes = loginRoutes.filter(([method]) => method !== 'GET');

function switchableBank(): SwitchableBank {
  let current: FinTSTransport = () => Promise.reject(new Error('offline'));
  let built = 0;
  return {
    transport: () => {
      built += 1;
      return (url, wire) => current(url, wire);
    },
    use: (exchange) => {
      current = exchange;
    },
    built: () => built,
  };
}

function gatedExchange(): Gate {
  const gate = Promise.withResolvers<void>();
  const exchange: FinTSTransport = async () => {
    await gate.promise;
    throw new Error('offline');
  };
  return { exchange, open: () => gate.resolve() };
}

function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const lines: string[] = [];
  const bodies: string[] = [];
  const bank = switchableBank();
  return withServer(
    async (server) => {
      const raw = async (path: string, init: RequestInit): Promise<Response> => {
        const response = await fetch(`${server.base}${path}`, init);
        bodies.push(await response.clone().text());
        return response;
      };
      const call = (method: Method, path: string, cookie: string, body?: unknown): Promise<Response> => {
        const headers: Record<string, string> = { cookie };
        if (method !== 'GET') {
          headers.origin = server.origin;
          headers['content-type'] = 'application/json';
        }
        return raw(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      };
      const harness = { server, bank, lines, bodies, call, raw };
      await run(harness);
      expectNoCredentials(harness);
    },
    {
      clock: fakeNow,
      bankTransport: bank.transport,
      config: { productId: fakeIng.productId },
      accessLog: (line) => {
        lines.push(line);
      },
    },
  );
}

async function seedUser(app: AppContext, username: string, isAdmin = false): Promise<UserRecord> {
  const user = await app.users.create({ username, displayName: username, passwordHash: await hashPassword(password), isAdmin }, fakeNow());
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function signIn(harness: Harness, username: string): Promise<string> {
  const response = await harness.server.post('/api/auth/login', { username, password });
  expect(response.status).toBe(200);
  return sessionCookieOf(response);
}

async function signedInUser(harness: Harness, username: string, isAdmin = false): Promise<{ user: UserRecord; cookie: string }> {
  const user = await seedUser(harness.server.app, username, isAdmin);
  return { user, cookie: await signIn(harness, username) };
}

async function created(harness: Harness, cookie: string, body: unknown = newLogin): Promise<LoginBody> {
  const response = await harness.call('POST', '/api/bank-logins', cookie, body);
  expect(response.status).toBe(201);
  return (await response.json()) as LoginBody;
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(`${response.status} ${await response.text()}`).toBe(`${status} {"error":"${reason}"}`);
}

async function loginOf(harness: Harness, id: string, cookie: string): Promise<LoginBody> {
  const response = await harness.call('GET', `/api/bank-logins/${id}`, cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as LoginBody;
}

async function settled(harness: Harness, id: string, cookie: string): Promise<LoginBody> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const login = await loginOf(harness, id, cookie);
    if (login.run === null) return login;
    await Bun.sleep(20);
  }
  throw new Error('the run did not finish');
}

async function runStartRecorded(harness: Harness, id: string, cookie: string): Promise<LoginBody> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const login = await loginOf(harness, id, cookie);
    if (login.lastRun !== null && login.lastRun.finishedAt === null) return login;
    await Bun.sleep(20);
  }
  throw new Error('the run start was not recorded');
}

async function journalOpened(harness: Harness, id: string): Promise<boolean> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const [row]: { journal: boolean }[] = await harness.server
      .sql`select run_started_at is not null as journal from bank_logins where id = ${id}`;
    if (row?.journal === true) return true;
    await Bun.sleep(20);
  }
  return false;
}

async function storedUsername(app: AppContext, id: string): Promise<string | undefined> {
  const opened = await app.bankCredentials.open(id);
  return opened.kind === 'opened' ? opened.credentials.username : opened.kind;
}

async function trackedAccount(harness: Harness, loginId: string, userId: string): Promise<string> {
  const [account]: { id: string }[] = await harness.server.sql`
    insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
    values (${fakeIng.accountKey}, ${bankCode}, ${fakeIng.iban}, 'EUR', ${loginId}, now()) returning id`;
  if (account === undefined) throw new Error('no account');
  await harness.server.sql`insert into account_access (account_id, user_id, role) values (${account.id}, ${userId}, 'owner')`;
  return account.id;
}

function expectNoCredentials(harness: Harness): void {
  expect(harness.bodies.length).toBeGreaterThan(0);
  expect(harness.lines.length).toBeGreaterThan(0);
  for (const canary of credentialCanaries) {
    expect(harness.bodies.filter((body) => body.includes(canary))).toEqual([]);
    expect(harness.lines.filter((line) => line.includes(canary))).toEqual([]);
  }
}

async function webSignInRow(harness: Harness, id: string): Promise<unknown[]> {
  return await harness.server.sql`select web_sign_in_confirmed_at as confirmed, auth_halted as halted from bank_logins where id = ${id}`;
}

async function presetWebSignIn(harness: Harness, id: string): Promise<void> {
  await harness.server.sql`update bank_logins set web_sign_in_confirmed_at = ${earlier}, auth_halted = true where id = ${id}`;
}

async function loginCount(harness: Harness): Promise<number> {
  const [row]: { n: number }[] = await harness.server.sql`select count(*)::int as n from bank_logins`;
  return row?.n ?? -1;
}

test('serves the bank login routes', async () => {
  const routes = [
    'GET /',
    'POST /',
    'GET /:id',
    'PATCH /:id',
    'PUT /:id/credentials',
    'DELETE /:id',
    'POST /:id/listing',
    'POST /:id/sync',
    'POST /:id/recover',
    'POST /:id/web-sign-in',
    'GET /:id/listing',
    'POST /:id/accounts',
    'POST /:id/depots',
  ];
  expect(await withOfflineContext((context) => routeKeys(createBankLoginRoutes(context)))).toEqual(routes);
  expect((await servedRoutes()).filter((route) => route.includes(' /api/bank-logins'))).toEqual(
    routes.map((route) => route.replace(' /', ' /api/bank-logins/').replace(/\/$/, '')),
  );
});

describe.skipIf(!databaseAvailable)('bank login routes', () => {
  test('create, list, sync and read the bookings of a tracked account', async () => {
    await withHarness(async (harness) => {
      const { user, cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie, { ...newLogin, label: '  Giro login  ' });
      expect(login).toEqual({
        id: login.id,
        bank: 'ing',
        label: 'Giro login',
        credentials: 'stored',
        authHalted: false,
        approvalNeededSince: null,
        webSignIn: { confirmedAt: now, dueAt, status: 'ok' },
        interrupted: false,
        run: null,
        lastRun: null,
        accounts: [],
        depots: [],
      });
      const listed = await harness.call('GET', '/api/bank-logins', cookie);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({ logins: [login] });

      harness.bank.use(fakeIngBank('several-accounts').exchange);
      const listing = await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie);
      expect(listing.status).toBe(202);
      expect(((await listing.json()) as LoginBody).run).toEqual({ kind: 'listing', startedAt: now });
      expect((await settled(harness, login.id, cookie)).lastRun).toEqual({
        kind: 'listing',
        startedAt: now,
        finishedAt: now,
        result: 'complete',
        reason: null,
      });

      const accountId = await trackedAccount(harness, login.id, user.id);
      harness.bank.use(fakeIngBank('initial', 'mt940', { accountKey: fakeIng.accountKey, ...syncedWindow }).exchange);
      const sync = await harness.call('POST', `/api/bank-logins/${login.id}/sync`, cookie);
      expect(sync.status).toBe(202);
      expect(((await sync.json()) as LoginBody).run).toEqual({ kind: 'sync', startedAt: now });
      expect(await settled(harness, login.id, cookie)).toEqual({
        ...login,
        lastRun: { kind: 'sync', startedAt: now, finishedAt: now, result: 'complete', reason: null },
        accounts: [
          {
            id: accountId,
            displayName: fakeIng.accountKey,
            iban: fakeIng.iban,
            kind: null,
            through: syncedWindow.to,
            lastResult: 'complete',
            lastReason: null,
          },
        ],
      });
      expect(harness.bank.built()).toBe(2);

      const bookings = await harness.call('GET', `/api/accounts/${accountId}/bookings?from=2025-01-01`, cookie);
      expect(bookings.status).toBe(200);
      expect(((await bookings.json()) as { bookings: unknown[] }).bookings.length).toBeGreaterThan(0);
    });
  });

  test('create refuses another bank, a bad label and bad credentials without echoing them', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const answers: string[] = [];
      const attempt = async (body: unknown) => {
        const response = await harness.call('POST', '/api/bank-logins', cookie, body);
        answers.push(`${response.status} ${await response.text()}`);
      };
      for (const bank of [undefined, 'dkb', 'ING', 1]) await attempt({ ...newLogin, bank });
      for (const label of [undefined, '', '   ', 'a'.repeat(101), 'a\u0007b', 5]) await attempt({ ...newLogin, label });
      const badCredentials: readonly Record<string, unknown>[] = [
        { username: '', pin: fakeIng.pin },
        { username: fakeIng.userId, pin: '' },
        { username: fakeIng.userId, pin: '   ' },
        { username: 'x'.repeat(31), pin: fakeIng.pin },
        { username: fakeIng.userId, pin: 'p'.repeat(129) },
        { username: fakeIng.userId, pin: `${fakeIng.pin}\n` },
        { username: `${fakeIng.userId}\u0001`, pin: fakeIng.pin },
        { username: fakeIng.userId, pin: '€uro' },
        { username: fakeIng.userId },
        { pin: fakeIng.pin },
        { username: 7, pin: fakeIng.pin },
      ];
      for (const credentials of badCredentials) await attempt({ bank: 'ing', label: 'Giro', ...credentials });
      await attempt({ ...newLogin, extra: fakeIng.pin });
      await attempt({ ...newLogin, bank: 'dkb', label: '' });
      await attempt({ ...newLogin, label: '', pin: '' });
      expect(answers).toEqual([
        ...Array(4).fill('400 {"error":"bankUnsupported"}'),
        ...Array(6).fill('400 {"error":"labelInvalid"}'),
        ...Array(badCredentials.length).fill('400 {"error":"credentialsInvalid"}'),
        '400 {"error":"invalidRequest"}',
        '400 {"error":"bankUnsupported"}',
        '400 {"error":"labelInvalid"}',
      ]);
      const array = await harness.raw('/api/bank-logins', {
        method: 'POST',
        headers: { origin: harness.server.origin, 'content-type': 'application/json', cookie },
        body: '[]',
      });
      await expectFailure(array, 400, 'invalidRequest');
      expect(await loginCount(harness)).toBe(0);
    });
  });

  test('one user cannot store the same bank username twice, another user can', async () => {
    await withHarness(async (harness) => {
      const alice = await signedInUser(harness, 'alice');
      const bob = await signedInUser(harness, 'bob');
      const first = await created(harness, alice.cookie);
      await expectFailure(
        await harness.call('POST', '/api/bank-logins', alice.cookie, { ...newLogin, pin: 'another-pin' }),
        409,
        'loginDuplicate',
      );
      const second = await created(harness, alice.cookie, { ...newLogin, ...otherCredentials });
      await expectFailure(
        await harness.call('PUT', `/api/bank-logins/${second.id}/credentials`, alice.cookie, { username: fakeIng.userId, pin: 'x' }),
        409,
        'loginDuplicate',
      );
      expect(await storedUsername(harness.server.app, second.id)).toBe(otherCredentials.username);
      await created(harness, bob.cookie);
      const listed = (await (await harness.call('GET', '/api/bank-logins', alice.cookie)).json()) as { logins: LoginBody[] };
      expect(listed.logins.map((login) => login.id)).toEqual([first.id, second.id]);
    });
  });

  test('a user deleted while creating a login gets 401 signInRequired', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const create = spyOn(harness.server.app.bankLogins, 'create').mockResolvedValueOnce({ kind: 'notFound' });
      try {
        await expectFailure(await harness.call('POST', '/api/bank-logins', cookie, newLogin), 401, 'signInRequired');
      } finally {
        create.mockRestore();
      }
      expect(await loginCount(harness)).toBe(0);
    });
  });

  test('rename trims the label and refuses a bad one', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const path = `/api/bank-logins/${login.id}`;
      const renamed = await harness.call('PATCH', path, cookie, { label: ' Joint account ' });
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toEqual({ ...login, label: 'Joint account' });
      for (const label of ['', 'a'.repeat(101), 'a\nb', undefined, 3])
        await expectFailure(await harness.call('PATCH', path, cookie, { label }), 400, 'labelInvalid');
      await expectFailure(await harness.call('PATCH', path, cookie, { label: 'x', pin: fakeIng.pin }), 400, 'invalidRequest');
      expect((await loginOf(harness, login.id, cookie)).label).toBe('Joint account');
    });
  });

  test('replacing the credentials stores them, clears the auth halt and refuses bad ones', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const path = `/api/bank-logins/${login.id}/credentials`;
      await harness.server.sql`update bank_logins set auth_halted = true where id = ${login.id}`;
      for (const body of [{ username: fakeIng.userId, pin: '' }, { username: '', pin: fakeIng.pin }, { pin: fakeIng.pin }])
        await expectFailure(await harness.call('PUT', path, cookie, body), 400, 'credentialsInvalid');
      await expectFailure(await harness.call('PUT', path, cookie, { ...otherCredentials, bank: 'ing' }), 400, 'invalidRequest');
      expect((await loginOf(harness, login.id, cookie)).authHalted).toBe(true);
      expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
      const replaced = await harness.call('PUT', path, cookie, otherCredentials);
      expect(`${replaced.status} ${await replaced.text()}`).toBe('204 ');
      expect(await storedUsername(harness.server.app, login.id)).toBe(otherCredentials.username);
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ authHalted: false, credentials: 'stored' });
    });
  });

  test('delete removes the login with its accounts', async () => {
    await withHarness(async (harness) => {
      const { user, cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      await trackedAccount(harness, login.id, user.id);
      const deleted = await harness.call('DELETE', `/api/bank-logins/${login.id}`, cookie);
      expect(`${deleted.status} ${await deleted.text()}`).toBe('204 ');
      await expectFailure(await harness.call('GET', `/api/bank-logins/${login.id}`, cookie), 404, 'notFound');
      expect(await (await harness.call('GET', '/api/bank-logins', cookie)).json()).toEqual({ logins: [] });
      expect(await harness.server.sql`select count(*)::int as n from accounts`).toEqual([{ n: 0 }]);
      expect(await loginCount(harness)).toBe(0);
    });
  });

  test("tracking a detached joint account from the co-owner's login re-attaches it like a track", async () => {
    await withHarness(async (harness) => {
      const alice = await signedInUser(harness, 'alice');
      const bob = await signedInUser(harness, 'bob');
      const alices = await created(harness, alice.cookie);
      const accountId = await trackedAccount(harness, alices.id, alice.user.id);
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.user.id}, 'owner')`;
      await harness.server.sql`
        insert into sync_runs (account_id, started_at, window_from, window_to) values (${accountId}, now(), '2026-02-01', '2026-02-28')`;
      const detached = await harness.call('DELETE', `/api/accounts/${accountId}`, alice.cookie);
      expect(`${detached.status} ${await detached.text()}`).toBe('204 ');
      const bobs = await created(harness, bob.cookie);
      await harness.server.app.loginRuns.replaceListing(
        bobs.id,
        [
          {
            labels: {},
            entryKind: 'account',
            iban: fakeIng.iban,
            depotNumber: null,
            currency: 'EUR',
            bankKind: 'checking',
            supported: true,
          },
        ],
        fakeNow(),
      );
      const tracked = await harness.call('POST', `/api/bank-logins/${bobs.id}/accounts`, bob.cookie, {
        iban: fakeIng.iban,
        displayName: 'Mine',
        kind: 'savings',
      });
      expect(`${tracked.status} ${await tracked.text()}`).toBe(`201 {"id":"${accountId}"}`);
      const login = await loginOf(harness, bobs.id, bob.cookie);
      expect(login.interrupted).toBe(false);
      expect(login.accounts.map((account) => [account.id, account.displayName, account.kind])).toEqual([
        [accountId, fakeIng.accountKey, null],
      ]);
      await expectFailure(
        await harness.call('POST', `/api/bank-logins/${bobs.id}/accounts`, bob.cookie, { iban: fakeIng.iban, displayName: 'Again' }),
        409,
        'alreadyTracked',
      );
    });
  });

  test('while a run is in progress every change answers runInProgress and the credentials stay unchanged', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const gate = gatedExchange();
      harness.bank.use(gate.exchange);
      const base = `/api/bank-logins/${login.id}`;
      try {
        const started = await harness.call('POST', `${base}/listing`, cookie);
        expect(started.status).toBe(202);
        expect(((await started.json()) as LoginBody).run).toEqual({ kind: 'listing', startedAt: now });
        const running = await runStartRecorded(harness, login.id, cookie);
        expect(running.run).toEqual({ kind: 'listing', startedAt: now });
        expect(running.interrupted).toBe(false);
        expect(await journalOpened(harness, login.id)).toBe(true);
        expect(running.lastRun).toEqual({ kind: 'listing', startedAt: now, finishedAt: null, result: null, reason: null });
        for (const [method, suffix, body] of [
          ['PUT', '/credentials', otherCredentials],
          ['DELETE', '', undefined],
          ['POST', '/listing', undefined],
          ['POST', '/sync', undefined],
          ['POST', '/recover', undefined],
          ['POST', '/web-sign-in', undefined],
        ] as const)
          await expectFailure(await harness.call(method, `${base}${suffix}`, cookie, body), 409, 'runInProgress');
        expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
        expect(harness.server.app.runner.running(login.id)).toEqual({ kind: 'listing', startedAt: fakeNow() });
      } finally {
        gate.open();
      }
      expect((await settled(harness, login.id, cookie)).lastRun).toMatchObject({ result: 'failed', reason: 'transportFailed' });
      expect(harness.bank.built()).toBe(1);
      expect((await harness.call('PUT', `${base}/credentials`, cookie, otherCredentials)).status).toBe(204);
    });
  });

  test('a run that finishes while its login is read is shown as running or as finished, never as unfinished and idle', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const { app } = harness.server;
      const readState = app.bankLogins.state.bind(app.bankLogins);
      const readList = app.bankLogins.list.bind(app.bankLogins);
      const finishDuring = async <T>(read: () => Promise<T>, gate: Gate): Promise<T> => {
        const value = await read();
        gate.open();
        await app.runner.settle(10_000);
        return value;
      };
      const first = gatedExchange();
      harness.bank.use(first.exchange);
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie)).status).toBe(202);
      await runStartRecorded(harness, login.id, cookie);
      let reads = 0;
      const state = spyOn(app.bankLogins, 'state').mockImplementation((userId, id) => {
        reads += 1;
        return reads === 1 ? finishDuring(() => readState(userId, id), first) : readState(userId, id);
      });
      try {
        const read = await loginOf(harness, login.id, cookie);
        expect(reads).toBe(1);
        expect(read.run).toEqual({ kind: 'listing', startedAt: now });
        expect(read.lastRun).toMatchObject({ finishedAt: null, result: null });
      } finally {
        state.mockRestore();
        first.open();
      }
      const second = gatedExchange();
      harness.bank.use(second.exchange);
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie)).status).toBe(202);
      await runStartRecorded(harness, login.id, cookie);
      const list = spyOn(app.bankLogins, 'list').mockImplementationOnce((userId) => finishDuring(() => readList(userId), second));
      try {
        const listed = (await (await harness.call('GET', '/api/bank-logins', cookie)).json()) as { logins: LoginBody[] };
        expect(listed.logins.map((entry) => [entry.run, entry.lastRun?.result])).toEqual([[null, 'failed']]);
      } finally {
        list.mockRestore();
        second.open();
      }
    });
  });

  test('while credentials are being saved no run starts and no other change runs', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const { app } = harness.server;
      const base = `/api/bank-logins/${login.id}`;
      const save = app.bankCredentials.save.bind(app.bankCredentials);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const held = spyOn(app.bankCredentials, 'save').mockImplementationOnce(async (id, credentials, at) => {
        entered.resolve();
        await release.promise;
        return save(id, credentials, at);
      });
      try {
        const saving = harness.call('PUT', `${base}/credentials`, cookie, otherCredentials);
        await entered.promise;
        for (const [method, suffix, body] of [
          ['POST', '/sync', undefined],
          ['POST', '/listing', undefined],
          ['PUT', '/credentials', newCredentials],
          ['DELETE', '', undefined],
          ['POST', '/recover', undefined],
          ['POST', '/web-sign-in', undefined],
        ] as const)
          await expectFailure(await harness.call(method, `${base}${suffix}`, cookie, body), 409, 'runInProgress');
        expect(app.runner.running(login.id)).toBeUndefined();
        release.resolve();
        const saved = await saving;
        expect(`${saved.status} ${await saved.text()}`).toBe('204 ');
      } finally {
        release.resolve();
        held.mockRestore();
      }
      expect(await storedUsername(app, login.id)).toBe(otherCredentials.username);
      expect(harness.bank.built()).toBe(0);
      expect((await harness.call('POST', `${base}/sync`, cookie)).status).toBe(202);
    });
  });

  test('an uppercase login id answers 404 and cannot start a second run', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const upper = login.id.toUpperCase();
      for (const [method, suffix, body] of loginRoutes)
        await expectFailure(await harness.call(method, `/api/bank-logins/${upper}${suffix}`, cookie, body), 404, 'notFound');
      const gate = gatedExchange();
      harness.bank.use(gate.exchange);
      try {
        expect((await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie)).status).toBe(202);
        for (const suffix of ['/listing', '/sync'])
          await expectFailure(await harness.call('POST', `/api/bank-logins/${upper}${suffix}`, cookie), 404, 'notFound');
        expect(harness.server.app.runner.running(upper)).toBeUndefined();
        expect(harness.server.app.runner.running(login.id)).toEqual({ kind: 'listing', startedAt: fakeNow() });
      } finally {
        gate.open();
      }
      await settled(harness, login.id, cookie);
      expect(harness.bank.built()).toBe(1);
      expect((await loginOf(harness, login.id, cookie)).label).toBe(newLogin.label);
    });
  });

  test('another user, an admin, a missing and a malformed id get 404 on every login route and change nothing', async () => {
    await withHarness(async (harness) => {
      const alice = await signedInUser(harness, 'alice');
      const bob = await signedInUser(harness, 'bob');
      const root = await signedInUser(harness, 'root', true);
      const { id } = await created(harness, alice.cookie);
      await presetWebSignIn(harness, id);
      const login = await loginOf(harness, id, alice.cookie);
      const preset = await webSignInRow(harness, id);
      expect(preset).toEqual([{ confirmed: earlier, halted: true }]);
      const attempts: readonly (readonly [string, string])[] = [
        [bob.cookie, login.id],
        [root.cookie, login.id],
        [alice.cookie, missing],
        [alice.cookie, 'not-a-uuid'],
      ];
      const answers: string[] = [];
      for (const [cookie, id] of attempts) {
        for (const [method, suffix, body] of loginRoutes) {
          const response = await harness.call(method, `/api/bank-logins/${id}${suffix}`, cookie, body);
          answers.push(`${method} ${suffix} ${response.status} ${await response.text()}`);
        }
      }
      expect(answers).toEqual(
        attempts.flatMap(() => loginRoutes.map(([method, suffix]) => `${method} ${suffix} 404 {"error":"notFound"}`)),
      );
      for (const cookie of [bob.cookie, root.cookie])
        expect(await (await harness.call('GET', '/api/bank-logins', cookie)).json()).toEqual({ logins: [] });
      expect(await loginOf(harness, login.id, alice.cookie)).toEqual(login);
      expect(await webSignInRow(harness, login.id)).toEqual(preset);
      expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
      expect(harness.server.app.runner.running(login.id)).toBeUndefined();
      expect(harness.bank.built()).toBe(0);
    });
  });

  test('a login of another bank code is left out of the list and answers 404 on every login route', async () => {
    await withHarness(async (harness) => {
      const { user, cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const otherId = crypto.randomUUID();
      await harness.server.sql`
        insert into bank_logins (id, login_key, bank_code, label, user_id, auth_halted, updated_at)
        values (${otherId}, ${otherId}, '12345678', 'Other bank', ${user.id}, true, now())`;
      expect(await (await harness.call('GET', '/api/bank-logins', cookie)).json()).toEqual({ logins: [login] });
      const answers: string[] = [];
      for (const [method, suffix, body] of loginRoutes) {
        const response = await harness.call(method, `/api/bank-logins/${otherId}${suffix}`, cookie, body);
        answers.push(`${method} ${suffix} ${response.status} ${await response.text()}`);
      }
      expect(answers).toEqual(loginRoutes.map(([method, suffix]) => `${method} ${suffix} 404 {"error":"notFound"}`));
      expect(await harness.server.sql`select label, credentials_ciphertext is null as bare from bank_logins where id = ${otherId}`).toEqual(
        [{ label: 'Other bank', bare: true }],
      );
      expect(await webSignInRow(harness, otherId)).toEqual([{ confirmed: null, halted: true }]);
      expect(harness.server.app.runner.running(otherId)).toBeUndefined();
      expect(harness.bank.built()).toBe(0);
    });
  });

  test('every write checks the Origin and the JSON content type before anything else', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const routes: readonly (readonly [Method, string, unknown])[] = [
        ['POST', '/api/bank-logins', newLogin],
        ...writeRoutes.map(([method, suffix, body]) => [method, `/api/bank-logins/${login.id}${suffix}`, body] as const),
      ];
      const answers: string[] = [];
      for (const [method, path, body] of routes) {
        const send = (headers: Record<string, string>) =>
          harness.raw(path, { method, headers: { cookie, ...headers }, body: JSON.stringify(body ?? {}) });
        const foreign = await send({ origin: 'http://evil.test', 'content-type': 'application/json' });
        const plain = await send({ origin: harness.server.origin, 'content-type': 'text/plain' });
        answers.push(`${method} ${foreign.status} ${await foreign.text()} ${plain.status} ${await plain.text()}`);
      }
      expect(answers).toEqual(routes.map(([method]) => `${method} 403 {"error":"originRejected"} 400 {"error":"invalidRequest"}`));
      expect(await loginCount(harness)).toBe(1);
      expect(await loginOf(harness, login.id, cookie)).toEqual(login);
      expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
      expect(harness.bank.built()).toBe(0);
    });
  });

  test('a held sync lock refuses credentials, delete, recovery and Done with syncRunning', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const base = `/api/bank-logins/${login.id}`;
      await presetWebSignIn(harness, login.id);
      await withHeldLock(harness.server.sql, `finance-tracker-login:${login.id}`, async () => {
        await expectFailure(await harness.call('PUT', `${base}/credentials`, cookie, otherCredentials), 409, 'syncRunning');
        await expectFailure(await harness.call('DELETE', base, cookie), 409, 'syncRunning');
        await expectFailure(await harness.call('POST', `${base}/recover`, cookie), 409, 'syncRunning');
        await expectFailure(await harness.call('POST', `${base}/web-sign-in`, cookie), 409, 'syncRunning');
      });
      expect(await webSignInRow(harness, login.id)).toEqual([{ confirmed: earlier, halted: true }]);
      expect((await loginOf(harness, login.id, cookie)).webSignIn?.confirmedAt).toBe(earlier.toISOString());
      expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
      expect(await loginCount(harness)).toBe(1);
    });
  });

  test('Done restarts the web sign-in timer and lifts the halt, and the next sync uses the stored login', async () => {
    await withHarness(async (harness) => {
      const { user, cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      const accountId = await trackedAccount(harness, login.id, user.id);
      await harness.server.sql`update bank_logins set auth_halted = true, web_sign_in_confirmed_at = null where id = ${login.id}`;
      const halted = await loginOf(harness, login.id, cookie);
      expect(halted).toMatchObject({ authHalted: true, webSignIn: { confirmedAt: null, dueAt: null, status: 'unknown' } });
      const done = await harness.call('POST', `/api/bank-logins/${login.id}/web-sign-in`, cookie);
      expect(done.status).toBe(200);
      const confirmed = { ...halted, authHalted: false, webSignIn: { confirmedAt: now, dueAt, status: 'ok' } };
      expect(await done.json()).toEqual(confirmed);
      expect(await loginOf(harness, login.id, cookie)).toEqual(confirmed);
      expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
      expect(harness.bank.built()).toBe(0);
      const wires: string[] = [];
      const bank = fakeIngBank('initial', 'mt940', { accountKey: fakeIng.accountKey, ...syncedWindow });
      harness.bank.use((url, wire) => {
        wires.push(wire);
        return bank.exchange(url, wire);
      });
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/sync`, cookie)).status).toBe(202);
      const synced = await settled(harness, login.id, cookie);
      expect(synced.lastRun).toMatchObject({ kind: 'sync', result: 'complete', reason: null });
      expect(synced.accounts).toMatchObject([{ id: accountId, lastResult: 'complete' }]);
      expect(synced).toMatchObject({ authHalted: false, credentials: 'stored', webSignIn: confirmed.webSignIn });
      expect(wires.length).toBeGreaterThan(0);
      expect(wires.every((wire) => wire.includes(fakeIng.userId))).toBe(true);
      expect(harness.bank.built()).toBe(1);
    });
  });

  test('Done on a login that is not halted only restarts the timer', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      await harness.server.sql`update bank_logins set web_sign_in_confirmed_at = '2025-10-01T00:00:00Z' where id = ${login.id}`;
      expect((await loginOf(harness, login.id, cookie)).webSignIn?.status).toBe('overdue');
      const done = await harness.call('POST', `/api/bank-logins/${login.id}/web-sign-in`, cookie);
      expect(done.status).toBe(200);
      expect(await done.json()).toEqual({ ...login, webSignIn: { confirmedAt: now, dueAt, status: 'ok' } });
      expect(await storedUsername(harness.server.app, login.id)).toBe(fakeIng.userId);
      expect(harness.bank.built()).toBe(0);
    });
  });

  test('recover closes an interrupted run and halts the login until Done or a credential save', async () => {
    await withHarness(async (harness) => {
      const { user, cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      await trackedAccount(harness, login.id, user.id);
      await harness.server.sql`update bank_logins set run_started_at = now() where id = ${login.id}`;
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ interrupted: true, authHalted: false });
      const base = `/api/bank-logins/${login.id}`;
      const recovered = await harness.call('POST', `${base}/recover`, cookie);
      expect(`${recovered.status} ${await recovered.text()}`).toBe('200 {"result":"recovered"}');
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ interrupted: false, authHalted: true });
      const again = await harness.call('POST', `${base}/recover`, cookie);
      expect(`${again.status} ${await again.text()}`).toBe('200 {"result":"notNeeded"}');
      expect((await harness.call('PUT', `${base}/credentials`, cookie, otherCredentials)).status).toBe(204);
      expect((await loginOf(harness, login.id, cookie)).authHalted).toBe(false);
      expect(harness.bank.built()).toBe(0);
    });
  });

  test('a recovery that cannot close the run answers recoveryFailed every time and leaves the run interrupted', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      await harness.server.sql`
        insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
        values ('foreign-bank-account', '12345678', ${fakeIng.iban}, 'EUR', ${login.id}, now())`;
      await harness.server.sql`update bank_logins set run_started_at = now() where id = ${login.id}`;
      for (let attempt = 0; attempt < 2; attempt += 1)
        await expectFailure(await harness.call('POST', `/api/bank-logins/${login.id}/recover`, cookie), 500, 'recoveryFailed');
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ interrupted: true, authHalted: false });
      expect(harness.bank.built()).toBe(0);
    });
  });

  test('a started run that never finished and is not running is shown as is, not as running', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedInUser(harness, 'alice');
      const login = await created(harness, cookie);
      await harness.server.sql`
        update bank_logins set last_run_kind = 'sync', last_run_started_at = ${now}, last_run_finished_at = null,
          last_run_result = null, last_run_reason = null where id = ${login.id}`;
      const unfinished = { kind: 'sync', startedAt: now, finishedAt: null, result: null, reason: null };
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ run: null, interrupted: false, lastRun: unfinished });
      await harness.server.sql`update bank_logins set run_started_at = now() where id = ${login.id}`;
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ run: null, interrupted: true, lastRun: unfinished });
      const listed = (await (await harness.call('GET', '/api/bank-logins', cookie)).json()) as { logins: LoginBody[] };
      expect(listed.logins.map((entry) => entry.run)).toEqual([null]);
    });
  });

  test('a run of a login without a product ID records bankAccessUnconfigured', async () => {
    const lines: string[] = [];
    await withServer(
      async (server) => {
        await seedUser(server.app, 'alice');
        const cookie = sessionCookieOf(await server.post('/api/auth/login', { username: 'alice', password }));
        const response = await server.post('/api/bank-logins', newLogin, cookie);
        const { id } = (await response.json()) as LoginBody;
        expect((await server.post(`/api/bank-logins/${id}/sync`, {}, cookie)).status).toBe(202);
        await server.app.runner.settle(10_000);
        expect(((await (await server.get(`/api/bank-logins/${id}`, cookie)).json()) as LoginBody).lastRun).toMatchObject({
          result: 'bankAccessUnconfigured',
          reason: null,
        });
        for (const canary of credentialCanaries) {
          expect(server.texts.filter((text) => text.includes(canary))).toEqual([]);
          expect(lines.filter((line) => line.includes(canary))).toEqual([]);
        }
      },
      {
        clock: fakeNow,
        accessLog: (line) => {
          lines.push(line);
        },
      },
    );
  });
});
