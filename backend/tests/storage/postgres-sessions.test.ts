import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { newSessionToken } from '../../src/auth/session-token';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresSessionStore } from '../../src/storage/postgres-sessions';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const day = 86_400_000;
const start = new Date('2026-12-01T00:00:00.000Z');

function at(ms: number): Date {
  return new Date(start.getTime() + ms);
}

async function seedUser(sql: SQL, username: string): Promise<string> {
  const [row]: { id: string }[] = await sql`
    insert into users (username, display_name, created_at, updated_at)
    values (${username}, ${username}, now(), now()) returning id`;
  if (!row) throw new Error('no user');
  return row.id;
}

async function withSessions(run: (store: PostgresSessionStore, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(new PostgresSessionStore(db), sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function expiryOf(sql: SQL, id: string): Promise<Date | undefined> {
  const [row]: { expires_at: Date }[] = await sql`select expires_at from sessions where id = ${id}`;
  return row?.expires_at;
}

async function sessionIds(sql: SQL): Promise<string[]> {
  const rows: { id: string }[] = await sql`select id from sessions order by created_at, id`;
  return rows.map((row) => row.id);
}

describe.skipIf(!databaseAvailable)('PostgresSessionStore', () => {
  test('creates a session and finds it by token hash', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const { hash } = newSessionToken();
      const session = await store.create(userId, hash, start);
      expect(session).toEqual({ id: expect.any(String), userId, createdAt: start, lastSeenAt: start });
      expect(await store.findByHash(hash)).toEqual(session);
      expect(await expiryOf(sql, session.id)).toEqual(at(7 * day));
    });
  });

  test('misses an unknown hash', async () => {
    await withSessions(async (store) => {
      expect(await store.findByHash(newSessionToken().hash)).toBeUndefined();
    });
  });

  test('rejects a duplicate token hash', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const { hash } = newSessionToken();
      await store.create(userId, hash, start);
      await expect(store.create(userId, hash, at(1))).rejects.toThrow();
      expect(await sessionIds(sql)).toHaveLength(1);
    });
  });

  test('touch moves last seen and keeps expiry at the earlier limit', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const { hash } = newSessionToken();
      const { id } = await store.create(userId, hash, start);
      await store.touch(id, at(5 * day));
      expect(await store.findByHash(hash)).toMatchObject({ createdAt: start, lastSeenAt: at(5 * day) });
      expect(await expiryOf(sql, id)).toEqual(at(12 * day));
      await store.touch(id, at(27 * day));
      expect(await expiryOf(sql, id)).toEqual(at(30 * day));
    });
  });

  test('finds an expired session regardless of expiry', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const { hash } = newSessionToken();
      const session = await store.create(userId, hash, at(-60 * day));
      expect(await store.findByHash(hash)).toEqual(session);
    });
  });

  test('touch, remove and removeAllForUser are no-ops for a non-uuid id', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const session = await store.create(userId, newSessionToken().hash, start);
      await store.touch('not-a-uuid', at(day));
      await store.remove('not-a-uuid');
      await store.removeAllForUser('not-a-uuid');
      expect(await sessionIds(sql)).toEqual([session.id]);
      expect(await expiryOf(sql, session.id)).toEqual(at(7 * day));
    });
  });

  test('removeAllForUser with a non-uuid kept id revokes every session of the user', async () => {
    await withSessions(async (store, sql) => {
      const alice = await seedUser(sql, 'alice');
      const bob = await seedUser(sql, 'bob');
      await store.create(alice, newSessionToken().hash, start);
      await store.create(alice, newSessionToken().hash, at(1));
      const other = await store.create(bob, newSessionToken().hash, at(2));
      await store.removeAllForUser(alice, 'not-a-uuid');
      expect(await sessionIds(sql)).toEqual([other.id]);
    });
  });

  test('removes one session', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const first = await store.create(userId, newSessionToken().hash, start);
      const second = await store.create(userId, newSessionToken().hash, at(1));
      await store.remove(first.id);
      expect(await sessionIds(sql)).toEqual([second.id]);
    });
  });

  test('removeAllForUser keeps the excepted session and other users', async () => {
    await withSessions(async (store, sql) => {
      const alice = await seedUser(sql, 'alice');
      const bob = await seedUser(sql, 'bob');
      await store.create(alice, newSessionToken().hash, start);
      const kept = await store.create(alice, newSessionToken().hash, at(1));
      await store.create(alice, newSessionToken().hash, at(2));
      const other = await store.create(bob, newSessionToken().hash, at(3));
      await store.removeAllForUser(alice, kept.id);
      expect(await sessionIds(sql)).toEqual([kept.id, other.id]);
      await store.removeAllForUser(alice);
      expect(await sessionIds(sql)).toEqual([other.id]);
    });
  });

  test('removeExpired deletes only sessions past their expiry', async () => {
    await withSessions(async (store, sql) => {
      const userId = await seedUser(sql, 'alice');
      const old = await store.create(userId, newSessionToken().hash, start);
      const fresh = await store.create(userId, newSessionToken().hash, at(day));
      await store.removeExpired(at(7 * day));
      expect(await sessionIds(sql)).toEqual([old.id, fresh.id]);
      await store.removeExpired(at(7 * day + 1));
      expect(await sessionIds(sql)).toEqual([fresh.id]);
    });
  });
});
