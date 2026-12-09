import { describe, expect, test } from 'bun:test';
import { servedRoutes } from '../fixtures/api-routes';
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
} from '../fixtures/manual-api';
import { seedEntries } from '../fixtures/manual-data';
import { entryCount, manualServer, userIdOf } from '../fixtures/manual-server';
import { databaseAvailable } from '../fixtures/test-database';

describe.skipIf(!databaseAvailable)('manual banks', () => {
  const shared = manualServer();

  test('the manual bank routes need a session, and a write from a foreign origin answers originRejected', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => route.includes(' /api/manual-banks'));
    expect([...routes].sort()).toEqual([
      'DELETE /api/manual-banks/:id',
      'PATCH /api/manual-banks/:id',
      'POST /api/manual-banks',
      'PUT /api/manual-banks/:id/balances',
    ]);
    const requests: [Method, string, unknown][] = [
      ['POST', '/api/manual-banks', { name: 'Bank' }],
      ['PATCH', `/api/manual-banks/${missing}`, { name: 'Bank' }],
      ['DELETE', `/api/manual-banks/${missing}`, undefined],
      ['PUT', `/api/manual-banks/${missing}/balances`, { day: today, entries: [{ accountId: missing, amountMinor: '1' }] }],
    ];
    for (const [method, path, body] of requests)
      await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
    const cookie = await manualUser(server, 'guard-alice');
    const foreign = await fetch(`${server.base}/api/manual-banks`, {
      method: 'POST',
      headers: { cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bank' }),
    });
    await expectAnswer(foreign, 403, 'originRejected');
    expect((await listing(server, cookie)).banks).toEqual([]);
  });

  test('creates, renames and deletes a bank with its accounts and their entries, and keeps the other banks', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'crud-alice');
    const first = await newBank(server, cookie, ' Trade Republic ');
    const second = await newBank(server, cookie, 'Trade Republic');
    const gone = await newAccount(server, cookie, { bankId: first });
    const kept = await newAccount(server, cookie, { bankId: second, displayName: 'Kept' });
    for (const account of [gone, kept]) await expectAnswer(await putEntry(server, cookie, account, today, { amountMinor: '5' }), 204);
    await expectAnswer(await call(server, 'PATCH', `/api/manual-banks/${second}`, cookie, { name: 'Bausparkasse' }), 204);
    expect((await listing(server, cookie)).banks).toEqual([
      { id: first, name: 'Trade Republic' },
      { id: second, name: 'Bausparkasse' },
    ]);
    await expectAnswer(await call(server, 'DELETE', `/api/manual-banks/${first.toUpperCase()}`, cookie), 204);
    expect(await listing(server, cookie)).toEqual({
      banks: [{ id: second, name: 'Bausparkasse' }],
      accounts: [
        {
          id: kept,
          role: 'owner',
          sharedBy: null,
          bankId: second,
          displayName: 'Kept',
          kind: 'cash',
          currency: 'EUR',
          latest: { day: today, amountMinor: '5', paidInMinor: null },
        },
      ],
    });
    expect(await entryCount(server.sql, [gone, kept])).toBe(1);
    const [access]: { n: number }[] = await server.sql`select count(*)::int as n from manual_account_access where account_id = ${gone}`;
    expect(access?.n).toBe(0);
    await expectAnswer(await call(server, 'DELETE', `/api/manual-banks/${first}`, cookie), 404, 'notFound');
    await expectAnswer(await call(server, 'PATCH', '/api/manual-banks/not-a-guid', cookie, { name: 'x' }), 404, 'notFound');
    await expectAnswer(await call(server, 'DELETE', '/api/manual-banks/not-a-guid', cookie), 404, 'notFound');
  });

  test('a bank name is a trimmed label of 1 to 100 characters without control characters', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'name-alice');
    for (const name of ['', '   ', 'x'.repeat(101), 7, null, undefined, 'a\u0007b'])
      await expectAnswer(await call(server, 'POST', '/api/manual-banks', cookie, { name }), 400, 'nameInvalid');
    const bank = await newBank(server, cookie);
    await expectAnswer(await call(server, 'PATCH', `/api/manual-banks/${bank}`, cookie, { name: '' }), 400, 'nameInvalid');
    await expectAnswer(await call(server, 'POST', '/api/manual-banks', cookie, { name: 'x', extra: 1 }), 400, 'invalidRequest');
    const longest = await newBank(server, cookie, 'x'.repeat(100));
    const literal = await newBank(server, cookie, 'nameInvalid');
    expect((await listing(server, cookie)).banks).toEqual([
      { id: bank, name: 'Trade Republic' },
      { id: longest, name: 'x'.repeat(100) },
      { id: literal, name: 'nameInvalid' },
    ]);
  });

  test('the 21st bank of a user answers manualLimitReached while another user still creates one', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'limit-alice');
    const bob = await manualUser(server, 'limit-bob');
    for (let index = 0; index < 20; index += 1) await newBank(server, cookie, `Bank ${index}`);
    await expectAnswer(await call(server, 'POST', '/api/manual-banks', cookie, { name: 'One more' }), 409, 'manualLimitReached');
    expect((await listing(server, cookie)).banks.length).toBe(20);
    await newBank(server, bob, 'Bob bank');
  });

  test('a batch saves one day for several accounts of the bank, by IDs in either case, and replaces that day', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'batch-alice');
    const bank = await newBank(server, cookie);
    const cash = await newAccount(server, cookie, { bankId: bank });
    const depot = await newAccount(server, cookie, { bankId: bank, displayName: 'Depot', kind: 'securities' });
    await expectAnswer(await putEntry(server, cookie, depot, today, { amountMinor: '1', paidInMinor: '1' }), 204);
    const path = `/api/manual-banks/${bank.toUpperCase()}/balances`;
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
    expect(await entriesOf(server, cookie, depot)).toEqual([{ day: today, amountMinor: '250000', paidInMinor: '200000' }]);
    const loose = await newAccount(server, cookie, { displayName: 'Loose' });
    const overview = await call(server, 'GET', '/api/overview', cookie);
    expect(overview.status).toBe(200);
    expect(((await overview.json()) as { manual: unknown }).manual).toMatchObject([
      {
        bank: { id: bank, name: 'Trade Republic' },
        lastEntryDay: today,
        subtotals: [{ amountMinor: '249995', currency: 'EUR' }],
        items: [
          { kind: 'manual', id: cash, balance: { amountMinor: '-5', currency: 'EUR', day: today }, counted: true },
          {
            kind: 'manual',
            id: depot,
            displayName: 'Depot',
            accountKind: 'securities',
            paidIn: { amountMinor: '200000', currency: 'EUR' },
            counted: true,
          },
        ],
      },
      { bank: null, lastEntryDay: null, subtotals: [], items: [{ kind: 'manual', id: loose, balance: null }] },
    ]);
  });

  test('a batch refuses a bad shape, a repeated account, a bad day and a bad amount, the day first, and writes nothing', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'refuse-alice');
    const bank = await newBank(server, cookie);
    const cash = await newAccount(server, cookie, { bankId: bank });
    const depot = await newAccount(server, cookie, { bankId: bank, kind: 'securities' });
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
    for (const day of [tomorrow, '1899-12-31', '2026-13-01', '2026-02-30', 20261204, undefined])
      await expectAnswer(await call(server, 'PUT', path, cookie, { day, entries: [entry] }), 400, 'dayInvalid');
    await expectAnswer(
      await call(server, 'PUT', path, cookie, { day: tomorrow, entries: [{ ...entry, amountMinor: 1 }] }),
      400,
      'dayInvalid',
    );
    for (const bad of [{ amountMinor: 1 }, { amountMinor: '01' }, { amountMinor: '1000000000000001' }, { paidInMinor: '5' }])
      await expectAnswer(await call(server, 'PUT', path, cookie, { day: today, entries: [{ ...entry, ...bad }] }), 400, 'amountInvalid');
    const mixed = [
      { accountId: depot, amountMinor: '20', paidInMinor: '15' },
      { accountId: cash, amountMinor: '10', paidInMinor: '5' },
    ];
    await expectAnswer(await call(server, 'PUT', path, cookie, { day: today, entries: mixed }), 400, 'amountInvalid');
    await expectAnswer(
      await call(server, 'PUT', path, cookie, { day: today, entries: [{ accountId: depot, amountMinor: '1', paidInMinor: '-1' }] }),
      400,
      'amountInvalid',
    );
    expect(await entryCount(server.sql, [cash, depot])).toBe(0);
  });

  test('a batch naming an account outside the bank or a bank of someone else answers notFound and writes nothing', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'outside-alice');
    const bob = await manualUser(server, 'outside-bob');
    const bank = await newBank(server, cookie);
    const other = await newBank(server, cookie, 'Other');
    const inside = await newAccount(server, cookie, { bankId: bank });
    const outside = await newAccount(server, cookie, { bankId: other });
    const loose = await newAccount(server, cookie, {});
    const bobBank = await newBank(server, bob, 'Bob bank');
    const bobs = await newAccount(server, bob, { bankId: bobBank });
    const viewed = await newAccount(server, bob, { bankId: bobBank, displayName: 'Viewed' });
    await server.sql`insert into manual_account_access (account_id, user_id, role) values (${viewed}, ${await userIdOf(server.sql, 'outside-alice')}, 'viewer')`;
    for (const accountId of [outside, loose, missing, bobs, bobs.toUpperCase(), viewed]) {
      const entries = [
        { accountId: inside, amountMinor: '1' },
        { accountId, amountMinor: '2' },
      ];
      await expectAnswer(await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, cookie, { day: today, entries }), 404, 'notFound');
    }
    const entries = [{ accountId: inside, amountMinor: '1' }];
    for (const bankId of [missing, 'not-a-guid', bobBank])
      await expectAnswer(
        await call(server, 'PUT', `/api/manual-banks/${bankId}/balances`, cookie, { day: today, entries }),
        404,
        'notFound',
      );
    expect(await entryCount(server.sql, [inside, outside, loose, bobs, viewed])).toBe(0);
  });

  test('a batch with a new day on an account at 2000 entries answers manualLimitReached and writes nothing, and a replaced day passes', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'full-alice');
    const bank = await newBank(server, cookie);
    const full = await newAccount(server, cookie, { bankId: bank });
    const depot = await newAccount(server, cookie, { bankId: bank, kind: 'securities' });
    await seedEntries(server.sql, full, 2000);
    const path = `/api/manual-banks/${bank}/balances`;
    const entries = [
      { accountId: depot, amountMinor: '20' },
      { accountId: full, amountMinor: '10' },
    ];
    await expectAnswer(await call(server, 'PUT', path, cookie, { day: today, entries }), 409, 'manualLimitReached');
    expect(await entryCount(server.sql, [full, depot])).toBe(2000);
    await expectAnswer(await call(server, 'PUT', path, cookie, { day: '2000-01-01', entries }), 204);
    expect(await entryCount(server.sql, [full, depot])).toBe(2001);
  });

  test("another user's bank and accounts answer notFound and stay unchanged", async () => {
    const server = shared();
    const alice = await manualUser(server, 'foreign-alice');
    const bob = await manualUser(server, 'foreign-bob');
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
      await expectAnswer(await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, alice, { day: today, entries }), 404, 'notFound');
    expect(await listing(server, bob)).toEqual(before);
    expect(await listing(server, alice)).toEqual({ banks: [{ id: aliceBank, name: 'Alice bank' }], accounts: [] });
  });
});
