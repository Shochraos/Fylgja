import { describe, expect, test } from 'bun:test';
import type { ShareKind } from '../../src/access/share-rules';
import { createApi } from '../../src/http/api';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { call, entriesOf, expectAnswer, type Method, newBank, putEntry, today } from '../fixtures/manual-api';
import { expectFailure, expectOk, forbiddenKeys, type Reader, seedReader, signedIn } from '../fixtures/read-api-data';
import { accessRows, categoryOf, insertAccess, type ShareFixture, shareKinds, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const randomId = '6f1c2d4e-8a9b-4c7d-9e0f-123456789abc';

interface Ids {
  readonly id: string;
  readonly statementId: string;
}

function readRoutes(): Promise<readonly string[]> {
  return withOfflineContext((context) =>
    routeKeys(createApi(context))
      .filter((route) => /^GET \/api\/(accounts|depots)\/:id\//.test(route))
      .map((route) => route.slice('GET '.length)),
  );
}

async function statementOf(server: ApiServer, depotId: string): Promise<string> {
  const [row]: { id: string }[] = await server.sql`select id::text as id from depot_statements where depot_id = ${depotId}`;
  if (row === undefined) throw new Error('no statement');
  return row.id;
}

async function idsFor(server: ApiServer, reader: Reader, path: string): Promise<Ids> {
  if (!path.startsWith('/api/depots/')) return { id: reader.held.accountId, statementId: '1' };
  return { id: reader.held.depotId, statementId: await statementOf(server, reader.held.depotId) };
}

function fill(path: string, { id, statementId }: Ids): string {
  return path.replace(':id', id).replace(':statementId', statementId);
}

const sharesBases: Readonly<Record<ShareKind, string>> = {
  account: '/api/accounts',
  depot: '/api/depots',
  manualAccount: '/api/manual-accounts',
};

function sharesOf(kind: ShareKind, itemId: string): string {
  return `${sharesBases[kind]}/${itemId}/shares`;
}

async function itemReads(fixture: ShareFixture, upper: boolean): Promise<string[]> {
  const { server, alice, items } = fixture;
  const id = (value: string) => (upper ? value.toUpperCase() : value);
  const paths: string[] = [];
  for (const path of await readRoutes()) {
    if (path.endsWith('/shares')) continue;
    const ids = await idsFor(server, alice, path);
    paths.push(fill(path, { ...ids, id: id(ids.id) }));
  }
  return [...paths, `/api/manual-accounts/${id(items.manualAccount)}/entries`];
}

async function bookingOf(fixture: ShareFixture): Promise<string> {
  const [row]: { id: string }[] = await fixture.sql`select id from bookings where account_id = ${fixture.items.account}`;
  if (row === undefined) throw new Error('no booking');
  return row.id;
}

async function itemWrites(fixture: ShareFixture, reader: Reader): Promise<[Method, string, unknown][]> {
  const { server, alice, items } = fixture;
  const category = await categoryOf(server.app.categories, reader.userId);
  const bank = await newBank(server, reader.cookie);
  const manual = items.manualAccount;
  const shareWrites = shareKinds.flatMap((kind): [Method, string, unknown][] => [
    ['POST', sharesOf(kind, items[kind]), { username: 'carol', role: 'viewer' }],
    ['PUT', `${sharesOf(kind, items[kind])}/${alice.userId}`, { role: 'viewer' }],
    ['DELETE', `${sharesOf(kind, items[kind])}/${alice.userId}`, undefined],
  ]);
  return [
    ['PATCH', `/api/accounts/${items.account}`, { displayName: 'Mine' }],
    ['DELETE', `/api/accounts/${items.account}`, undefined],
    ['PATCH', `/api/depots/${items.depot}`, { displayName: 'Mine' }],
    ['DELETE', `/api/depots/${items.depot}`, undefined],
    ['PUT', '/api/categories/assignments', { bookings: [await bookingOf(fixture)], categoryId: category }],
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

describe.skipIf(!databaseAvailable)('read isolation', () => {
  test('every read route answers 404 notFound for a foreign, unknown or malformed id', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const paths = await readRoutes();
      expect(paths.length).toBe(9);
      for (const path of paths) {
        const own = await idsFor(server, alice, path);
        const foreign = await idsFor(server, bob, path);
        await expectOk(server, fill(path, own), alice);
        for (const ids of [foreign, { ...foreign, id: randomId }, { ...foreign, id: 'not-a-uuid' }]) {
          await expectFailure(server, fill(path, ids), alice, 404, 'notFound');
        }
      }
    });
  });

  test('a statement of another user answers 404 even under an own depot', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const path = `/api/depots/${alice.held.depotId}/statements/${await statementOf(server, bob.held.depotId)}`;
      await expectFailure(server, path, alice, 404, 'notFound');
    });
  });

  test('GET /api/accounts lists only the items the user has access to', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      for (const reader of [alice, bob]) {
        const body = (await (await server.get('/api/accounts', reader.cookie)).json()) as { items: { kind: string; id: string }[] };
        expect(body.items.map(({ kind, id }) => `${kind} ${id}`)).toEqual([
          `account ${reader.held.accountId}`,
          `depot ${reader.held.depotId}`,
        ]);
      }
    });
  });

  test('no read response carries internal matching or run fields', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      await server.get('/api/accounts', alice.cookie);
      for (const path of await readRoutes()) await server.get(fill(path, await idsFor(server, alice, path)), alice.cookie);
      expect(server.texts.length).toBe(10);
      for (const text of server.texts) for (const key of forbiddenKeys) expect(text).not.toContain(key);
    });
  });

  test('a revoked share answers notFound on every read route of the item on the next request', async () => {
    await withShares(async (fixture) => {
      const { server, alice, bob, items } = fixture;
      for (const kind of shareKinds) {
        const granted = await call(server, 'POST', sharesOf(kind, items[kind]), alice.cookie, { username: 'bob', role: 'viewer' });
        expect(granted.status).toBe(201);
      }
      const reads = [...(await itemReads(fixture, false)), ...(await itemReads(fixture, true))];
      expect(reads.length).toBe(16);
      for (const path of reads) await expectOk(server, path, bob);
      for (const kind of shareKinds) {
        const path = `${sharesOf(kind, items[kind].toUpperCase())}/${bob.userId.toUpperCase()}`;
        await expectAnswer(await call(server, 'DELETE', path, alice.cookie), 204);
      }
      for (const path of reads) await expectFailure(server, path, bob, 404, 'notFound');
      for (const path of await itemReads(fixture, false)) await expectOk(server, path, alice);
    });
  });

  test('a viewer gets notFound on every write route of a shared item and nothing changes', async () => {
    await withShares(async (fixture) => {
      const { server, sql, alice, bob, items } = fixture;
      await expectAnswer(await putEntry(server, alice.cookie, items.manualAccount, today, { amountMinor: '500' }), 204);
      for (const kind of shareKinds) await insertAccess(sql, kind, items[kind], bob.userId, 'viewer', alice.userId);
      const writes = await itemWrites(fixture, bob);
      expect(writes.length).toBe(19);
      const before = await itemState(fixture);
      const answers: string[] = [];
      for (const [method, path, body] of writes) {
        const response = await call(server, method, path, bob.cookie, body);
        answers.push(`${method} ${path} ${response.status} ${await response.text()}`);
      }
      expect(answers).toEqual(writes.map(([method, path]) => `${method} ${path} 404 {"error":"notFound"}`));
      expect(await itemState(fixture)).toEqual(before);
    });
  });

  test('a co-owner demoted to viewer loses every write on the next request', async () => {
    await withShares(async (fixture) => {
      const { server, sql, alice, carol, items } = fixture;
      for (const kind of shareKinds)
        await insertAccess(sql, kind, items[kind], carol, kind === 'account' ? 'owner' : 'viewer', alice.userId);
      const reader: Reader = { userId: carol, cookie: await signedIn(server.app, carol), held: alice.held };
      const writes = await itemWrites(fixture, reader);
      const demoted = await call(server, 'PUT', `${sharesOf('account', items.account)}/${carol}`, alice.cookie, { role: 'viewer' });
      await expectAnswer(demoted, 204);
      const before = await itemState(fixture);
      for (const [method, path, body] of writes) await expectAnswer(await call(server, method, path, reader.cookie, body), 404, 'notFound');
      expect(await itemState(fixture)).toEqual(before);
    });
  });
});
