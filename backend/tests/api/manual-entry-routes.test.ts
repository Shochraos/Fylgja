import { describe, expect, test } from 'bun:test';
import { createManualEntryRoutes } from '../../src/http/manual-entry-routes';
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
  putEntry,
  today,
  tomorrow,
  withManualServer,
} from '../fixtures/manual-api';
import { seedEntries } from '../fixtures/manual-data';
import { databaseAvailable } from '../fixtures/test-database';

test('serves the manual entry routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createManualEntryRoutes(context))).toEqual(['GET /:id/entries', 'PUT /:id/entries/:day', 'DELETE /:id/entries/:day']);
  });
});

describe.skipIf(!databaseAvailable)('manual entry routes', () => {
  test('every route answers signInRequired without a session and a foreign origin with originRejected', async () => {
    await withManualServer(async (server) => {
      const requests: [Method, string, unknown][] = [
        ['GET', `/api/manual-accounts/${missing}/entries`, undefined],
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
      await server.sql`insert into manual_entries (account_id, day, amount_minor, entered_at) values (${account}, '1899-12-31', 1, now())`;
      for (const day of ['0000-01-01', '1899-12-31'])
        await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account}/entries/${day}`, cookie), 404, 'notFound');
      await expectAnswer(await putEntry(server, cookie, 'not-a-guid', today, { amountMinor: '1' }), 404, 'notFound');
      expect(await entriesOf(server, cookie, account)).toEqual([{ day: '1899-12-31', amountMinor: '1', paidInMinor: null }]);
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
});
