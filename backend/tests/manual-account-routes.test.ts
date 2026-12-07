import { describe, expect, test } from 'bun:test';
import { createManualAccountRoutes, createManualEntryRoutes } from '../src/http/manual-account-routes';
import { routeKeys, withOfflineContext } from './fixtures/api-routes';
import type { ApiServer } from './fixtures/api-server';
import {
  call,
  expectAnswer,
  listing,
  type Method,
  manualUser,
  missing,
  newAccount,
  newBank,
  today,
  tomorrow,
  withManualServer,
} from './fixtures/manual-api';
import { rowCount, seedEntries } from './fixtures/manual-data';
import { databaseAvailable } from './fixtures/test-database';

interface EntryJson {
  readonly day: string;
  readonly amountMinor: string;
  readonly paidInMinor: string | null;
}

async function entriesOf(server: ApiServer, cookie: string, accountId: string): Promise<EntryJson[]> {
  const response = await call(server, 'GET', `/api/manual-accounts/${accountId}/entries`, cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { entries: EntryJson[] }).entries;
}

function putEntry(server: ApiServer, cookie: string, accountId: string, day: string, body: unknown): Promise<Response> {
  return call(server, 'PUT', `/api/manual-accounts/${accountId}/entries/${day}`, cookie, body);
}

test('serves the manual account and entry routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createManualAccountRoutes(context))).toEqual(['GET /', 'POST /', 'PATCH /:id', 'DELETE /:id']);
    expect(routeKeys(createManualEntryRoutes(context))).toEqual(['GET /:id/entries', 'PUT /:id/entries/:day', 'DELETE /:id/entries/:day']);
  });
});

describe.skipIf(!databaseAvailable)('manual account routes', () => {
  test('every route answers signInRequired without a session and a foreign origin with originRejected', async () => {
    await withManualServer(async (server) => {
      const requests: [Method, string, unknown][] = [
        ['GET', '/api/manual-accounts', undefined],
        ['POST', '/api/manual-accounts', { displayName: 'Cash', kind: 'cash', currency: 'EUR' }],
        ['GET', `/api/manual-accounts/${missing}/entries`, undefined],
        ['PATCH', `/api/manual-accounts/${missing}`, { displayName: 'Cash' }],
        ['DELETE', `/api/manual-accounts/${missing}`, undefined],
        ['PUT', `/api/manual-accounts/${missing}/entries/${today}`, { amountMinor: '1' }],
        ['DELETE', `/api/manual-accounts/${missing}/entries/${today}`, undefined],
      ];
      for (const [method, path, body] of requests)
        await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
      const cookie = await manualUser(server, 'alice');
      const account = await newAccount(server, cookie, {});
      const foreign = await fetch(`${server.base}/api/manual-accounts/${account}/entries/${today}`, {
        method: 'PUT',
        headers: { cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify({ amountMinor: '1' }),
      });
      await expectAnswer(foreign, 403, 'originRejected');
      expect(await entriesOf(server, cookie, account)).toEqual([]);
    });
  });

  test('creates accounts under a bank or under no bank and lists them in creation order', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const bank = await newBank(server, cookie);
      const depot = await newAccount(server, cookie, { bankId: bank.toUpperCase(), displayName: ' Depot ', kind: 'securities' });
      const card = await newAccount(server, cookie, { bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD' });
      const wallet = await newAccount(server, cookie, {});
      expect(await listing(server, cookie)).toEqual({
        banks: [{ id: bank, name: 'Trade Republic' }],
        accounts: [
          { id: depot, bankId: bank, displayName: 'Depot', kind: 'securities', currency: 'EUR', latest: null },
          { id: card, bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD', latest: null },
          { id: wallet, bankId: null, displayName: 'Cash', kind: 'cash', currency: 'EUR', latest: null },
        ],
      });
    });
  });

  test('a new account answers the reason of the field it breaks', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const bob = await manualUser(server, 'bob');
      const bobBank = await newBank(server, bob);
      const valid = { displayName: 'Cash', kind: 'cash', currency: 'EUR' };
      const cases: [Record<string, unknown>, number, string][] = [
        [{ displayName: '' }, 400, 'displayNameInvalid'],
        [{ displayName: undefined }, 400, 'displayNameInvalid'],
        [{ kind: undefined }, 400, 'kindInvalid'],
        [{ kind: 'loan' }, 400, 'kindInvalid'],
        [{ currency: 'eur' }, 400, 'currencyInvalid'],
        [{ currency: 'EURO' }, 400, 'currencyInvalid'],
        [{ bankId: 'not-a-guid' }, 400, 'invalidRequest'],
        [{ bankId: 7 }, 400, 'invalidRequest'],
        [{ extra: 1 }, 400, 'invalidRequest'],
        [{ bankId: missing }, 404, 'notFound'],
        [{ bankId: bobBank }, 404, 'notFound'],
      ];
      for (const [change, status, reason] of cases)
        await expectAnswer(await call(server, 'POST', '/api/manual-accounts', cookie, { ...valid, ...change }), status, reason);
      expect(await listing(server, cookie)).toEqual({ banks: [], accounts: [] });
    });
  });

  test('the 51st account answers manualLimitReached', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      for (let index = 0; index < 50; index += 1) await newAccount(server, cookie, { displayName: `Cash ${index}` });
      const body = { displayName: 'One more', kind: 'cash', currency: 'EUR' };
      await expectAnswer(await call(server, 'POST', '/api/manual-accounts', cookie, body), 409, 'manualLimitReached');
      expect((await listing(server, cookie)).accounts.length).toBe(50);
    });
  });

  test('changes and deletes an account with its entries', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const account = await newAccount(server, cookie, {});
      const path = `/api/manual-accounts/${account}`;
      await expectAnswer(await call(server, 'PATCH', path, cookie, { displayName: 'Savings', kind: 'savings' }), 204);
      await expectAnswer(await call(server, 'PATCH', path, cookie, { displayName: '' }), 400, 'displayNameInvalid');
      await expectAnswer(await call(server, 'PATCH', path, cookie, { kind: 'loan' }), 400, 'kindInvalid');
      await expectAnswer(await call(server, 'PATCH', path, cookie, { currency: 'USD' }), 400, 'invalidRequest');
      expect((await listing(server, cookie)).accounts.map(({ displayName, kind }) => ({ displayName, kind }))).toEqual([
        { displayName: 'Savings', kind: 'savings' },
      ]);
      await expectAnswer(await putEntry(server, cookie, account, today, { amountMinor: '1' }), 204);
      await expectAnswer(await call(server, 'DELETE', path, cookie), 204);
      await expectAnswer(await call(server, 'DELETE', path, cookie), 404, 'notFound');
      await expectAnswer(await call(server, 'GET', `${path}/entries`, cookie), 404, 'notFound');
      expect(await rowCount(server.sql, 'manual_entries')).toBe(0);
    });
  });

  test('puts, replaces, lists and deletes entries by day, newest first', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const depot = await newAccount(server, cookie, { kind: 'securities' });
      await expectAnswer(await putEntry(server, cookie, depot, '2026-11-30', { amountMinor: '1000', paidInMinor: '900' }), 204);
      await expectAnswer(await putEntry(server, cookie, depot, today, { amountMinor: '-1' }), 204);
      await expectAnswer(await putEntry(server, cookie, depot.toUpperCase(), today, { amountMinor: '1200', paidInMinor: null }), 204);
      expect(await entriesOf(server, cookie, depot)).toEqual([
        { day: today, amountMinor: '1200', paidInMinor: null },
        { day: '2026-11-30', amountMinor: '1000', paidInMinor: '900' },
      ]);
      await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${depot}/entries/2026-11-30`, cookie), 204);
      await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${depot}/entries/2026-11-30`, cookie), 404, 'notFound');
      expect(await entriesOf(server, cookie, depot)).toEqual([{ day: today, amountMinor: '1200', paidInMinor: null }]);
    });
  });

  test('an entry day must be a date, not after today and not before 1900', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const account = await newAccount(server, cookie, {});
      for (const day of ['2026-13-01', '2026-02-29', '20261204', 'today']) {
        await expectAnswer(await putEntry(server, cookie, account, day, { amountMinor: '1' }), 404, 'notFound');
        await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account}/entries/${day}`, cookie), 404, 'notFound');
      }
      for (const day of [tomorrow, '1899-12-31'])
        await expectAnswer(await putEntry(server, cookie, account, day, { amountMinor: '1' }), 400, 'dayInvalid');
      await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account}/entries/${tomorrow}`, cookie), 404, 'notFound');
      await expectAnswer(await putEntry(server, cookie, 'not-a-guid', today, { amountMinor: '1' }), 404, 'notFound');
      expect(await entriesOf(server, cookie, account)).toEqual([]);
    });
  });

  test('an entry amount must be a canonical decimal string, and paid-in needs a securities account', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const cash = await newAccount(server, cookie, {});
      const depot = await newAccount(server, cookie, { kind: 'securities' });
      const refused: [string, unknown][] = [
        [cash, { amountMinor: 12345 }],
        [cash, {}],
        [cash, { amountMinor: '-0' }],
        [cash, { amountMinor: `${10n ** 15n + 1n}` }],
        [cash, { amountMinor: '1', paidInMinor: '1' }],
        [depot, { amountMinor: '1', paidInMinor: '-1' }],
        [depot, { amountMinor: '1', paidInMinor: 1 }],
      ];
      for (const [account, body] of refused) await expectAnswer(await putEntry(server, cookie, account, today, body), 400, 'amountInvalid');
      await expectAnswer(await putEntry(server, cookie, cash, today, { amountMinor: '1', extra: 1 }), 400, 'invalidRequest');
      await expectAnswer(await putEntry(server, cookie, cash, today, { amountMinor: `${10n ** 15n}` }), 204);
      expect(await entriesOf(server, cookie, depot)).toEqual([]);
    });
  });

  test('a new day on an account with 2000 entries answers manualLimitReached, a replaced day passes', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const account = await newAccount(server, cookie, {});
      await seedEntries(server.sql, account, 2000);
      await expectAnswer(await putEntry(server, cookie, account, today, { amountMinor: '1' }), 409, 'manualLimitReached');
      await expectAnswer(await putEntry(server, cookie, account, '2000-01-01', { amountMinor: '2' }), 204);
      expect((await entriesOf(server, cookie, account)).length).toBe(2000);
    });
  });

  test("another user's account and entries answer notFound and stay unchanged", async () => {
    await withManualServer(async (server) => {
      const alice = await manualUser(server, 'alice');
      const bob = await manualUser(server, 'bob');
      const account = await newAccount(server, bob, { kind: 'securities' });
      await expectAnswer(await putEntry(server, bob, account, today, { amountMinor: '7', paidInMinor: '5' }), 204);
      const before = await listing(server, bob);
      const path = `/api/manual-accounts/${account}`;
      await expectAnswer(await call(server, 'GET', `${path}/entries`, alice), 404, 'notFound');
      await expectAnswer(await call(server, 'PATCH', path, alice, { displayName: 'Mine' }), 404, 'notFound');
      await expectAnswer(await putEntry(server, alice, account, today, { amountMinor: '9' }), 404, 'notFound');
      await expectAnswer(await putEntry(server, alice, account, tomorrow, { amountMinor: '9' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `${path}/entries/${today}`, alice), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', path, alice), 404, 'notFound');
      expect(await listing(server, bob)).toEqual(before);
      expect(await entriesOf(server, bob, account)).toEqual([{ day: today, amountMinor: '7', paidInMinor: '5' }]);
      expect(await listing(server, alice)).toEqual({ banks: [], accounts: [] });
    });
  });

  test('a viewer reads the entries of a manual account but cannot change it', async () => {
    await withManualServer(async (server) => {
      const alice = await manualUser(server, 'alice');
      const bob = await manualUser(server, 'bob');
      const account = await newAccount(server, alice, { kind: 'securities' });
      await expectAnswer(await putEntry(server, alice, account, today, { amountMinor: '7', paidInMinor: '5' }), 204);
      const [viewer]: { id: string }[] = await server.sql`select id from users where username = 'bob'`;
      await server.sql`insert into manual_account_access (account_id, user_id, role) values (${account}, ${viewer?.id}, 'viewer')`;
      const before = await listing(server, alice);
      const entries = [{ day: today, amountMinor: '7', paidInMinor: '5' }];
      expect(await entriesOf(server, bob, account)).toEqual(entries);
      const path = `/api/manual-accounts/${account}`;
      await expectAnswer(await call(server, 'PATCH', path, bob, { displayName: 'Mine' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', path, bob), 404, 'notFound');
      await expectAnswer(await putEntry(server, bob, account, today, { amountMinor: '9' }), 404, 'notFound');
      await expectAnswer(await putEntry(server, bob, account, '2026-12-01', { amountMinor: '9' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `${path}/entries/${today}`, bob), 404, 'notFound');
      expect(await listing(server, alice)).toEqual(before);
      expect(await entriesOf(server, alice, account)).toEqual(entries);
    });
  });

  test('the overview shows the created bank and accounts under manual', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const bank = await newBank(server, cookie);
      const depot = await newAccount(server, cookie, { bankId: bank, displayName: 'Depot', kind: 'securities' });
      const wallet = await newAccount(server, cookie, {});
      await expectAnswer(
        await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, cookie, {
          day: today,
          entries: [{ accountId: depot, amountMinor: '250000', paidInMinor: '200000' }],
        }),
        204,
      );
      const response = await call(server, 'GET', '/api/overview', cookie);
      expect(response.status).toBe(200);
      const overview = (await response.json()) as { manual: unknown };
      expect(overview.manual).toMatchObject([
        {
          bank: { id: bank, name: 'Trade Republic' },
          lastEntryDay: today,
          subtotals: [{ amountMinor: '250000', currency: 'EUR' }],
          items: [{ kind: 'manual', id: depot, displayName: 'Depot', accountKind: 'securities', counted: true }],
        },
        { bank: null, lastEntryDay: null, subtotals: [], items: [{ kind: 'manual', id: wallet, balance: null }] },
      ]);
    });
  });
});
