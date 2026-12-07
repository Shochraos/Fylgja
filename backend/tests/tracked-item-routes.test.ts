import { describe, expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { hashPassword } from '../src/auth/password-hashing';
import { accountDay } from '../src/banking/fints/checks';
import { fakeDepot, fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow } from '../src/banking/fints/fake-ing-bank';
import type { ListedEntry } from '../src/banking/listed-entry';
import { syncWindow } from '../src/banking/sync-window';
import { createTrackedAccountRoutes, createTrackedDepotRoutes } from '../src/http/tracked-item-routes';
import { PostgresScheduledLogins } from '../src/storage/postgres-scheduled-logins';
import { ScheduledSync } from '../src/sync-jobs/scheduled-sync';
import { routeKeys, servedRoutes, withOfflineContext } from './fixtures/api-routes';
import { type ApiServer, sessionCookieOf, withServer } from './fixtures/api-server';
import { rowCounts, withHeldLock } from './fixtures/held-data';
import { databaseAvailable } from './fixtures/test-database';

const password = 'a long enough passphrase';
const newLogin = { bank: 'ing', label: 'Giro login', username: fakeIng.userId, pin: fakeIng.pin };
const credentialCanaries = [fakeIng.pin, fakeIng.userId];
const listedAt = fakeNow();
const missing = '00000000-0000-4000-8000-000000000000';
const otherIban = 'DE89370400440532013000';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface Harness {
  readonly server: ApiServer;
  readonly use: (exchange: FinTSTransport) => void;
  readonly call: (method: Method, path: string, cookie: string, body?: unknown) => Promise<Response>;
}

interface Item {
  readonly kind: string;
  readonly id: string;
  readonly [key: string]: unknown;
}

function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const lines: string[] = [];
  const bodies: string[] = [];
  let current: FinTSTransport = () => Promise.reject(new Error('offline'));
  return withServer(
    async (server) => {
      const call = async (method: Method, path: string, cookie: string, body?: unknown): Promise<Response> => {
        const headers: Record<string, string> = { cookie };
        if (method !== 'GET') {
          headers.origin = server.origin;
          headers['content-type'] = 'application/json';
        }
        const response = await fetch(`${server.base}${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        bodies.push(await response.clone().text());
        return response;
      };
      await run({ server, use: (exchange) => (current = exchange), call });
      expect(bodies.length).toBeGreaterThan(0);
      expect(lines.length).toBeGreaterThan(0);
      for (const canary of credentialCanaries) {
        expect(bodies.filter((body) => body.includes(canary))).toEqual([]);
        expect(lines.filter((line) => line.includes(canary))).toEqual([]);
      }
    },
    {
      clock: fakeNow,
      bankTransport: () => (url, wire) => current(url, wire),
      config: { productId: fakeIng.productId },
      accessLog: (line) => {
        lines.push(line);
      },
    },
  );
}

async function signedIn(harness: Harness, username: string, isAdmin = false): Promise<{ userId: string; cookie: string }> {
  const user = await harness.server.app.users.create(
    { username, displayName: username, passwordHash: await hashPassword(password), isAdmin },
    fakeNow(),
  );
  if (user === 'usernameTaken') throw new Error('taken');
  const response = await harness.server.post('/api/auth/login', { username, password });
  expect(response.status).toBe(200);
  return { userId: user.id, cookie: sessionCookieOf(response) };
}

async function createdLogin(harness: Harness, cookie: string, username = fakeIng.userId): Promise<string> {
  const response = await harness.call('POST', '/api/bank-logins', cookie, { ...newLogin, username });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

function account(iban: string, overrides: Partial<ListedEntry<unknown>> = {}): ListedEntry<unknown> {
  return {
    labels: {},
    entryKind: 'account',
    iban,
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'checking',
    supported: true,
    ...overrides,
  };
}

function depot(depotNumber: string, overrides: Partial<ListedEntry<unknown>> = {}): ListedEntry<unknown> {
  return { labels: {}, entryKind: 'depot', iban: null, depotNumber, currency: 'EUR', bankKind: 'depot', supported: true, ...overrides };
}

const seededListing = [
  account(fakeIng.iban),
  account(fakeExtraAccounts.listed.iban, { bankKind: null }),
  account(fakeExtraAccounts.discovered.iban, { supported: false }),
  depot(fakeDepot.depotNumber),
];

async function listedLogin(harness: Harness, cookie: string, entries = seededListing, username = fakeIng.userId): Promise<string> {
  const id = await createdLogin(harness, cookie, username);
  await harness.server.app.loginRuns.replaceListing(id, entries, listedAt);
  return id;
}

async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(`${response.status} ${await response.text()}`).toBe(`${status} {"error":"${reason}"}`);
}

async function trackedId(response: Response): Promise<string> {
  const text = await response.text();
  expect(`${response.status} ${text.replace(/[0-9a-f-]{36}/, 'ID')}`).toBe('201 {"id":"ID"}');
  return (JSON.parse(text) as { id: string }).id;
}

async function items(harness: Harness, cookie: string): Promise<readonly Item[]> {
  const response = await harness.call('GET', '/api/accounts', cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: Item[] }).items;
}

async function settled(harness: Harness, loginId: string, cookie: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const response = await harness.call('GET', `/api/bank-logins/${loginId}`, cookie);
    const login = (await response.json()) as { run: unknown };
    if (login.run === null) return login as Record<string, unknown>;
    await Bun.sleep(20);
  }
  throw new Error('the run did not finish');
}

function scheduledSync(harness: Harness): ScheduledSync {
  const { app } = harness.server;
  return new ScheduledSync({
    runner: app.runner,
    logins: new PostgresScheduledLogins(app.db),
    sync: { enabled: true, time: { hour: 6, minute: 0 } },
    clock: fakeNow,
    timer: { set: () => () => {} },
    log: () => {},
  });
}

async function lockWaiters(harness: Harness, expected: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row]: { n: number }[] = await harness.server.sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= expected) return;
    await Bun.sleep(25);
  }
  throw new Error('no request waited for a lock');
}

async function historyOf(harness: Harness, accountId: string): Promise<unknown> {
  const [row]: unknown[] = await harness.server.sql`
    select (select login_id from accounts where id = ${accountId}) as login_id,
      (select count(*)::int from sync_runs where account_id = ${accountId}) as sync_runs,
      (select count(*)::int from sync_state where account_id = ${accountId}) as sync_state,
      (select count(*)::int from bookings where account_id = ${accountId}) as bookings,
      (select count(*)::int from balance_snapshots where account_id = ${accountId}) as balance_snapshots`;
  return row;
}

test('serves the tracked item routes beside the read routes', async () => {
  const [accountRoutes, depotRoutes] = await withOfflineContext((context) => [
    routeKeys(createTrackedAccountRoutes(context)),
    routeKeys(createTrackedDepotRoutes(context)),
  ]);
  expect(accountRoutes).toEqual(['PATCH /:id', 'DELETE /:id']);
  expect(depotRoutes).toEqual(['PATCH /:id', 'DELETE /:id']);
  const served = await servedRoutes();
  for (const route of [
    'PATCH /api/accounts/:id',
    'DELETE /api/accounts/:id',
    'PATCH /api/depots/:id',
    'DELETE /api/depots/:id',
    'GET /api/accounts',
    'GET /api/accounts/:id/bookings',
    'GET /api/depots/:id/latest',
    'GET /api/bank-logins/:id/listing',
    'POST /api/bank-logins/:id/accounts',
    'POST /api/bank-logins/:id/depots',
  ])
    expect(served).toContain(route);
});

describe.skipIf(!databaseAvailable)('tracked item routes', () => {
  test('list, track, sync from 90 days back and read the bookings of the tracked account', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedIn(harness, 'alice');
      const loginId = await createdLogin(harness, cookie);
      const before = await harness.call('GET', `/api/bank-logins/${loginId}/listing`, cookie);
      expect(`${before.status} ${await before.text()}`).toBe('200 {"listedAt":null,"entries":[]}');

      harness.use(fakeIngBank('several-accounts').exchange);
      expect((await harness.call('POST', `/api/bank-logins/${loginId}/listing`, cookie)).status).toBe(202);
      expect(await settled(harness, loginId, cookie)).toMatchObject({ lastRun: { kind: 'listing', result: 'complete' } });
      const listed = await harness.call('GET', `/api/bank-logins/${loginId}/listing`, cookie);
      expect(listed.status).toBe(200);
      const listing = (await listed.json()) as { listedAt: string; entries: Record<string, unknown>[] };
      expect(listing.listedAt).toBe(fakeNow().toISOString());
      const giro = listing.entries.find((entry) => entry.iban === fakeIng.iban);
      expect(giro).toEqual({
        position: expect.any(Number),
        entryKind: 'account',
        iban: fakeIng.iban,
        depotNumber: null,
        currency: 'EUR',
        bankKind: 'checking',
        supported: true,
        tracked: false,
      });
      expect(listing.entries.filter((entry) => entry.entryKind === 'depot').map((entry) => entry.depotNumber)).toEqual([
        fakeDepot.depotNumber,
      ]);

      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, { iban: fakeIng.iban, displayName: ' Daily ' }),
      );
      const relisted = (await (await harness.call('GET', `/api/bank-logins/${loginId}/listing`, cookie)).json()) as typeof listing;
      expect(relisted.entries.filter((entry) => entry.tracked).map((entry) => entry.iban)).toEqual([fakeIng.iban]);
      expect(await items(harness, cookie)).toEqual([
        {
          kind: 'account',
          id: accountId,
          role: 'owner',
          bankCode: '50010517',
          iban: fakeIng.iban,
          currency: 'EUR',
          displayName: 'Daily',
          accountKind: 'checking',
          loginId,
          synced: true,
          sharedBy: null,
          balance: null,
          through: null,
          lastRun: null,
        },
      ]);

      const [row]: { account_key: string }[] = await harness.server.sql`select account_key from accounts where id = ${accountId}`;
      const window = syncWindow(null, accountDay(fakeNow()));
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: row?.account_key ?? '', ...window }).exchange);
      expect((await harness.call('POST', `/api/bank-logins/${loginId}/sync`, cookie)).status).toBe(202);
      expect(await settled(harness, loginId, cookie)).toMatchObject({
        lastRun: { kind: 'sync', result: 'complete' },
        accounts: [{ id: accountId, displayName: 'Daily', kind: 'checking', through: window.to, lastResult: 'complete' }],
      });
      const runs = (await (await harness.call('GET', `/api/accounts/${accountId}/runs`, cookie)).json()) as {
        runs: { windowFrom: string; windowTo: string }[];
      };
      expect(runs.runs.map((run) => [run.windowFrom, run.windowTo])).toEqual([[window.from, window.to]]);
      const bookings = await harness.call('GET', `/api/accounts/${accountId}/bookings?from=${window.from}`, cookie);
      expect(bookings.status).toBe(200);
      expect(((await bookings.json()) as { bookings: unknown[] }).bookings.length).toBeGreaterThan(0);
    });
  });

  test('tracking refuses with fixed reasons and never echoes the input', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedIn(harness, 'alice');
      const loginId = await listedLogin(harness, cookie);
      const accounts = `/api/bank-logins/${loginId}/accounts`;
      const depots = `/api/bank-logins/${loginId}/depots`;
      const attempts: readonly (readonly [string, unknown, string])[] = [
        [accounts, { iban: otherIban, displayName: 'x' }, '400 notInListing'],
        [accounts, { iban: fakeIng.pin, displayName: 'x' }, '400 notInListing'],
        [accounts, { iban: 42, displayName: 'x' }, '400 notInListing'],
        [accounts, { displayName: 'x' }, '400 notInListing'],
        [accounts, { iban: fakeDepot.depotNumber, displayName: 'x' }, '400 notInListing'],
        [depots, { depotNumber: '0000000042', displayName: 'x' }, '400 notInListing'],
        [depots, { depotNumber: fakeIng.iban, displayName: 'x' }, '400 notInListing'],
        [depots, { depotNumber: 45, displayName: 'x' }, '400 notInListing'],
        [accounts, { iban: fakeExtraAccounts.discovered.iban, displayName: 'x', kind: 'checking' }, '400 entryUnsupported'],
        [accounts, { iban: fakeExtraAccounts.listed.iban, displayName: 'x' }, '400 kindRequired'],
        [accounts, { iban: fakeIng.iban, displayName: 'x', kind: 'loan' }, '400 kindInvalid'],
        [accounts, { iban: fakeIng.iban, displayName: 'x', kind: fakeIng.pin }, '400 kindInvalid'],
        [accounts, { iban: fakeIng.iban, displayName: 'x', kind: null }, '400 kindInvalid'],
        [accounts, { iban: fakeIng.iban, displayName: `${fakeIng.pin}\nx` }, '400 displayNameInvalid'],
        [accounts, { iban: fakeIng.iban, displayName: 'a'.repeat(101) }, '400 displayNameInvalid'],
        [accounts, { iban: fakeIng.iban }, '400 displayNameInvalid'],
        [depots, { depotNumber: fakeDepot.depotNumber, displayName: '' }, '400 displayNameInvalid'],
        [accounts, { iban: fakeIng.iban, displayName: 'x', pin: fakeIng.pin }, '400 invalidRequest'],
        [depots, { depotNumber: fakeDepot.depotNumber, displayName: 'x', kind: 'checking' }, '400 invalidRequest'],
      ];
      const answers: string[] = [];
      for (const [path, body] of attempts) {
        const response = await harness.call('POST', path, cookie, body);
        answers.push(`${response.status} ${(JSON.parse(await response.text()) as { error: string }).error}`);
      }
      expect(answers).toEqual(attempts.map(([, , answer]) => answer));
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 0, depots: 0 });
      await trackedId(
        await harness.call('POST', accounts, cookie, { iban: fakeExtraAccounts.listed.iban, displayName: 'x', kind: 'savings' }),
      );
      await trackedId(await harness.call('POST', depots, cookie, { depotNumber: '45', displayName: 'Depot' }));
      await expectFailure(
        await harness.call('POST', depots, cookie, { depotNumber: fakeDepot.depotNumber, displayName: 'y' }),
        409,
        'alreadyTracked',
      );
    });
  });

  test('the eleventh account of a login is refused, and one user tracks an IBAN once while another user may track it too', async () => {
    await withHarness(async (harness) => {
      const alice = await signedIn(harness, 'alice');
      const bob = await signedIn(harness, 'bob');
      const ibans = Array.from({ length: 11 }, (_, index) => `DE00500105170000${String(index).padStart(6, '0')}`);
      const crowded = await listedLogin(
        harness,
        alice.cookie,
        ibans.map((iban) => account(iban)),
      );
      for (const iban of ibans.slice(0, 10))
        await trackedId(await harness.call('POST', `/api/bank-logins/${crowded}/accounts`, alice.cookie, { iban, displayName: iban }));
      await expectFailure(
        await harness.call('POST', `/api/bank-logins/${crowded}/accounts`, alice.cookie, { iban: ibans[10], displayName: 'x' }),
        409,
        'trackLimitReached',
      );
      const second = await listedLogin(harness, alice.cookie, [account(ibans[0] ?? '')], 'second-customer');
      await expectFailure(
        await harness.call('POST', `/api/bank-logins/${second}/accounts`, alice.cookie, { iban: ibans[0], displayName: 'x' }),
        409,
        'alreadyTracked',
      );
      const bobs = await listedLogin(harness, bob.cookie, [account(ibans[0] ?? '')]);
      await trackedId(await harness.call('POST', `/api/bank-logins/${bobs}/accounts`, bob.cookie, { iban: ibans[0], displayName: 'x' }));
      expect((await items(harness, bob.cookie)).map((item) => item.iban)).toEqual([ibans[0]]);
      await expectFailure(
        await harness.call('POST', `/api/bank-logins/${crowded}/accounts`, bob.cookie, { iban: ibans[10], displayName: 'x' }),
        404,
        'notFound',
      );
    });
  });

  test('rename and kind change answer 204 and show in the reads; bad values are refused', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedIn(harness, 'alice');
      const loginId = await listedLogin(harness, cookie);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, { iban: fakeIng.iban, displayName: 'Giro' }),
      );
      const depotId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/depots`, cookie, {
          depotNumber: fakeDepot.depotNumber,
          displayName: 'Depot',
        }),
      );
      const renamed = await harness.call('PATCH', `/api/accounts/${accountId}`, cookie, { displayName: ' Daily ', kind: 'savings' });
      expect(`${renamed.status} ${await renamed.text()}`).toBe('204 ');
      const depotRenamed = await harness.call('PATCH', `/api/depots/${depotId}`, cookie, { displayName: 'Shares' });
      expect(`${depotRenamed.status} ${await depotRenamed.text()}`).toBe('204 ');
      for (const [path, body, status, reason] of [
        [`/api/accounts/${accountId}`, { displayName: '' }, 400, 'displayNameInvalid'],
        [`/api/accounts/${accountId}`, { displayName: null }, 400, 'displayNameInvalid'],
        [`/api/accounts/${accountId}`, { displayName: `${fakeIng.pin}\u0007` }, 400, 'displayNameInvalid'],
        [`/api/accounts/${accountId}`, { kind: 'loan' }, 400, 'kindInvalid'],
        [`/api/accounts/${accountId}`, { kind: fakeIng.pin }, 400, 'kindInvalid'],
        [`/api/accounts/${accountId}`, { iban: otherIban }, 400, 'invalidRequest'],
        [`/api/depots/${depotId}`, { kind: 'checking' }, 400, 'invalidRequest'],
        [`/api/depots/${depotId}`, { displayName: 'a'.repeat(101) }, 400, 'displayNameInvalid'],
      ] as const)
        await expectFailure(await harness.call('PATCH', path, cookie, body), status, reason);
      expect(
        (await items(harness, cookie)).map(({ kind, displayName, accountKind, loginId: login }) => [kind, displayName, accountKind, login]),
      ).toEqual([
        ['account', 'Daily', 'savings', loginId],
        ['depot', 'Shares', undefined, loginId],
      ]);
      const login = await settled(harness, loginId, cookie);
      expect(login).toMatchObject({ accounts: [{ displayName: 'Daily', kind: 'savings' }], depots: [{ displayName: 'Shares' }] });
    });
  });

  test('tracking answers syncRunning at once while a live check holds the login row', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedIn(harness, 'alice');
      const loginId = await listedLogin(harness, cookie);
      await harness.server.sql.begin(async (tx) => {
        await tx`select id from bank_logins where id = ${loginId} for update`;
        const accounts = `/api/bank-logins/${loginId}/accounts`;
        const depots = `/api/bank-logins/${loginId}/depots`;
        await expectFailure(await harness.call('POST', accounts, cookie, { iban: fakeIng.iban, displayName: 'Giro' }), 409, 'syncRunning');
        await expectFailure(await harness.call('POST', depots, cookie, { depotNumber: '45', displayName: 'Depot' }), 409, 'syncRunning');
      });
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 0, depots: 0, account_access: 0, depot_access: 0 });
    });
  });

  test('a viewer, a stranger and an admin get 404 on every item write and change nothing', async () => {
    await withHarness(async (harness) => {
      const alice = await signedIn(harness, 'alice');
      const bob = await signedIn(harness, 'bob');
      const carol = await signedIn(harness, 'carol');
      const dave = await signedIn(harness, 'dave', true);
      const loginId = await listedLogin(harness, alice.cookie);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, alice.cookie, { iban: fakeIng.iban, displayName: 'Giro' }),
      );
      const depotId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/depots`, alice.cookie, { depotNumber: '45', displayName: 'Depot' }),
      );
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'viewer')`;
      await harness.server.sql`insert into depot_access (depot_id, user_id, role) values (${depotId}, ${bob.userId}, 'viewer')`;
      const writes: readonly (readonly [Method, string, unknown])[] = [
        ['PATCH', `/api/accounts/${accountId}`, { displayName: 'Mine' }],
        ['DELETE', `/api/accounts/${accountId}`, undefined],
        ['PATCH', `/api/depots/${depotId}`, { displayName: 'Mine' }],
        ['DELETE', `/api/depots/${depotId}`, undefined],
        ['PATCH', `/api/accounts/${missing}`, { displayName: 'Mine' }],
        ['DELETE', `/api/depots/${missing}`, undefined],
        ['DELETE', '/api/accounts/not-a-uuid', undefined],
      ];
      const answers: string[] = [];
      for (const cookie of [bob.cookie, carol.cookie, dave.cookie])
        for (const [method, path, body] of writes) {
          const response = await harness.call(method, path, cookie, body);
          answers.push(`${method} ${response.status} ${await response.text()}`);
        }
      expect(answers).toEqual([...writes, ...writes, ...writes].map(([method]) => `${method} 404 {"error":"notFound"}`));
      expect((await items(harness, bob.cookie)).map((item) => [item.role, item.displayName])).toEqual([
        ['viewer', 'Giro'],
        ['viewer', 'Depot'],
      ]);
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 1, depots: 1, account_access: 2, depot_access: 2 });
    });
  });

  test('an account without a login reads with loginId null and its last owner removes it', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedIn(harness, 'alice');
      const loginId = await listedLogin(harness, cookie);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, { iban: fakeIng.iban, displayName: 'Giro' }),
      );
      await harness.server.sql`update accounts set login_id = null where id = ${accountId}`;
      expect((await items(harness, cookie)).map((item) => [item.id, item.loginId])).toEqual([[accountId, null]]);
      const removed = await harness.call('DELETE', `/api/accounts/${accountId}`, cookie);
      expect(`${removed.status} ${await removed.text()}`).toBe('204 ');
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 0, account_access: 0 });
    });
  });

  test("the holder's DELETE detaches a joint account, a viewer's answers 404 and the co-owner's deletes it", async () => {
    await withHarness(async (harness) => {
      const alice = await signedIn(harness, 'alice');
      const bob = await signedIn(harness, 'bob');
      const carol = await signedIn(harness, 'carol');
      const loginId = await listedLogin(harness, alice.cookie);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, alice.cookie, { iban: fakeIng.iban, displayName: 'Giro' }),
      );
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'owner')`;
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${carol.userId}, 'viewer')`;
      const detached = await harness.call('DELETE', `/api/accounts/${accountId.toUpperCase()}`, alice.cookie);
      expect(`${detached.status} ${await detached.text()}`).toBe('204 ');
      expect(await harness.server.sql`select login_id from accounts where id = ${accountId}`).toEqual([{ login_id: null }]);
      await expectFailure(await harness.call('GET', `/api/accounts/${accountId}/bookings`, alice.cookie), 404, 'notFound');
      expect((await harness.call('GET', `/api/accounts/${accountId}/bookings`, bob.cookie)).status).toBe(200);
      await expectFailure(await harness.call('DELETE', `/api/accounts/${accountId}`, carol.cookie), 404, 'notFound');
      await expectFailure(await harness.call('DELETE', `/api/accounts/${accountId}`, alice.cookie), 404, 'notFound');
      const removed = await harness.call('DELETE', `/api/accounts/${accountId}`, bob.cookie);
      expect(`${removed.status} ${await removed.text()}`).toBe('204 ');
      expect(await rowCounts(harness.server.sql)).toMatchObject({ bank_logins: 1, accounts: 0, account_access: 0 });
    });
  });

  test('removing an account or a depot deletes its history; a run or a held sync lock refuses it', async () => {
    await withHarness(async (harness) => {
      const { cookie } = await signedIn(harness, 'alice');
      const loginId = await listedLogin(harness, cookie);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, { iban: fakeIng.iban, displayName: 'Giro' }),
      );
      const depotId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/depots`, cookie, { depotNumber: '45', displayName: 'Depot' }),
      );
      const [keys]: { account_key: string; login_key: string }[] = await harness.server.sql`
        select a.account_key, l.login_key from accounts a join bank_logins l on l.id = a.login_id where a.id = ${accountId}`;
      const window = syncWindow(null, accountDay(fakeNow()));
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: keys?.account_key ?? '', ...window }).exchange);
      expect((await harness.call('POST', `/api/bank-logins/${loginId}/sync`, cookie)).status).toBe(202);
      await settled(harness, loginId, cookie);
      expect(await rowCounts(harness.server.sql)).toMatchObject({
        accounts: 1,
        sync_runs: 1,
        balance_snapshots: 1,
        closing_balances: 1,
        sync_state: 1,
      });
      expect((await rowCounts(harness.server.sql)).bookings).toBeGreaterThan(0);

      const gate = Promise.withResolvers<void>();
      harness.use(async () => {
        await gate.promise;
        throw new Error('offline');
      });
      try {
        expect((await harness.call('POST', `/api/bank-logins/${loginId}/listing`, cookie)).status).toBe(202);
        await expectFailure(await harness.call('DELETE', `/api/accounts/${accountId}`, cookie), 409, 'runInProgress');
        await expectFailure(await harness.call('DELETE', `/api/depots/${depotId}`, cookie), 409, 'runInProgress');
        await expectFailure(
          await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, {
            iban: fakeExtraAccounts.listed.iban,
            displayName: 'x',
            kind: 'savings',
          }),
          409,
          'runInProgress',
        );
        await expectFailure(
          await harness.call('POST', `/api/bank-logins/${loginId}/depots`, cookie, { depotNumber: '46', displayName: 'x' }),
          409,
          'runInProgress',
        );
      } finally {
        gate.resolve();
      }
      await settled(harness, loginId, cookie);
      await withHeldLock(harness.server.sql, `finance-tracker-login:${keys?.login_key ?? ''}`, async () => {
        await expectFailure(await harness.call('DELETE', `/api/accounts/${accountId}`, cookie), 409, 'syncRunning');
        await expectFailure(await harness.call('DELETE', `/api/depots/${depotId}`, cookie), 409, 'syncRunning');
      });
      await withHeldLock(harness.server.sql, `finance-tracker:${keys?.account_key ?? ''}`, async () => {
        await expectFailure(await harness.call('DELETE', `/api/accounts/${accountId}`, cookie), 409, 'syncRunning');
      });
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 1, depots: 1 });

      const removed = await harness.call('DELETE', `/api/accounts/${accountId}`, cookie);
      expect(`${removed.status} ${await removed.text()}`).toBe('204 ');
      const depotRemoved = await harness.call('DELETE', `/api/depots/${depotId}`, cookie);
      expect(`${depotRemoved.status} ${await depotRemoved.text()}`).toBe('204 ');
      await expectFailure(await harness.call('GET', `/api/accounts/${accountId}/bookings`, cookie), 404, 'notFound');
      await expectFailure(await harness.call('GET', `/api/depots/${depotId}/latest`, cookie), 404, 'notFound');
      expect(await rowCounts(harness.server.sql)).toMatchObject({
        bank_logins: 1,
        accounts: 0,
        sync_runs: 0,
        bookings: 0,
        pending_bookings: 0,
        balance_snapshots: 0,
        closing_balances: 0,
        sync_state: 0,
        account_access: 0,
        depots: 0,
        depot_access: 0,
      });
      const listing = (await (await harness.call('GET', `/api/bank-logins/${loginId}/listing`, cookie)).json()) as {
        entries: { tracked: boolean }[];
      };
      expect(listing.entries.map((entry) => entry.tracked)).toEqual([false, false, false, false]);
    });
  });

  test("the holder's detach and a scheduled sync of the login serialize, and the run never reads the detached account", async () => {
    await withHarness(async (harness) => {
      const alice = await signedIn(harness, 'alice');
      const bob = await signedIn(harness, 'bob');
      const loginId = await listedLogin(harness, alice.cookie);
      const accounts = `/api/bank-logins/${loginId}/accounts`;
      const giro = await trackedId(await harness.call('POST', accounts, alice.cookie, { iban: fakeIng.iban, displayName: 'Giro' }));
      const joint = await trackedId(
        await harness.call('POST', accounts, alice.cookie, { iban: fakeExtraAccounts.listed.iban, displayName: 'Joint', kind: 'savings' }),
      );
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${joint}, ${bob.userId}, 'owner')`;
      const sync = scheduledSync(harness);
      const { runner } = harness.server.app;

      const gate = Promise.withResolvers<void>();
      harness.use(async () => {
        await gate.promise;
        throw new Error('offline');
      });
      const running = sync.runPass();
      try {
        for (let attempt = 0; attempt < 200 && runner.running(loginId) === undefined; attempt += 1) await Bun.sleep(5);
        expect(runner.running(loginId)?.kind).toBe('sync');
        await expectFailure(await harness.call('DELETE', `/api/accounts/${joint}`, alice.cookie), 409, 'runInProgress');
        expect(await harness.server.sql`select login_id from accounts where id = ${joint}`).toEqual([{ login_id: loginId }]);
      } finally {
        gate.resolve();
      }
      expect(await running).toEqual({ started: 1, skipped: 0 });
      await settled(harness, loginId, alice.cookie);
      const before = (await historyOf(harness, joint)) as Record<string, unknown>;

      const holder = await harness.server.sql.reserve();
      try {
        await holder`begin`;
        await holder`select id from accounts where id = ${joint} for update`;
        const detaching = harness.call('DELETE', `/api/accounts/${joint}`, alice.cookie);
        await lockWaiters(harness, 1);
        expect(await sync.runPass()).toEqual({ started: 0, skipped: 1 });
        expect(runner.running(loginId)).toBeUndefined();
        await holder`commit`;
        const detached = await detaching;
        expect(`${detached.status} ${await detached.text()}`).toBe('204 ');
      } finally {
        holder.release();
      }
      expect(await historyOf(harness, joint)).toEqual({ ...before, login_id: null });

      const [keys]: { account_key: string }[] = await harness.server.sql`select account_key from accounts where id = ${giro}`;
      const window = syncWindow(null, accountDay(fakeNow()));
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: keys?.account_key ?? '', ...window }).exchange);
      expect(await sync.runPass()).toEqual({ started: 1, skipped: 0 });
      expect(await settled(harness, loginId, alice.cookie)).toMatchObject({
        lastRun: { kind: 'sync', result: 'complete' },
        accounts: [{ id: giro, lastResult: 'complete' }],
      });
      expect(await historyOf(harness, joint)).toEqual({ ...before, login_id: null });
      expect((await historyOf(harness, giro)) as Record<string, number>).toMatchObject({ login_id: loginId, sync_state: 1 });
    });
  });
});
