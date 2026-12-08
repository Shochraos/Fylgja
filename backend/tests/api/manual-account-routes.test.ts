import { describe, expect, test } from 'bun:test';
import { createManualAccountRoutes } from '../../src/http/manual-account-routes';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import {
  call,
  entriesOf,
  expectAnswer,
  listing,
  type Method,
  manualUser,
  missing,
  newAccount,
  newBank,
  putEntry,
  today,
  tomorrow,
  withManualServer,
} from '../fixtures/manual-api';
import { rowCount } from '../fixtures/manual-data';
import { databaseAvailable } from '../fixtures/test-database';

test('serves the manual account routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createManualAccountRoutes(context))).toEqual(['GET /', 'POST /', 'PATCH /:id', 'DELETE /:id']);
  });
});

describe.skipIf(!databaseAvailable)('manual account routes', () => {
  test('every route answers signInRequired without a session and a foreign origin with originRejected', async () => {
    await withManualServer(async (server) => {
      const requests: [Method, string, unknown][] = [
        ['GET', '/api/manual-accounts', undefined],
        ['POST', '/api/manual-accounts', { displayName: 'Cash', kind: 'cash', currency: 'EUR' }],
        ['PATCH', `/api/manual-accounts/${missing}`, { displayName: 'Cash' }],
        ['DELETE', `/api/manual-accounts/${missing}`, undefined],
      ];
      for (const [method, path, body] of requests)
        await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
      const cookie = await manualUser(server, 'alice');
      const foreign = await fetch(`${server.base}/api/manual-accounts`, {
        method: 'POST',
        headers: { cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify({ displayName: 'Cash', kind: 'cash', currency: 'EUR' }),
      });
      await expectAnswer(foreign, 403, 'originRejected');
      expect(await listing(server, cookie)).toEqual({ banks: [], accounts: [] });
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
          {
            id: depot,
            role: 'owner',
            sharedBy: null,
            bankId: bank,
            displayName: 'Depot',
            kind: 'securities',
            currency: 'EUR',
            latest: null,
          },
          { id: card, role: 'owner', sharedBy: null, bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD', latest: null },
          { id: wallet, role: 'owner', sharedBy: null, bankId: null, displayName: 'Cash', kind: 'cash', currency: 'EUR', latest: null },
        ],
      });
    });
  });

  test("a viewer lists a shared account with its sharer and no bank, and never the owner's bank", async () => {
    await withManualServer(async (server) => {
      const alice = await manualUser(server, 'alice');
      const bob = await manualUser(server, 'bob');
      const bank = await newBank(server, bob, 'Bob bank');
      const shared = await newAccount(server, bob, { bankId: bank, displayName: 'Broker', kind: 'securities' });
      expect((await putEntry(server, bob, shared, today, { amountMinor: '700', paidInMinor: '500' })).ok).toBe(true);
      await server.sql`
        insert into manual_account_access (account_id, user_id, role, granted_by)
        select ${shared}, viewer.id, 'viewer', owner.id from users viewer, users owner where viewer.username = 'alice' and owner.username = 'bob'`;
      const response = await call(server, 'GET', '/api/manual-accounts', alice);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        banks: [],
        accounts: [
          {
            id: shared,
            role: 'viewer',
            sharedBy: { username: 'bob', displayName: 'bob' },
            bankId: null,
            displayName: 'Broker',
            kind: 'securities',
            currency: 'EUR',
            latest: { day: today, amountMinor: '700', paidInMinor: '500' },
          },
        ],
      });
      expect(text).not.toContain(bank);
      expect((await listing(server, bob)).accounts).toMatchObject([{ id: shared, role: 'owner', sharedBy: null, bankId: bank }]);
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

  test('a kind change hides the stored paid-in from every read until the kind is securities again', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const depot = await newAccount(server, cookie, { kind: 'securities' });
      await expectAnswer(await putEntry(server, cookie, depot, today, { amountMinor: '1000', paidInMinor: '900' }), 204);
      const reads = async () => {
        const response = await call(server, 'GET', '/api/overview', cookie);
        expect(response.status).toBe(200);
        const overview = (await response.json()) as { manual: { items: { paidIn: unknown; gain: unknown }[] }[] };
        const [item] = overview.manual[0]?.items ?? [];
        return {
          latest: (await listing(server, cookie)).accounts[0]?.latest,
          entries: await entriesOf(server, cookie, depot),
          paidIn: item?.paidIn,
          gain: item?.gain,
        };
      };
      const path = `/api/manual-accounts/${depot}`;
      await expectAnswer(await call(server, 'PATCH', path, cookie, { kind: 'cash' }), 204);
      const hidden = { day: today, amountMinor: '1000', paidInMinor: null };
      expect(await reads()).toEqual({ latest: hidden, entries: [hidden], paidIn: null, gain: null });
      await expectAnswer(await call(server, 'PATCH', path, cookie, { kind: 'securities' }), 204);
      const shown = { day: today, amountMinor: '1000', paidInMinor: '900' };
      expect(await reads()).toEqual({
        latest: shown,
        entries: [shown],
        paidIn: { amountMinor: '900', currency: 'EUR' },
        gain: { amountMinor: '100', currency: 'EUR' },
      });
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
