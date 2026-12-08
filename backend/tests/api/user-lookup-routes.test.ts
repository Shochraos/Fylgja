import { describe, expect, test } from 'bun:test';
import { type ApiServer, withServer } from '../fixtures/api-server';
import { seedBareUser } from '../fixtures/held-data';
import { expectAnswer } from '../fixtures/manual-api';
import { signedIn } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

interface Lookup {
  readonly server: ApiServer;
  readonly cookie: string;
}

function withLookup(run: (lookup: Lookup) => Promise<void>): Promise<void> {
  return withServer(async (server) => {
    const alice = await seedBareUser(server.sql, 'alice');
    const bob = await seedBareUser(server.sql, 'bob');
    await server.sql`update users set display_name = 'Bob Builder' where id = ${bob}`;
    const dave = await seedBareUser(server.sql, 'dave');
    await server.sql`update users set disabled_at = now() where id = ${dave}`;
    await run({ server, cookie: await signedIn(server.app, alice) });
  });
}

function lookup({ server, cookie }: Lookup, query: string, withCookie = true): Promise<Response> {
  return server.get(`/api/users/lookup${query}`, withCookie ? cookie : undefined);
}

describe.skipIf(!databaseAvailable)('GET /api/users/lookup', () => {
  test('finds an enabled user by exact username regardless of case, the caller included', async () => {
    await withLookup(async (context) => {
      for (const query of ['?username=bob', '?username=BoB', '?username=%20bob%20', '?username=bob&username=alice']) {
        const response = await lookup(context, query);
        expect(`${query} ${response.status}`).toBe(`${query} 200`);
        expect(await response.json()).toEqual({ username: 'bob', displayName: 'Bob Builder' });
      }
      const self = await lookup(context, '?username=alice');
      expect(await self.json()).toEqual({ username: 'alice', displayName: 'alice' });
    });
  });

  test('a disabled, unknown or near-match username answers userNotFound', async () => {
    await withLookup(async (context) => {
      for (const query of ['?username=dave', '?username=nobody', '?username=bo', '?username=bob_', '?username=%25'])
        await expectAnswer(await lookup(context, query), 404, 'userNotFound');
    });
  });

  test('a missing, empty or over-long username answers invalidRequest', async () => {
    await withLookup(async (context) => {
      for (const query of ['', '?username=', '?username=%20%20', `?username=${'b'.repeat(65)}`, '?name=bob'])
        await expectAnswer(await lookup(context, query), 400, 'invalidRequest');
    });
  });

  test('without a session it answers signInRequired before checking the query', async () => {
    await withLookup(async (context) => {
      await expectAnswer(await lookup(context, '?username=bob', false), 401, 'signInRequired');
      await expectAnswer(await lookup(context, '', false), 401, 'signInRequired');
    });
  });
});
