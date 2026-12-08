import { describe, expect, test } from 'bun:test';
import { createManualBankRoutes } from '../../src/http/manual-bank-routes';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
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
} from '../fixtures/manual-api';
import { databaseAvailable } from '../fixtures/test-database';

test('serves the manual bank routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createManualBankRoutes(context))).toEqual(['POST /', 'PATCH /:id', 'DELETE /:id', 'PUT /:id/balances']);
  });
});

describe.skipIf(!databaseAvailable)('manual bank routes', () => {
  test('every route answers signInRequired without a session and a foreign origin with originRejected', async () => {
    await withManualServer(async (server) => {
      const requests: [Method, string, unknown][] = [
        ['POST', '/api/manual-banks', { name: 'Bank' }],
        ['PATCH', `/api/manual-banks/${missing}`, { name: 'Bank' }],
        ['DELETE', `/api/manual-banks/${missing}`, undefined],
        ['PUT', `/api/manual-banks/${missing}/balances`, { day: today, entries: [{ accountId: missing, amountMinor: '1' }] }],
      ];
      for (const [method, path, body] of requests)
        await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
      const cookie = await manualUser(server, 'alice');
      const foreign = await fetch(`${server.base}/api/manual-banks`, {
        method: 'POST',
        headers: { cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Bank' }),
      });
      await expectAnswer(foreign, 403, 'originRejected');
      expect((await listing(server, cookie)).banks).toEqual([]);
    });
  });

  test('creates, renames and deletes a bank with its accounts', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const first = await newBank(server, cookie, ' Trade Republic ');
      const second = await newBank(server, cookie, 'Trade Republic');
      await newAccount(server, cookie, { bankId: first });
      await expectAnswer(await call(server, 'PATCH', `/api/manual-banks/${second}`, cookie, { name: 'Bausparkasse' }), 204);
      expect((await listing(server, cookie)).banks).toEqual([
        { id: first, name: 'Trade Republic' },
        { id: second, name: 'Bausparkasse' },
      ]);
      await expectAnswer(await call(server, 'DELETE', `/api/manual-banks/${first.toUpperCase()}`, cookie), 204);
      expect(await listing(server, cookie)).toEqual({ banks: [{ id: second, name: 'Bausparkasse' }], accounts: [] });
      await expectAnswer(await call(server, 'DELETE', `/api/manual-banks/${first}`, cookie), 404, 'notFound');
      await expectAnswer(await call(server, 'PATCH', '/api/manual-banks/not-a-guid', cookie, { name: 'x' }), 404, 'notFound');
    });
  });

  test('a bank name that is empty, too long or not a string answers nameInvalid', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      for (const name of ['', '   ', 'x'.repeat(101), 7, null, undefined, 'a\u0007b'])
        await expectAnswer(await call(server, 'POST', '/api/manual-banks', cookie, { name }), 400, 'nameInvalid');
      const bank = await newBank(server, cookie);
      await expectAnswer(await call(server, 'PATCH', `/api/manual-banks/${bank}`, cookie, { name: '' }), 400, 'nameInvalid');
      await expectAnswer(await call(server, 'POST', '/api/manual-banks', cookie, { name: 'x', extra: 1 }), 400, 'invalidRequest');
      expect((await listing(server, cookie)).banks).toEqual([{ id: bank, name: 'Trade Republic' }]);
    });
  });

  test('the 21st bank answers manualLimitReached', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      for (let index = 0; index < 20; index += 1) await newBank(server, cookie, `Bank ${index}`);
      await expectAnswer(await call(server, 'POST', '/api/manual-banks', cookie, { name: 'One more' }), 409, 'manualLimitReached');
      expect((await listing(server, cookie)).banks.length).toBe(20);
    });
  });

  test('a batch saves one day for several accounts of the bank and replaces that day', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const bank = await newBank(server, cookie);
      const cash = await newAccount(server, cookie, { bankId: bank });
      const depot = await newAccount(server, cookie, { bankId: bank, displayName: 'Depot', kind: 'securities' });
      const path = `/api/manual-banks/${bank}/balances`;
      await expectAnswer(
        await call(server, 'PUT', path, cookie, {
          day: today,
          entries: [
            { accountId: cash, amountMinor: '100' },
            { accountId: depot.toUpperCase(), amountMinor: '250000', paidInMinor: '200000' },
          ],
        }),
        204,
      );
      await expectAnswer(await call(server, 'PUT', path, cookie, { day: today, entries: [{ accountId: cash, amountMinor: '-5' }] }), 204);
      expect((await listing(server, cookie)).accounts.map(({ id, latest }) => ({ id, latest }))).toEqual([
        { id: cash, latest: { day: today, amountMinor: '-5', paidInMinor: null } },
        { id: depot, latest: { day: today, amountMinor: '250000', paidInMinor: '200000' } },
      ]);
    });
  });

  test('a batch refuses a bad shape, repeated accounts, a bad day and bad amounts, and writes nothing', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const bank = await newBank(server, cookie);
      const cash = await newAccount(server, cookie, { bankId: bank });
      const path = `/api/manual-banks/${bank}/balances`;
      const entry = { accountId: cash, amountMinor: '1' };
      const shapes: unknown[] = [
        { day: today, entries: [entry, { ...entry, accountId: cash.toUpperCase() }] },
        { day: today, entries: Array.from({ length: 51 }, () => entry) },
        { day: today, entries: [] },
        { day: today },
        { day: today, entries: [{ ...entry, accountId: 'not-a-guid' }] },
        { day: today, entries: [{ ...entry, extra: true }] },
        { day: today, entries: [entry], extra: true },
        { day: today, entries: entry },
      ];
      for (const body of shapes) await expectAnswer(await call(server, 'PUT', path, cookie, body), 400, 'invalidRequest');
      for (const day of [tomorrow, '1899-12-31', '2026-13-01', undefined])
        await expectAnswer(await call(server, 'PUT', path, cookie, { day, entries: [entry] }), 400, 'dayInvalid');
      for (const bad of [{ amountMinor: 1 }, { amountMinor: '01' }, { paidInMinor: '5' }])
        await expectAnswer(await call(server, 'PUT', path, cookie, { day: today, entries: [{ ...entry, ...bad }] }), 400, 'amountInvalid');
      expect((await listing(server, cookie)).accounts.map(({ latest }) => latest)).toEqual([null]);
    });
  });

  test('a batch naming an account outside the bank answers notFound and writes nothing', async () => {
    await withManualServer(async (server) => {
      const cookie = await manualUser(server, 'alice');
      const bank = await newBank(server, cookie);
      const other = await newBank(server, cookie, 'Other');
      const inside = await newAccount(server, cookie, { bankId: bank });
      const outside = await newAccount(server, cookie, { bankId: other });
      const loose = await newAccount(server, cookie, {});
      for (const accountId of [outside, loose, missing]) {
        const entries = [
          { accountId: inside, amountMinor: '1' },
          { accountId, amountMinor: '2' },
        ];
        await expectAnswer(
          await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, cookie, { day: today, entries }),
          404,
          'notFound',
        );
      }
      expect((await listing(server, cookie)).accounts.map(({ latest }) => latest)).toEqual([null, null, null]);
    });
  });

  test("another user's bank and accounts answer notFound and stay unchanged", async () => {
    await withManualServer(async (server) => {
      const alice = await manualUser(server, 'alice');
      const bob = await manualUser(server, 'bob');
      const bobBank = await newBank(server, bob, 'Bob bank');
      const bobAccount = await newAccount(server, bob, { bankId: bobBank });
      await expectAnswer(
        await call(server, 'PUT', `/api/manual-banks/${bobBank}/balances`, bob, {
          day: today,
          entries: [{ accountId: bobAccount, amountMinor: '7' }],
        }),
        204,
      );
      const before = await listing(server, bob);
      const aliceBank = await newBank(server, alice, 'Alice bank');
      const entries = [{ accountId: bobAccount, amountMinor: '9' }];
      await expectAnswer(await call(server, 'PATCH', `/api/manual-banks/${bobBank}`, alice, { name: 'Mine' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/manual-banks/${bobBank}`, alice), 404, 'notFound');
      for (const bank of [bobBank, aliceBank])
        await expectAnswer(
          await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, alice, { day: today, entries }),
          404,
          'notFound',
        );
      expect(await listing(server, bob)).toEqual(before);
      expect(await listing(server, alice)).toEqual({ banks: [{ id: aliceBank, name: 'Alice bank' }], accounts: [] });
    });
  });
});
