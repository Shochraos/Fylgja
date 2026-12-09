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

describe.skipIf(!databaseAvailable)('manual accounts', () => {
  const shared = manualServer();

  test('the manual account and entry routes need a session, and a write from a foreign origin answers originRejected', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => /^\w+ \/api\/manual-accounts(\/:id(\/entries(\/:day)?)?)?$/.test(route));
    expect([...routes].sort()).toEqual([
      'DELETE /api/manual-accounts/:id',
      'DELETE /api/manual-accounts/:id/entries/:day',
      'GET /api/manual-accounts',
      'GET /api/manual-accounts/:id/entries',
      'PATCH /api/manual-accounts/:id',
      'POST /api/manual-accounts',
      'PUT /api/manual-accounts/:id/entries/:day',
    ]);
    const requests: [Method, string, unknown][] = [
      ['GET', '/api/manual-accounts', undefined],
      ['POST', '/api/manual-accounts', { displayName: 'Cash', kind: 'cash', currency: 'EUR' }],
      ['PATCH', `/api/manual-accounts/${missing}`, { displayName: 'Cash' }],
      ['DELETE', `/api/manual-accounts/${missing}`, undefined],
      ['GET', `/api/manual-accounts/${missing}/entries`, undefined],
      ['PUT', `/api/manual-accounts/${missing}/entries/${today}`, { amountMinor: '1' }],
      ['DELETE', `/api/manual-accounts/${missing}/entries/${today}`, undefined],
    ];
    for (const [method, path, body] of requests)
      await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
    const cookie = await manualUser(server, 'guard-alice');
    const account = await newAccount(server, cookie, {});
    const foreign = (path: string, method: string, body: unknown) =>
      fetch(`${server.base}${path}`, {
        method,
        headers: { cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    await expectAnswer(
      await foreign('/api/manual-accounts', 'POST', { displayName: 'Cash', kind: 'cash', currency: 'EUR' }),
      403,
      'originRejected',
    );
    await expectAnswer(
      await foreign(`/api/manual-accounts/${account}/entries/${today}`, 'PUT', { amountMinor: '1' }),
      403,
      'originRejected',
    );
    expect((await listing(server, cookie)).accounts.map(({ id }) => id)).toEqual([account]);
    expect(await entriesOf(server, cookie, account)).toEqual([]);
  });

  test('creates accounts of the five kinds under an own bank or under none and lists them in creation order', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'create-alice');
    const bank = await newBank(server, cookie);
    const depot = await newAccount(server, cookie, { bankId: bank.toUpperCase(), displayName: ' Depot ', kind: 'securities' });
    const card = await newAccount(server, cookie, { bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD' });
    const wallet = await newAccount(server, cookie, {});
    const giro = await newAccount(server, cookie, { bankId: bank, displayName: 'G'.repeat(100), kind: 'checking' });
    const savings = await newAccount(server, cookie, { displayName: 'displayNameInvalid', kind: 'savings', currency: 'CHF' });
    const owned = { role: 'owner', sharedBy: null, latest: null } as const;
    expect(await listing(server, cookie)).toEqual({
      banks: [{ id: bank, name: 'Trade Republic' }],
      accounts: [
        { id: depot, ...owned, bankId: bank, displayName: 'Depot', kind: 'securities', currency: 'EUR' },
        { id: card, ...owned, bankId: null, displayName: 'Card', kind: 'creditCard', currency: 'USD' },
        { id: wallet, ...owned, bankId: null, displayName: 'Cash', kind: 'cash', currency: 'EUR' },
        { id: giro, ...owned, bankId: bank, displayName: 'G'.repeat(100), kind: 'checking', currency: 'EUR' },
        { id: savings, ...owned, bankId: null, displayName: 'displayNameInvalid', kind: 'savings', currency: 'CHF' },
      ],
    });
  });

  test('a new account answers the reason of its first invalid field and writes nothing', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'invalid-alice');
    const bob = await manualUser(server, 'invalid-bob');
    const bobBank = await newBank(server, bob);
    const valid = { displayName: 'Cash', kind: 'cash', currency: 'EUR' };
    const cases: [Record<string, unknown>, number, string][] = [
      [{ displayName: '' }, 400, 'displayNameInvalid'],
      [{ displayName: '   ' }, 400, 'displayNameInvalid'],
      [{ displayName: 'x'.repeat(101) }, 400, 'displayNameInvalid'],
      [{ displayName: 'Trade\u0007Republic' }, 400, 'displayNameInvalid'],
      [{ displayName: 42 }, 400, 'displayNameInvalid'],
      [{ displayName: undefined }, 400, 'displayNameInvalid'],
      [{ displayName: '', kind: 'other', currency: 'eur' }, 400, 'displayNameInvalid'],
      [{ kind: 'other', currency: 'eur' }, 400, 'kindInvalid'],
      [{ kind: undefined }, 400, 'kindInvalid'],
      [{ kind: 'loan' }, 400, 'kindInvalid'],
      [{ kind: 'Checking' }, 400, 'kindInvalid'],
      [{ kind: null }, 400, 'kindInvalid'],
      [{ kind: 1 }, 400, 'kindInvalid'],
      [{ currency: 'eur' }, 400, 'currencyInvalid'],
      [{ currency: 'EU' }, 400, 'currencyInvalid'],
      [{ currency: 'EURO' }, 400, 'currencyInvalid'],
      [{ currency: '' }, 400, 'currencyInvalid'],
      [{ currency: 1 }, 400, 'currencyInvalid'],
      [{ currency: undefined }, 400, 'currencyInvalid'],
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

  test('a user holds at most 50 manual accounts, and one balance batch takes all 50', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'limit-alice');
    const bob = await manualUser(server, 'limit-bob');
    const bank = await newBank(server, cookie);
    const accounts: string[] = [];
    for (let index = 0; index < 50; index += 1)
      accounts.push(await newAccount(server, cookie, { bankId: bank, displayName: `Cash ${index}` }));
    const body = { displayName: 'One more', kind: 'cash', currency: 'EUR' };
    await expectAnswer(await call(server, 'POST', '/api/manual-accounts', cookie, body), 409, 'manualLimitReached');
    await newAccount(server, bob, body);
    const entries = accounts.map((accountId, index) => ({ accountId, amountMinor: String(index) }));
    const oneTooMany = [...entries, { accountId: missing, amountMinor: '50' }];
    await expectAnswer(
      await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, cookie, { day: today, entries: oneTooMany }),
      400,
      'invalidRequest',
    );
    expect((await listing(server, cookie)).accounts.every(({ latest }) => latest === null)).toBe(true);
    await expectAnswer(await call(server, 'PUT', `/api/manual-banks/${bank}/balances`, cookie, { day: today, entries }), 204);
    const listed = await listing(server, cookie);
    expect(listed.accounts.map(({ id, latest }) => [id, latest?.amountMinor])).toEqual(accounts.map((id, index) => [id, String(index)]));
  });

  test('changes the name and the kind of an account and deletes it with its entries only', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'change-alice');
    const account = await newAccount(server, cookie, {});
    const kept = await newAccount(server, cookie, { displayName: 'Kept' });
    const path = `/api/manual-accounts/${account}`;
    await expectAnswer(await call(server, 'PATCH', path, cookie, {}), 204);
    const named = async () => (await listing(server, cookie)).accounts.map(({ displayName, kind }) => ({ displayName, kind }));
    await expectAnswer(await call(server, 'PATCH', path, cookie, { displayName: 'Daily' }), 204);
    expect((await named())[0]).toEqual({ displayName: 'Daily', kind: 'cash' });
    await expectAnswer(await call(server, 'PATCH', path, cookie, { kind: 'savings' }), 204);
    expect(await named()).toEqual([
      { displayName: 'Daily', kind: 'savings' },
      { displayName: 'Kept', kind: 'cash' },
    ]);
    await expectAnswer(await call(server, 'PATCH', path, cookie, { displayName: 'Card', kind: 'creditCard' }), 204);
    const refusals: [unknown, string][] = [
      [{ displayName: '' }, 'displayNameInvalid'],
      [{ kind: 'loan' }, 'kindInvalid'],
      [{ kind: 'depot' }, 'kindInvalid'],
      [{ kind: null }, 'kindInvalid'],
      [{ currency: 'USD' }, 'invalidRequest'],
    ];
    for (const [body, reason] of refusals) await expectAnswer(await call(server, 'PATCH', path, cookie, body), 400, reason);
    expect(await named()).toEqual([
      { displayName: 'Card', kind: 'creditCard' },
      { displayName: 'Kept', kind: 'cash' },
    ]);
    for (const id of [account, kept]) await expectAnswer(await putEntry(server, cookie, id, today, { amountMinor: '1' }), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account.toUpperCase()}`, cookie), 204);
    await expectAnswer(await call(server, 'DELETE', path, cookie), 404, 'notFound');
    await expectAnswer(await call(server, 'GET', `${path}/entries`, cookie), 404, 'notFound');
    expect(await entryCount(server.sql, [account])).toBe(0);
    const [access]: { n: number }[] = await server.sql`select count(*)::int as n from manual_account_access where account_id = ${account}`;
    expect(access?.n).toBe(0);
    expect(await entriesOf(server, cookie, kept)).toEqual([{ day: today, amountMinor: '1', paidInMinor: null }]);
  });

  test("another user's account and its entries answer notFound and stay unchanged", async () => {
    const server = shared();
    const alice = await manualUser(server, 'foreign-alice');
    const bob = await manualUser(server, 'foreign-bob');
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
    for (const id of [missing, 'not-a-guid']) {
      await expectAnswer(await call(server, 'PATCH', `/api/manual-accounts/${id}`, alice, { displayName: 'Mine' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${id}`, alice), 404, 'notFound');
    }
    expect(await listing(server, bob)).toEqual(before);
    expect(await entriesOf(server, bob, account)).toEqual([{ day: today, amountMinor: '7', paidInMinor: '5' }]);
    expect(await listing(server, alice)).toEqual({ banks: [], accounts: [] });
  });

  test('a kind other than securities hides the stored paid-in from every read until the kind is securities again', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'kind-alice');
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
    const hidden = { day: today, amountMinor: '1000', paidInMinor: null };
    for (const kind of ['cash', 'checking', 'savings', 'creditCard']) {
      await expectAnswer(await call(server, 'PATCH', path, cookie, { kind }), 204);
      expect(await reads()).toEqual({ latest: hidden, entries: [hidden], paidIn: null, gain: null });
    }
    await expectAnswer(await call(server, 'PATCH', path, cookie, { kind: 'securities' }), 204);
    const shown = { day: today, amountMinor: '1000', paidInMinor: '900' };
    expect(await reads()).toEqual({
      latest: shown,
      entries: [shown],
      paidIn: { amountMinor: '900', currency: 'EUR' },
      gain: { amountMinor: '100', currency: 'EUR' },
    });
  });

  test("the listing shows every readable account with its newest entry, a viewer row with its sharer and no bank, and never the owner's bank", async () => {
    const server = shared();
    const alice = await manualUser(server, 'list-alice');
    const bob = await manualUser(server, 'list-bob');
    const late = await newBank(server, alice, 'Late');
    const bobBank = await newBank(server, bob, 'Bob bank');
    const shared1 = await newAccount(server, bob, { bankId: bobBank, displayName: 'Broker', kind: 'securities' });
    const unnamed = await newAccount(server, bob, { displayName: 'Unnamed' });
    await newAccount(server, bob, { displayName: 'Hidden' });
    const depot = await newAccount(server, alice, { bankId: late, displayName: 'Depot', kind: 'securities' });
    await expectAnswer(await putEntry(server, bob, shared1, today, { amountMinor: '700', paidInMinor: '500' }), 204);
    await expectAnswer(await putEntry(server, bob, shared1, '2026-11-01', { amountMinor: '600' }), 204);
    await expectAnswer(
      await putEntry(server, alice, depot, '2026-11-30', { amountMinor: '-999999999999999', paidInMinor: '1000000000000000' }),
      204,
    );
    const aliceId = await userIdOf(server.sql, 'list-alice');
    const bobId = await userIdOf(server.sql, 'list-bob');
    await server.sql`insert into manual_account_access (account_id, user_id, role, granted_by) values (${shared1}, ${aliceId}, 'viewer', ${bobId})`;
    await server.sql`insert into manual_account_access (account_id, user_id, role) values (${unnamed}, ${aliceId}, 'viewer')`;
    const response = await call(server, 'GET', '/api/manual-accounts', alice);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      banks: [{ id: late, name: 'Late' }],
      accounts: [
        {
          id: shared1,
          role: 'viewer',
          sharedBy: { username: 'list-bob', displayName: 'list-bob' },
          bankId: null,
          displayName: 'Broker',
          kind: 'securities',
          currency: 'EUR',
          latest: { day: today, amountMinor: '700', paidInMinor: '500' },
        },
        { id: unnamed, role: 'viewer', sharedBy: null, bankId: null, displayName: 'Unnamed', kind: 'cash', currency: 'EUR', latest: null },
        {
          id: depot,
          role: 'owner',
          sharedBy: null,
          bankId: late,
          displayName: 'Depot',
          kind: 'securities',
          currency: 'EUR',
          latest: { day: '2026-11-30', amountMinor: '-999999999999999', paidInMinor: '1000000000000000' },
        },
      ],
    });
    expect(text).not.toContain(bobBank);
    expect((await listing(server, bob)).accounts).toMatchObject([
      { id: shared1, role: 'owner', sharedBy: null, bankId: bobBank },
      { id: unnamed, role: 'owner', sharedBy: null, bankId: null },
      { role: 'owner', displayName: 'Hidden' },
    ]);
  });

  test('puts, replaces, lists and deletes entries by day, newest first, by an ID in either case', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'entries-alice');
    const depot = await newAccount(server, cookie, { kind: 'securities' });
    const empty = await newAccount(server, cookie, { kind: 'checking' });
    await expectAnswer(await putEntry(server, cookie, depot, '2026-11-30', { amountMinor: '1000', paidInMinor: '900' }), 204);
    await expectAnswer(await putEntry(server, cookie, depot, today, { amountMinor: '-1' }), 204);
    await expectAnswer(await putEntry(server, cookie, depot.toUpperCase(), today, { amountMinor: '1200', paidInMinor: null }), 204);
    await expectAnswer(await putEntry(server, cookie, depot, '2026-09-30', { amountMinor: '-4' }), 204);
    expect(await entriesOf(server, cookie, depot)).toEqual([
      { day: today, amountMinor: '1200', paidInMinor: null },
      { day: '2026-11-30', amountMinor: '1000', paidInMinor: '900' },
      { day: '2026-09-30', amountMinor: '-4', paidInMinor: null },
    ]);
    const response = await call(server, 'GET', `/api/manual-accounts/${empty}/entries`, cookie);
    expect(await response.json()).toEqual({ entries: [] });
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${depot}/entries/2026-11-30`, cookie), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${depot}/entries/2026-11-30`, cookie), 404, 'notFound');
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${depot.toUpperCase()}/entries/2026-09-30`, cookie), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${depot}/entries/not-a-day`, cookie), 404, 'notFound');
    expect(await entriesOf(server, cookie, depot)).toEqual([{ day: today, amountMinor: '1200', paidInMinor: null }]);
  });

  test('an entry day is a calendar date from 1900-01-01 up to today', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'day-alice');
    const account = await newAccount(server, cookie, {});
    for (const day of ['2026-13-01', '2026-02-29', '2021-02-29', '20261204', 'today']) {
      await expectAnswer(await putEntry(server, cookie, account, day, { amountMinor: '1' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account}/entries/${day}`, cookie), 404, 'notFound');
    }
    for (const day of [tomorrow, '1899-12-31'])
      await expectAnswer(await putEntry(server, cookie, account, day, { amountMinor: '1' }), 400, 'dayInvalid');
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account}/entries/${tomorrow}`, cookie), 404, 'notFound');
    for (const day of ['1900-01-01', '2020-02-29'])
      await expectAnswer(await putEntry(server, cookie, account, day, { amountMinor: '2' }), 204);
    await server.sql`insert into manual_entries (account_id, day, amount_minor, entered_at) values (${account}, '1899-12-31', 1, now())`;
    for (const day of ['0000-01-01', '1899-12-31'])
      await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${account}/entries/${day}`, cookie), 404, 'notFound');
    await expectAnswer(await putEntry(server, cookie, 'not-a-guid', today, { amountMinor: '1' }), 404, 'notFound');
    expect(await entriesOf(server, cookie, account)).toEqual([
      { day: '2020-02-29', amountMinor: '2', paidInMinor: null },
      { day: '1900-01-01', amountMinor: '2', paidInMinor: null },
      { day: '1899-12-31', amountMinor: '1', paidInMinor: null },
    ]);
  });

  test('an entry amount is a canonical decimal string of at most 10^15 in size, and a paid-in amount is not negative and needs a securities account', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'amount-alice');
    const cash = await newAccount(server, cookie, {});
    const depot = await newAccount(server, cookie, { kind: 'securities' });
    const refusedAmounts: unknown[] = [
      12345,
      null,
      '-0',
      '007',
      '+5',
      ' 5',
      '5 ',
      '1.5',
      '1e3',
      '',
      '5\n',
      '５',
      '1000000000000001',
      '-1000000000000001',
    ];
    const refused: [string, unknown][] = [
      [cash, {}],
      ...refusedAmounts.map((amountMinor): [string, unknown] => [cash, { amountMinor }]),
      [cash, { amountMinor: '1', paidInMinor: '1' }],
      ...[-1, '-1', '1.0', 7, '01', '1000000000000001'].map((paidInMinor): [string, unknown] => [depot, { amountMinor: '1', paidInMinor }]),
    ];
    for (const [account, body] of refused) await expectAnswer(await putEntry(server, cookie, account, today, body), 400, 'amountInvalid');
    await expectAnswer(await putEntry(server, cookie, cash, today, { amountMinor: '1', extra: 1 }), 400, 'invalidRequest');
    expect([await entriesOf(server, cookie, cash), await entriesOf(server, cookie, depot)]).toEqual([[], []]);
    await expectAnswer(await putEntry(server, cookie, cash, today, { amountMinor: '1000000000000000' }), 204);
    await expectAnswer(await putEntry(server, cookie, cash, '2026-12-01', { amountMinor: '-1000000000000000', paidInMinor: null }), 204);
    await expectAnswer(await putEntry(server, cookie, depot, today, { amountMinor: '0', paidInMinor: '0' }), 204);
    await expectAnswer(
      await putEntry(server, cookie, depot, '2026-12-01', { amountMinor: '-12345', paidInMinor: '1000000000000000' }),
      204,
    );
    expect([await entriesOf(server, cookie, cash), await entriesOf(server, cookie, depot)]).toEqual([
      [
        { day: today, amountMinor: '1000000000000000', paidInMinor: null },
        { day: '2026-12-01', amountMinor: '-1000000000000000', paidInMinor: null },
      ],
      [
        { day: today, amountMinor: '0', paidInMinor: '0' },
        { day: '2026-12-01', amountMinor: '-12345', paidInMinor: '1000000000000000' },
      ],
    ]);
  });

  test('a new day on an account with 2000 entries answers manualLimitReached, and a replaced day passes', async () => {
    const server = shared();
    const cookie = await manualUser(server, 'entry-limit-alice');
    const account = await newAccount(server, cookie, {});
    await seedEntries(server.sql, account, 2000);
    await expectAnswer(await putEntry(server, cookie, account, today, { amountMinor: '1' }), 409, 'manualLimitReached');
    await expectAnswer(await putEntry(server, cookie, account, '2000-01-01', { amountMinor: '2' }), 204);
    const entries = await entriesOf(server, cookie, account);
    expect(entries.length).toBe(2000);
    expect(entries.at(-1)).toEqual({ day: '2000-01-01', amountMinor: '2', paidInMinor: null });
  });

  test('a viewer reads the entries of a manual account but cannot change it', async () => {
    const server = shared();
    const alice = await manualUser(server, 'viewer-alice');
    const bob = await manualUser(server, 'viewer-bob');
    const account = await newAccount(server, alice, { kind: 'securities' });
    await expectAnswer(await putEntry(server, alice, account, today, { amountMinor: '7', paidInMinor: '5' }), 204);
    const viewer = await userIdOf(server.sql, 'viewer-bob');
    await server.sql`insert into manual_account_access (account_id, user_id, role) values (${account}, ${viewer}, 'viewer')`;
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
