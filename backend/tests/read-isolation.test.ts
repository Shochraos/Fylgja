import { describe, expect, test } from 'bun:test';
import { routeSpecs } from '../src/http/route-table';
import { type ApiServer, withServer } from './fixtures/api-server';
import { forbiddenKeys, type Reader, seedReader } from './fixtures/read-api-data';
import { databaseAvailable } from './fixtures/test-database';

const randomId = '6f1c2d4e-8a9b-4c7d-9e0f-123456789abc';

interface Ids {
  readonly id: string;
  readonly statementId: string;
}

function readRoutes(): readonly string[] {
  return routeSpecs()
    .filter((spec) => spec.method === 'GET' && spec.path.includes(':id'))
    .map((spec) => spec.path);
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

async function status(server: ApiServer, path: string, cookie: string): Promise<string> {
  const response = await server.get(path, cookie);
  return `${path} ${response.status} ${await response.text()}`;
}

describe.skipIf(!databaseAvailable)('read isolation', () => {
  test('every read route answers 404 notFound for a foreign, unknown or malformed id', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const paths = readRoutes();
      expect(paths.length).toBe(7);
      const notFound = '{"error":"notFound"}';
      for (const path of paths) {
        const own = await idsFor(server, alice, path);
        const foreign = await idsFor(server, bob, path);
        expect((await server.get(fill(path, own), alice.cookie)).status).toBe(200);
        for (const ids of [foreign, { ...foreign, id: randomId }, { ...foreign, id: 'not-a-uuid' }]) {
          const target = fill(path, ids);
          expect(await status(server, target, alice.cookie)).toBe(`${target} 404 ${notFound}`);
        }
      }
    });
  });

  test('a statement of another user answers 404 even under an own depot', async () => {
    await withServer(async (server) => {
      const alice = await seedReader(server.app, server.sql, 'alice');
      const bob = await seedReader(server.app, server.sql, 'bob');
      const path = `/api/depots/${alice.held.depotId}/statements/${await statementOf(server, bob.held.depotId)}`;
      expect(await status(server, path, alice.cookie)).toBe(`${path} 404 {"error":"notFound"}`);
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
      for (const path of readRoutes()) await server.get(fill(path, await idsFor(server, alice, path)), alice.cookie);
      expect(server.texts.length).toBe(8);
      for (const text of server.texts) for (const key of forbiddenKeys) expect(text).not.toContain(key);
    });
  });
});
