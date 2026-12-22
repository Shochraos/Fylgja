import { describe, expect, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeDepot, fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { createTrackedAccountRoutes, createTrackedDepotRoutes } from '../../src/http/tracked-item-routes';
import { loadLoginStores } from '../../src/sync-jobs/login-stores';
import { routeKeys, servedRoutes, withOfflineContext } from '../fixtures/api-routes';
import {
  type BankHarness,
  createdLogin,
  expectFailure,
  listedAccount,
  listedDepot,
  listedLogin,
  loginOf,
  type Member,
  member,
  missingId,
  numbered,
  settled,
  trackedId,
  withBankHarness,
} from '../fixtures/bank-login-api';
import { rowCounts, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { databaseAvailable } from '../fixtures/test-database';

const ing = '50010517';
const giro = 'DE57500105170000000042';
const savings = 'DE30500105170000000043';
const otherIban = 'DE89370400440532013000';
const heldIban = 'DE02500105170000000000';

const seededListing = [
  listedAccount(fakeIng.iban),
  listedAccount(fakeExtraAccounts.listed.iban, { bankKind: null }),
  listedAccount(fakeExtraAccounts.discovered.iban, { supported: false }),
  listedDepot(fakeDepot.depotNumber),
];

const standardListing = [
  listedAccount(giro),
  listedAccount(savings, { bankKind: 'savings' }),
  listedAccount('DE03500105170000000044', { bankKind: null }),
  listedAccount('DE43500105170000000041', { supported: false }),
  listedAccount('DE73500105170000000046', { currency: null }),
  listedDepot('0000000045'),
  listedDepot('0000000047', { supported: false }),
];

interface Item {
  readonly kind: string;
  readonly id: string;
  readonly [key: string]: unknown;
}

interface ListingJson {
  readonly listedAt: string | null;
  readonly entries: readonly Record<string, unknown>[];
}

function track(harness: BankHarness, cookie: string, loginId: string, body: unknown): Promise<Response> {
  return harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, body);
}

function trackDepot(harness: BankHarness, cookie: string, loginId: string, body: unknown): Promise<Response> {
  return harness.call('POST', `/api/bank-logins/${loginId}/depots`, cookie, body);
}

async function items(harness: BankHarness, cookie: string): Promise<readonly Item[]> {
  const response = await harness.call('GET', '/api/accounts', cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: Item[] }).items;
}

async function listingOf(harness: BankHarness, loginId: string, cookie: string): Promise<ListingJson> {
  const response = await harness.call('GET', `/api/bank-logins/${loginId}/listing`, cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as ListingJson;
}

async function trackedPositions(harness: BankHarness, loginId: string, cookie: string): Promise<unknown[]> {
  return (await listingOf(harness, loginId, cookie)).entries.filter((entry) => entry.tracked).map((entry) => entry.position);
}

async function answers(attempts: readonly (readonly [() => Promise<Response>, string])[]): Promise<string[]> {
  const given: string[] = [];
  for (const [attempt] of attempts) {
    const response = await attempt();
    given.push(`${response.status} ${(JSON.parse(await response.text()) as { error: string }).error}`);
  }
  return given;
}

async function detachedJoint(harness: BankHarness, alice: Member, bob: Member) {
  const { sql } = harness.server;
  const held = await seedHeldData(sql, alice.id, 'first');
  await sql`update accounts set display_name = 'Joint', kind = 'savings' where id = ${held.accountId}`;
  await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob.id}, 'owner')`;
  await sql`insert into sync_runs (account_id, started_at, window_from, window_to) values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
  await sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
  const detached = await harness.call('DELETE', `/api/accounts/${held.accountId}`, alice.cookie);
  expect(`${detached.status} ${await detached.text()}`).toBe('204 ');
  return held;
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

describe.skipIf(!databaseAvailable)('tracked items', () => {
  test('list, track, sync from 88 days back and read the bookings of the tracked account', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const { id: loginId } = await createdLogin(harness, cookie);
      expect(await listingOf(harness, loginId, cookie)).toEqual({ listedAt: null, entries: [] });
      harness.use(fakeIngBank('several-accounts').exchange);
      expect((await harness.call('POST', `/api/bank-logins/${loginId}/listing`, cookie)).status).toBe(202);
      expect(await settled(harness, loginId, cookie)).toMatchObject({ lastRun: { kind: 'listing', result: 'complete' } });
      const listing = await listingOf(harness, loginId, cookie);
      expect(listing.listedAt).toBe(fakeNow().toISOString());
      expect(listing.entries.find((entry) => entry.iban === fakeIng.iban)).toEqual({
        position: expect.any(Number),
        entryKind: 'account',
        iban: fakeIng.iban,
        depotNumber: null,
        currency: 'EUR',
        bankKind: 'checking',
        supported: true,
        tracked: false,
      });
      expect(listing.entries.map((entry) => [entry.entryKind, entry.bankKind, entry.supported])).toEqual([
        ['account', 'checking', true],
        ['account', 'checking', true],
        ['account', 'savings', true],
        ['account', 'savings', true],
        ['depot', 'depot', false],
      ]);
      expect(listing.entries.filter((entry) => entry.entryKind === 'depot').map((entry) => entry.depotNumber)).toEqual([
        fakeDepot.depotNumber,
      ]);
      const accountId = await trackedId(await track(harness, cookie, loginId, { iban: fakeIng.iban, displayName: ' Daily ' }));
      const relisted = await listingOf(harness, loginId, cookie);
      expect(relisted.entries.filter((entry) => entry.tracked).map((entry) => entry.iban)).toEqual([fakeIng.iban]);
      expect(await items(harness, cookie)).toEqual([
        {
          kind: 'account',
          id: accountId,
          role: 'owner',
          bankCode: ing,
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

  test('the listing keeps every listed entry in order and marks the ones the user tracks, for the holder only', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const loginId = await listedLogin(harness, alice.cookie, standardListing);
      await trackedId(await track(harness, alice.cookie, loginId, { iban: giro, displayName: 'Giro' }));
      await trackedId(await trackDepot(harness, alice.cookie, loginId, { depotNumber: '45', displayName: 'Depot' }));
      const entry = (position: number, overrides: Record<string, unknown>) => ({
        position,
        entryKind: 'account',
        iban: null,
        depotNumber: null,
        currency: 'EUR',
        bankKind: 'checking',
        supported: true,
        tracked: false,
        ...overrides,
      });
      expect(await listingOf(harness, loginId, alice.cookie)).toEqual({
        listedAt: fakeNow().toISOString(),
        entries: [
          entry(1, { iban: giro, tracked: true }),
          entry(2, { iban: savings, bankKind: 'savings' }),
          entry(3, { iban: 'DE03500105170000000044', bankKind: null }),
          entry(4, { iban: 'DE43500105170000000041', supported: false }),
          entry(5, { iban: 'DE73500105170000000046', currency: null }),
          entry(6, { entryKind: 'depot', depotNumber: '0000000045', bankKind: 'depot', tracked: true }),
          entry(7, { entryKind: 'depot', depotNumber: '0000000047', bankKind: 'depot', supported: false }),
        ],
      });
      await expectFailure(await harness.call('GET', `/api/bank-logins/${loginId}/listing`, bob.cookie), 404, 'notFound');
    });
  });

  test('tracking stores a new account or depot under a fresh key with the login bank code and listed currency, owned by the user', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const loginId = await listedLogin(harness, alice.cookie, standardListing);
      const id = await trackedId(await track(harness, alice.cookie, loginId, { iban: giro, displayName: 'Giro' }));
      const kinded = await trackedId(
        await track(harness, alice.cookie, loginId, { iban: savings, displayName: 'Savings', kind: 'checking' }),
      );
      const chosen = await trackedId(
        await track(harness, alice.cookie, loginId, { iban: 'DE03500105170000000044', displayName: 'Card', kind: 'creditCard' }),
      );
      const rows: Record<string, unknown>[] = await harness.server.sql`
        select a.id, a.account_key, a.bank_code, a.iban, a.currency, a.login_id, a.display_name, a.kind, x.user_id, x.role
        from accounts a join account_access x on x.account_id = a.id order by a.created_at, a.id`;
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(rows.map((row) => row.id).sort()).toEqual([id, kinded, chosen].sort());
      expect(byId.get(id)).toEqual({
        id,
        account_key: expect.stringMatching(/^a-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
        bank_code: ing,
        iban: giro,
        currency: 'EUR',
        login_id: loginId,
        display_name: 'Giro',
        kind: 'checking',
        user_id: alice.id,
        role: 'owner',
      });
      expect(byId.get(kinded)).toMatchObject({ kind: 'checking', display_name: 'Savings' });
      expect(byId.get(chosen)).toMatchObject({ kind: 'creditCard', display_name: 'Card' });
      expect(new Set(rows.map((row) => row.account_key)).size).toBe(3);
      const depotId = await trackedId(await trackDepot(harness, alice.cookie, loginId, { depotNumber: '45', displayName: 'Depot' }));
      expect(
        await harness.server.sql`
          select d.depot_key ~ '^d-[0-9a-f-]{36}$' as keyed, d.bank_code, d.depot_number, d.login_id, d.display_name, x.user_id, x.role
          from depots d join depot_access x on x.depot_id = d.id where d.id = ${depotId}`,
      ).toEqual([
        {
          keyed: true,
          bank_code: ing,
          depot_number: '0000000045',
          login_id: loginId,
          display_name: 'Depot',
          user_id: alice.id,
          role: 'owner',
        },
      ]);
    });
  });

  test('tracking refuses with fixed reasons and never echoes the input', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const loginId = await listedLogin(harness, cookie, [
        ...seededListing,
        listedAccount('DE73500105170000000046', { currency: null }),
        listedDepot('0000000047', { supported: false }),
        listedDepot('12-AB'),
      ]);
      const account = (body: unknown) => () => track(harness, cookie, loginId, body);
      const depot = (body: unknown) => () => trackDepot(harness, cookie, loginId, body);
      const attempts: readonly (readonly [() => Promise<Response>, string])[] = [
        [account({ iban: otherIban, displayName: 'x' }), '400 notInListing'],
        [account({ iban: fakeIng.pin, displayName: 'x' }), '400 notInListing'],
        [account({ iban: 42, displayName: 'x' }), '400 notInListing'],
        [account({ displayName: 'x' }), '400 notInListing'],
        [account({ iban: fakeDepot.depotNumber, displayName: 'x' }), '400 notInListing'],
        [account({ iban: fakeIng.iban.toLowerCase(), displayName: 'x' }), '400 notInListing'],
        [depot({ depotNumber: '0000000042', displayName: 'x' }), '400 notInListing'],
        [depot({ depotNumber: fakeIng.iban, displayName: 'x' }), '400 notInListing'],
        [depot({ depotNumber: 45, displayName: 'x' }), '400 notInListing'],
        [depot({ depotNumber: '00000000045', displayName: 'x' }), '400 notInListing'],
        [depot({ depotNumber: '', displayName: 'x' }), '400 notInListing'],
        [depot({ depotNumber: '12', displayName: 'x' }), '400 notInListing'],
        [account({ iban: fakeExtraAccounts.discovered.iban, displayName: 'x', kind: 'checking' }), '400 entryUnsupported'],
        [account({ iban: 'DE73500105170000000046', displayName: 'x', kind: 'checking' }), '400 entryUnsupported'],
        [depot({ depotNumber: '47', displayName: 'x' }), '400 entryUnsupported'],
        [depot({ depotNumber: '12-AB', displayName: 'x' }), '400 entryUnsupported'],
        [account({ iban: fakeExtraAccounts.listed.iban, displayName: 'x' }), '400 kindRequired'],
        [account({ iban: fakeIng.iban, displayName: 'x', kind: 'loan' }), '400 kindInvalid'],
        [account({ iban: fakeIng.iban, displayName: 'x', kind: fakeIng.pin }), '400 kindInvalid'],
        [account({ iban: fakeIng.iban, displayName: 'x', kind: null }), '400 kindInvalid'],
        [account({ iban: fakeIng.iban, displayName: `${fakeIng.pin}\nx` }), '400 displayNameInvalid'],
        [account({ iban: fakeIng.iban, displayName: 'a'.repeat(101) }), '400 displayNameInvalid'],
        [account({ iban: fakeIng.iban }), '400 displayNameInvalid'],
        [depot({ depotNumber: fakeDepot.depotNumber, displayName: '' }), '400 displayNameInvalid'],
        [account({ iban: fakeIng.iban, displayName: 'x', pin: fakeIng.pin }), '400 invalidRequest'],
        [depot({ depotNumber: fakeDepot.depotNumber, displayName: 'x', kind: 'checking' }), '400 invalidRequest'],
      ];
      expect(await answers(attempts)).toEqual(attempts.map(([, answer]) => answer));
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 0, depots: 0, account_access: 0, depot_access: 0 });
      await trackedId(await track(harness, cookie, loginId, { iban: fakeExtraAccounts.listed.iban, displayName: 'x', kind: 'savings' }));
      await trackedId(await trackDepot(harness, cookie, loginId, { depotNumber: '45', displayName: 'Depot' }));
      await expectFailure(
        await trackDepot(harness, cookie, loginId, { depotNumber: fakeDepot.depotNumber, displayName: 'y' }),
        409,
        'alreadyTracked',
      );
    });
  });

  test('a login tracks at most 10 accounts and 10 depots, and one user tracks an IBAN or depot number once while another user may too', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const ibans = Array.from({ length: 11 }, (_, index) => numbered(index));
      const depots = Array.from({ length: 11 }, (_, index) => String(100 + index));
      const crowded = await listedLogin(harness, alice.cookie, [
        ...ibans.map((iban) => listedAccount(iban)),
        ...depots.map((depotNumber) => listedDepot(depotNumber)),
      ]);
      for (let index = 0; index < 10; index += 1) {
        await trackedId(await track(harness, alice.cookie, crowded, { iban: ibans[index], displayName: `a${index}` }));
        await trackedId(await trackDepot(harness, alice.cookie, crowded, { depotNumber: depots[index], displayName: `d${index}` }));
      }
      await expectFailure(await track(harness, alice.cookie, crowded, { iban: ibans[10], displayName: 'x' }), 409, 'trackLimitReached');
      await expectFailure(
        await trackDepot(harness, alice.cookie, crowded, { depotNumber: depots[10], displayName: 'x' }),
        409,
        'trackLimitReached',
      );
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 10, depots: 10, account_access: 10, depot_access: 10 });
      const second = await listedLogin(
        harness,
        alice.cookie,
        [listedAccount(ibans[0] ?? ''), listedDepot('0000000100')],
        'second-customer',
      );
      await expectFailure(await track(harness, alice.cookie, second, { iban: ibans[0], displayName: 'x' }), 409, 'alreadyTracked');
      await expectFailure(await trackDepot(harness, alice.cookie, second, { depotNumber: '100', displayName: 'x' }), 409, 'alreadyTracked');
      const bobs = await listedLogin(harness, bob.cookie, [listedAccount(ibans[0] ?? ''), listedDepot('100')]);
      await trackedId(await track(harness, bob.cookie, bobs, { iban: ibans[0], displayName: 'x' }));
      await trackedId(await trackDepot(harness, bob.cookie, bobs, { depotNumber: '0000000100', displayName: 'x' }));
      expect((await items(harness, bob.cookie)).map((item) => [item.kind, item.iban ?? item.depotNumber])).toEqual([
        ['account', ibans[0]],
        ['depot', '100'],
      ]);
      await expectFailure(await track(harness, bob.cookie, crowded, { iban: ibans[10], displayName: 'x' }), 404, 'notFound');
      await expectFailure(await trackDepot(harness, bob.cookie, crowded, { depotNumber: depots[10], displayName: 'x' }), 404, 'notFound');
    });
  });

  test('a viewer of an IBAN or depot number sees it untracked and tracks their own copy', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const bobs = await listedLogin(harness, bob.cookie, standardListing);
      const account = await trackedId(await track(harness, bob.cookie, bobs, { iban: giro, displayName: 'Giro' }));
      const [shared]: { id: string }[] = await sql`
        insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
        values ('legacy-depot', ${ing}, '45', now(), ${bobs}) returning id`;
      await sql`insert into account_access (account_id, user_id, role) values (${account}, ${alice.id}, 'viewer')`;
      await sql`insert into depot_access (depot_id, user_id, role) values (${shared?.id ?? ''}, ${alice.id}, 'viewer')`;
      const loginId = await listedLogin(harness, alice.cookie, standardListing);
      expect(await trackedPositions(harness, loginId, alice.cookie)).toEqual([]);
      const own = await trackedId(await track(harness, alice.cookie, loginId, { iban: giro, displayName: 'Giro' }));
      const ownDepot = await trackedId(
        await trackDepot(harness, alice.cookie, loginId, { depotNumber: '0000000045', displayName: 'Depot' }),
      );
      expect(own).not.toBe(account);
      expect(ownDepot).not.toBe(shared?.id);
      expect(await trackedPositions(harness, loginId, alice.cookie)).toEqual([1, 6]);
      expect(await sql`select login_id from accounts where id = ${account}`).toEqual([{ login_id: bobs }]);
    });
  });

  test('rename and kind change answer 204 and show in the reads; an empty change is done and bad values are refused', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const loginId = await listedLogin(harness, cookie, seededListing);
      const accountId = await trackedId(await track(harness, cookie, loginId, { iban: fakeIng.iban, displayName: 'Giro' }));
      const depotId = await trackedId(
        await trackDepot(harness, cookie, loginId, { depotNumber: fakeDepot.depotNumber, displayName: 'Depot' }),
      );
      const renamed = await harness.call('PATCH', `/api/accounts/${accountId}`, cookie, { displayName: ' Daily ', kind: 'savings' });
      expect(`${renamed.status} ${await renamed.text()}`).toBe('204 ');
      const depotRenamed = await harness.call('PATCH', `/api/depots/${depotId}`, cookie, { displayName: 'Shares' });
      expect(`${depotRenamed.status} ${await depotRenamed.text()}`).toBe('204 ');
      for (const path of [`/api/accounts/${accountId}`, `/api/depots/${depotId}`])
        expect((await harness.call('PATCH', path, cookie, {})).status).toBe(204);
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
      expect(await loginOf(harness, loginId, cookie)).toMatchObject({
        accounts: [{ displayName: 'Daily', kind: 'savings' }],
        depots: [{ displayName: 'Shares' }],
      });
      expect(await harness.server.sql`select display_name, kind from accounts`).toEqual([{ display_name: 'Daily', kind: 'savings' }]);
    });
  });

  test('tracking answers syncRunning at once while another transaction holds the login row or a sync holds the login lock', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const loginId = await listedLogin(harness, cookie, seededListing);
      const refused = async () => {
        const started = performance.now();
        await expectFailure(await track(harness, cookie, loginId, { iban: fakeIng.iban, displayName: 'Giro' }), 409, 'syncRunning');
        await expectFailure(await trackDepot(harness, cookie, loginId, { depotNumber: '45', displayName: 'Depot' }), 409, 'syncRunning');
        expect(performance.now() - started).toBeLessThan(2000);
      };
      await harness.server.sql.begin(async (tx) => {
        await tx`select id from bank_logins where id = ${loginId} for update`;
        await refused();
      });
      await withHeldLock(harness.server.sql, `fylgja-login:${loginId}`, refused);
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 0, depots: 0, account_access: 0, depot_access: 0 });
      await trackedId(await track(harness, cookie, loginId, { iban: fakeIng.iban, displayName: 'Giro' }));
    });
  });

  test('a viewer, a stranger and an admin get 404 on every item write and change nothing', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const carol = await member(harness, 'carol');
      const dave = await member(harness, 'dave', true);
      const loginId = await listedLogin(harness, alice.cookie, seededListing);
      const accountId = await trackedId(await track(harness, alice.cookie, loginId, { iban: fakeIng.iban, displayName: 'Giro' }));
      const depotId = await trackedId(await trackDepot(harness, alice.cookie, loginId, { depotNumber: '45', displayName: 'Depot' }));
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.id}, 'viewer')`;
      await harness.server.sql`insert into depot_access (depot_id, user_id, role) values (${depotId}, ${bob.id}, 'viewer')`;
      const writes = [
        ['PATCH', `/api/accounts/${accountId}`, { displayName: 'Mine' }],
        ['DELETE', `/api/accounts/${accountId}`, undefined],
        ['PATCH', `/api/depots/${depotId}`, { displayName: 'Mine' }],
        ['DELETE', `/api/depots/${depotId}`, undefined],
        ['PATCH', `/api/accounts/${missingId}`, { displayName: 'Mine' }],
        ['PATCH', `/api/depots/${missingId}`, { displayName: 'Mine' }],
        ['DELETE', `/api/depots/${missingId}`, undefined],
        ['DELETE', '/api/accounts/not-a-uuid', undefined],
        ['PATCH', '/api/depots/not-a-uuid', {}],
      ] as const;
      const given: string[] = [];
      for (const cookie of [bob.cookie, carol.cookie, dave.cookie])
        for (const [method, path, body] of writes) {
          const response = await harness.call(method, path, cookie, body);
          given.push(`${method} ${response.status} ${await response.text()}`);
        }
      expect(given).toEqual([...writes, ...writes, ...writes].map(([method]) => `${method} 404 {"error":"notFound"}`));
      expect((await items(harness, bob.cookie)).map((item) => [item.role, item.displayName])).toEqual([
        ['viewer', 'Giro'],
        ['viewer', 'Depot'],
      ]);
      expect(await rowCounts(harness.server.sql)).toMatchObject({ accounts: 1, depots: 1, account_access: 2, depot_access: 2 });
    });
  });

  test("tracking a detached joint account from the co-owner's login re-attaches it with its name, kind, checkpoint and history", async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const held = await detachedJoint(harness, alice, bob);
      expect(await sql`select result, reason from sync_runs where finished_at is null or result = 'interrupted'`).toEqual([
        { result: 'interrupted', reason: 'interruptedRun' },
      ]);
      const state = await sql`select * from sync_state where account_id = ${held.accountId}`;
      const bobs = await listedLogin(harness, bob.cookie, [listedAccount(heldIban)]);
      expect(await trackedPositions(harness, bobs, bob.cookie)).toEqual([]);
      const tracked = await track(harness, bob.cookie, bobs, { iban: heldIban, displayName: 'Other', kind: 'creditCard' });
      expect(`${tracked.status} ${await tracked.text()}`).toBe(`201 {"id":"${held.accountId}"}`);
      expect(await sql`select id, login_id, display_name, kind from accounts`).toEqual([
        { id: held.accountId, login_id: bobs, display_name: 'Joint', kind: 'savings' },
      ]);
      expect(await sql`select * from sync_state where account_id = ${held.accountId}`).toEqual(state);
      expect((await loadLoginStores(harness.server.app.db, harness.server.app.sessionKey, bobs))?.accounts).toEqual([
        { accountKey: held.accountKey, bankCode: ing, iban: heldIban, currency: 'EUR', through: '2026-01-31' },
      ]);
      const login = await loginOf(harness, bobs, bob.cookie);
      expect(login.interrupted).toBe(false);
      expect(login.accounts).toEqual([
        {
          id: held.accountId,
          displayName: 'Joint',
          iban: heldIban,
          kind: 'savings',
          through: '2026-01-31',
          lastResult: 'interrupted',
          lastReason: 'interruptedRun',
        },
      ]);
      expect(await sql`select user_id, role from account_access`).toEqual([{ user_id: bob.id, role: 'owner' }]);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 1, bookings: 1, pending_bookings: 0, sync_runs: 2, account_access: 1 });
      expect(await sql`select count(*)::int as n from sync_runs where finished_at is null`).toEqual([{ n: 0 }]);
      expect(await trackedPositions(harness, bobs, bob.cookie)).toEqual([1]);
      await expectFailure(await track(harness, bob.cookie, bobs, { iban: heldIban, displayName: 'Again' }), 409, 'alreadyTracked');
      await expectFailure(await harness.call('GET', `/api/bank-logins/${bobs}/listing`, alice.cookie), 404, 'notFound');
      const alices = await listedLogin(harness, alice.cookie, [listedAccount(heldIban)]);
      await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${alice.id}, 'owner')`;
      expect(await trackedPositions(harness, alices, alice.cookie)).toEqual([1]);
      await expectFailure(await track(harness, alice.cookie, alices, { iban: heldIban, displayName: 'Mine' }), 409, 'alreadyTracked');
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: held.accountId, login_id: bobs }]);
    });
  });

  test('a re-attach counts against the account limit, skips copies of another bank code and answers syncRunning while the account is locked', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const held = await detachedJoint(harness, alice, bob);
      const full = await listedLogin(harness, bob.cookie, [
        ...Array.from({ length: 10 }, (_, index) => listedAccount(numbered(index))),
        listedAccount(heldIban),
      ]);
      for (let index = 0; index < 10; index += 1)
        await trackedId(await track(harness, bob.cookie, full, { iban: numbered(index), displayName: `a${index}` }));
      await expectFailure(await track(harness, bob.cookie, full, { iban: heldIban, displayName: 'Joint' }), 409, 'trackLimitReached');
      const bobs = await listedLogin(harness, bob.cookie, [listedAccount(heldIban)], 'second-customer');
      await withHeldLock(sql, `fylgja:${held.accountKey}`, async () => {
        await expectFailure(await track(harness, bob.cookie, bobs, { iban: heldIban, displayName: 'Joint' }), 409, 'syncRunning');
      });
      expect(await sql`select login_id from accounts where id = ${held.accountId}`).toEqual([{ login_id: null }]);
      await sql`update accounts set bank_code = '12030000', login_id = ${full} where id = ${held.accountId}`;
      await expectFailure(await track(harness, bob.cookie, bobs, { iban: heldIban, displayName: 'Joint' }), 409, 'alreadyTracked');
      await sql`update accounts set login_id = null where id = ${held.accountId}`;
      const fresh = await trackedId(await track(harness, bob.cookie, bobs, { iban: heldIban, displayName: 'Fresh' }));
      expect(fresh).not.toBe(held.accountId);
      expect(await sql`select login_id from accounts where id = ${held.accountId}`).toEqual([{ login_id: null }]);
      expect(await sql`select display_name, login_id from accounts where id = ${fresh}`).toEqual([
        { display_name: 'Fresh', login_id: bobs },
      ]);
    });
  });
});
