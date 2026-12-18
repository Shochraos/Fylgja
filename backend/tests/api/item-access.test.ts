import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { servedRoutes } from '../fixtures/api-routes';
import { call, entriesOf, expectAnswer, type Method, newAccount, newBank, putEntry, today } from '../fixtures/manual-api';
import { expectFailure, expectOk, type Reader, seedDepot, signedIn } from '../fixtures/read-api-data';
import { accessRows, categoryOf, insertAccess, type ShareFixture, shareKinds, sharesPath, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const malformed = 'not-a-uuid';
const notFound = '404 {"error":"notFound"}';
const itemAreas = /^(GET|POST|PUT|PATCH|DELETE) \/api\/(accounts|depots|manual-accounts|manual-banks|categories)\/:id/;

const readRoutes = [
  'GET /api/accounts/:id/bookings',
  'GET /api/accounts/:id/pending',
  'GET /api/accounts/:id/balances',
  'GET /api/accounts/:id/runs',
  'GET /api/accounts/:id/shares',
  'GET /api/depots/:id/statements',
  'GET /api/depots/:id/statements/:statementId',
  'GET /api/depots/:id/latest',
  'GET /api/depots/:id/shares',
  'GET /api/manual-accounts/:id/entries',
  'GET /api/manual-accounts/:id/shares',
];

// Standard base64 of a short byte string; the route answers notFound before it reads the file.
const importFile = 'AAAA';

const writeRoutes = [
  'PATCH /api/accounts/:id',
  'DELETE /api/accounts/:id',
  'POST /api/accounts/:id/shares',
  'PUT /api/accounts/:id/shares/:userId',
  'DELETE /api/accounts/:id/shares/:userId',
  'POST /api/accounts/:id/import',
  'PATCH /api/depots/:id',
  'DELETE /api/depots/:id',
  'POST /api/depots/:id/shares',
  'PUT /api/depots/:id/shares/:userId',
  'DELETE /api/depots/:id/shares/:userId',
  'PATCH /api/categories/:id',
  'DELETE /api/categories/:id',
  'PATCH /api/manual-banks/:id',
  'DELETE /api/manual-banks/:id',
  'PUT /api/manual-banks/:id/balances',
  'PATCH /api/manual-accounts/:id',
  'DELETE /api/manual-accounts/:id',
  'PUT /api/manual-accounts/:id/entries/:day',
  'DELETE /api/manual-accounts/:id/entries/:day',
  'POST /api/manual-accounts/:id/shares',
  'PUT /api/manual-accounts/:id/shares/:userId',
  'DELETE /api/manual-accounts/:id/shares/:userId',
];

interface OwnItems {
  readonly account: string;
  readonly depot: string;
  readonly statement: string;
  readonly manualAccount: string;
  readonly manualBank: string;
  readonly category: string;
}

async function itemRoutes(): Promise<string[]> {
  return (await servedRoutes()).filter((route) => itemAreas.test(route));
}

async function statementOf(sql: SQL, depotId: string): Promise<string> {
  const [row]: { id: string }[] = await sql`select id::text as id from depot_statements where depot_id = ${depotId}`;
  if (row === undefined) throw new Error('no statement');
  return row.id;
}

async function ownItems(fixture: ShareFixture, reader: Reader, manualAccount?: string): Promise<OwnItems> {
  const { server, sql } = fixture;
  const manualBank = await newBank(server, reader.cookie);
  return {
    account: reader.held.accountId,
    depot: reader.held.depotId,
    statement: await statementOf(sql, reader.held.depotId),
    manualAccount: manualAccount ?? (await newAccount(server, reader.cookie, { bankId: manualBank })),
    manualBank,
    category: await categoryOf(server.app.categories, reader.userId),
  };
}

function itemOf(route: string, items: OwnItems): string {
  if (route.includes(' /api/accounts/')) return items.account;
  if (route.includes(' /api/depots/')) return items.depot;
  if (route.includes(' /api/manual-accounts/')) return items.manualAccount;
  if (route.includes(' /api/manual-banks/')) return items.manualBank;
  return items.category;
}

function otherKindOf(route: string, items: OwnItems): string {
  if (route.includes(' /api/accounts/')) return items.depot;
  if (route.includes(' /api/manual-accounts/')) return items.manualBank;
  if (route.includes(' /api/manual-banks/')) return items.manualAccount;
  return items.account;
}

function pathOf(route: string, id: string, statement: string, userId: string): string {
  const template = route.slice(route.indexOf(' ') + 1);
  return template.replace(':id', id).replace(':statementId', statement).replace(':userId', userId).replace(':day', today);
}

function bodyOf(route: string, manualAccount: string): unknown {
  if (route.startsWith('DELETE ')) return undefined;
  if (route.endsWith('/shares')) return { username: 'carol', role: 'viewer' };
  if (route.endsWith('/shares/:userId')) return { role: 'viewer' };
  if (route.endsWith('/balances')) return { day: today, entries: [{ accountId: manualAccount, amountMinor: '100' }] };
  if (route.endsWith('/entries/:day')) return { amountMinor: '100' };
  if (route.endsWith('/import')) return { file: importFile };
  if (route.includes(' /api/categories/') || route.includes(' /api/manual-banks/')) return { name: 'Mine' };
  return { displayName: 'Mine' };
}

async function answer(fixture: ShareFixture, route: string, path: string, cookie: string, body?: unknown): Promise<string> {
  const response = await call(fixture.server, route.split(' ')[0] as Method, path, cookie, body);
  return `${route} ${path} ${response.status} ${await response.text()}`;
}

async function databaseState(sql: SQL): Promise<Record<string, string>> {
  const state: Record<string, string> = {};
  for (const table of [
    'accounts',
    'depots',
    'account_access',
    'depot_access',
    'manual_banks',
    'manual_accounts',
    'manual_account_access',
    'manual_entries',
    'categories',
    'booking_categories',
  ]) {
    const [row]: { rows: string }[] = await sql`
      select coalesce(string_agg(t::text, ';' order by t::text), '') as rows from ${sql(table)} t`;
    state[table] = row?.rows ?? '';
  }
  return state;
}

function viewerReads(fixture: ShareFixture, items: OwnItems, upper: boolean): string[] {
  const id = (value: string) => (upper ? value.toUpperCase() : value);
  return readRoutes
    .filter((route) => !route.endsWith('/shares'))
    .map((route) => pathOf(route, id(itemOf(route, items)), items.statement, fixture.alice.userId));
}

async function itemWrites(fixture: ShareFixture, reader: Reader): Promise<[Method, string, unknown][]> {
  const { server, alice, items } = fixture;
  const category = await categoryOf(server.app.categories, reader.userId);
  const bank = await newBank(server, reader.cookie);
  const manual = items.manualAccount;
  const [booking]: { id: string }[] = await fixture.sql`select id from bookings where account_id = ${items.account}`;
  const shareWrites = shareKinds.flatMap((kind): [Method, string, unknown][] => [
    ['POST', sharesPath(kind, items[kind]), { username: 'carol', role: 'viewer' }],
    ['PUT', `${sharesPath(kind, items[kind])}/${alice.userId}`, { role: 'viewer' }],
    ['DELETE', `${sharesPath(kind, items[kind])}/${alice.userId}`, undefined],
  ]);
  return [
    ['PATCH', `/api/accounts/${items.account}`, { displayName: 'Mine' }],
    ['DELETE', `/api/accounts/${items.account}`, undefined],
    ['POST', `/api/accounts/${items.account}/import`, { file: importFile }],
    ['PATCH', `/api/depots/${items.depot}`, { displayName: 'Mine' }],
    ['DELETE', `/api/depots/${items.depot}`, undefined],
    ['PUT', '/api/categories/assignments', { bookings: [booking?.id], categoryId: category }],
    ['PATCH', `/api/manual-accounts/${manual}`, { displayName: 'Mine' }],
    ['DELETE', `/api/manual-accounts/${manual}`, undefined],
    ['PUT', `/api/manual-accounts/${manual}/entries/${today}`, { amountMinor: '100' }],
    ['DELETE', `/api/manual-accounts/${manual}/entries/${today}`, undefined],
    ['PUT', `/api/manual-banks/${bank}/balances`, { day: today, entries: [{ accountId: manual, amountMinor: '100' }] }],
    ...shareWrites,
  ];
}

async function itemState(fixture: ShareFixture): Promise<unknown> {
  const { server, sql, alice, items } = fixture;
  const access = await Promise.all(shareKinds.map((kind) => accessRows(sql, kind, items[kind])));
  const [names]: { account: string | null; depot: string | null }[] = await sql`
    select (select display_name from accounts where id = ${items.account}) as account,
      (select display_name from depots where id = ${items.depot}) as depot`;
  const [assigned]: { n: number }[] = await sql`select count(*)::int as n from booking_categories`;
  return { access, names, assigned: assigned?.n, entries: await entriesOf(server, alice.cookie, items.manualAccount) };
}

describe.skipIf(!databaseAvailable)('item access', () => {
  test('every item read route answers the same 404 for a foreign, unknown or malformed id or an id of another kind, before checking the query', async () => {
    await withShares(async (fixture) => {
      const { server, alice, bob } = fixture;
      expect((await itemRoutes()).filter((route) => route.startsWith('GET '))).toEqual(readRoutes);
      const own = await ownItems(fixture, alice, fixture.items.manualAccount);
      const foreign = await ownItems(fixture, bob);
      const otherDepot = await seedDepot(fixture.sql, alice, 'other');
      const answers: string[] = [];
      const expected: string[] = [];
      for (const route of readRoutes) {
        for (const upper of [false, true]) {
          const id = itemOf(route, own);
          await expectOk(server, pathOf(route, upper ? id.toUpperCase() : id, own.statement, alice.userId), alice);
        }
        for (const [id, statement] of [
          [itemOf(route, foreign), foreign.statement],
          [missing, own.statement],
          [malformed, own.statement],
          [otherKindOf(route, own), own.statement],
        ] as const) {
          const path = pathOf(route, id, statement, alice.userId);
          answers.push(await answer(fixture, route, path, alice.cookie));
          expected.push(`${route} ${path} ${notFound}`);
        }
      }
      expect(answers).toEqual(expected);
      for (const path of [
        `/api/depots/${own.depot}/statements/${foreign.statement}`,
        `/api/depots/${otherDepot}/statements/${own.statement}`,
        `/api/accounts/${bob.held.accountId}/bookings?limit=0`,
        `/api/accounts/${bob.held.accountId}/balances?from=x`,
        `/api/accounts/${bob.held.accountId}/runs?limit=0`,
        `/api/depots/${bob.held.depotId}/statements?limit=0`,
      ])
        await expectFailure(server, path, alice, 404, 'notFound');
    });
  });

  test('every item write route answers the same 404 for a foreign, unknown or malformed id or an id of another kind with a valid body and changes nothing', async () => {
    await withShares(async (fixture) => {
      const { alice, bob, sql } = fixture;
      const own = await ownItems(fixture, alice, fixture.items.manualAccount);
      const foreign = await ownItems(fixture, bob);
      expect((await itemRoutes()).filter((route) => !route.startsWith('GET '))).toEqual(writeRoutes);
      const before = await databaseState(sql);
      const answers: string[] = [];
      const expected: string[] = [];
      for (const route of writeRoutes) {
        for (const id of [itemOf(route, foreign), missing, malformed, otherKindOf(route, own)]) {
          const path = pathOf(route, id, own.statement, bob.userId);
          answers.push(await answer(fixture, route, path, alice.cookie, bodyOf(route, own.manualAccount)));
          expected.push(`${route} ${path} ${notFound}`);
        }
      }
      expect(answers).toEqual(expected);
      expect(await databaseState(sql)).toEqual(before);
    });
  });

  test('a viewer reads every read route of a shared item like an owner and gets the same 404 on every write route, and nothing changes', async () => {
    await withShares(async (fixture) => {
      const { server, sql, alice, bob, items } = fixture;
      await expectAnswer(await putEntry(server, alice.cookie, items.manualAccount, today, { amountMinor: '500' }), 204);
      for (const kind of shareKinds) await insertAccess(sql, kind, items[kind], bob.userId, 'viewer', alice.userId);
      const own = await ownItems(fixture, alice, items.manualAccount);
      for (const path of viewerReads(fixture, own, false))
        expect(await expectOk(server, path, bob)).toBe(await expectOk(server, path, alice));
      const listed = JSON.parse(await expectOk(server, '/api/accounts', bob)) as { items: { id: string; role: string }[] };
      expect(listed.items.filter((item) => item.role === 'viewer').map((item) => item.id)).toEqual([items.account, items.depot]);
      const writes = await itemWrites(fixture, bob);
      expect(writes.length).toBe(20);
      const before = await itemState(fixture);
      const answers: string[] = [];
      for (const [method, path, body] of writes) {
        const response = await call(server, method, path, bob.cookie, body);
        answers.push(`${method} ${path} ${response.status} ${await response.text()}`);
      }
      expect(answers).toEqual(writes.map(([method, path]) => `${method} ${path} ${notFound}`));
      expect(await itemState(fixture)).toEqual(before);
    });
  });

  test('a revoked share answers notFound on every read route of the item on the next request', async () => {
    await withShares(async (fixture) => {
      const { server, alice, bob, items } = fixture;
      for (const kind of shareKinds) {
        const granted = await call(server, 'POST', sharesPath(kind, items[kind]), alice.cookie, { username: 'bob', role: 'viewer' });
        expect(granted.status).toBe(201);
      }
      const own = await ownItems(fixture, alice, items.manualAccount);
      const reads = [...viewerReads(fixture, own, false), ...viewerReads(fixture, own, true)];
      expect(reads.length).toBe(16);
      for (const path of reads) await expectOk(server, path, bob);
      for (const kind of shareKinds) {
        const path = `${sharesPath(kind, items[kind].toUpperCase())}/${bob.userId.toUpperCase()}`;
        await expectAnswer(await call(server, 'DELETE', path, alice.cookie), 204);
      }
      for (const path of reads) await expectFailure(server, path, bob, 404, 'notFound');
      for (const path of viewerReads(fixture, own, false)) await expectOk(server, path, alice);
    });
  });

  test('a co-owner demoted to viewer loses every write on the next request', async () => {
    await withShares(async (fixture) => {
      const { server, sql, alice, carol, items } = fixture;
      for (const kind of shareKinds)
        await insertAccess(sql, kind, items[kind], carol, kind === 'account' ? 'owner' : 'viewer', alice.userId);
      const reader: Reader = { userId: carol, cookie: await signedIn(server.app, carol), held: alice.held };
      const writes = await itemWrites(fixture, reader);
      const demoted = await call(server, 'PUT', `${sharesPath('account', items.account)}/${carol}`, alice.cookie, { role: 'viewer' });
      await expectAnswer(demoted, 204);
      const before = await itemState(fixture);
      for (const [method, path, body] of writes) await expectAnswer(await call(server, method, path, reader.cookie, body), 404, 'notFound');
      expect(await itemState(fixture)).toEqual(before);
    });
  });
});
