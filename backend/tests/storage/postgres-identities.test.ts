import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../../src/auth/auth-store';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresIdentityStore } from '../../src/storage/postgres-identities';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const issuer = 'https://id.example.test';

interface Stores {
  readonly identities: PostgresIdentityStore;
  readonly users: PostgresUserStore;
  readonly sql: SQL;
}

async function withStores(run: (stores: Stores) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run({ identities: new PostgresIdentityStore(db), users: new PostgresUserStore(db), sql }));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function user(users: PostgresUserStore, username: string, passwordHash: string | null = '$argon2id$x'): Promise<UserRecord> {
  const created = await users.create({ username, displayName: username, passwordHash, isAdmin: false }, now);
  if (created === 'usernameTaken') throw new Error('taken');
  return created;
}

async function count(sql: SQL, table: 'users' | 'user_identities'): Promise<number> {
  const [row]: { n: number }[] =
    table === 'users' ? await sql`select count(*)::int as n from users` : await sql`select count(*)::int as n from user_identities`;
  return row?.n ?? -1;
}

describe.skipIf(!databaseAvailable)('PostgresIdentityStore', () => {
  test('links an identity and finds its user', async () => {
    await withStores(async ({ identities, users }) => {
      const alice = await user(users, 'alice');
      expect(await identities.findUser(issuer, 's1')).toBeUndefined();
      expect(await identities.link(alice.id, issuer, 's1', now)).toBe('linked');
      expect(await identities.findUser(issuer, 's1')).toEqual(alice);
      expect(await identities.findUser('https://other.example.test', 's1')).toBeUndefined();
      expect(await identities.link(alice.id, issuer, 's1', now)).toBe('linked');
    });
  });

  test("refuses to link another user's identity", async () => {
    await withStores(async ({ identities, users }) => {
      const alice = await user(users, 'alice');
      const bob = await user(users, 'bob');
      await identities.link(alice.id, issuer, 's1', now);
      expect(await identities.link(bob.id, issuer, 's1', now)).toBe('identityInUse');
      expect((await identities.findUser(issuer, 's1'))?.id).toBe(alice.id);
    });
  });

  test('creates a user together with its identity', async () => {
    await withStores(async ({ identities, sql }) => {
      const input = { username: 'Carol', displayName: 'Carol', passwordHash: null, isAdmin: false };
      const created = await identities.createUser(input, { issuer, subject: 's1' }, now);
      if (typeof created === 'string') throw new Error(created);
      expect(created).toMatchObject({ username: 'carol', passwordHash: null });
      expect((await identities.findUser(issuer, 's1'))?.id).toBe(created.id);
      expect(await count(sql, 'user_identities')).toBe(1);
    });
  });

  test('createUser reports a taken username or identity and leaves no user behind', async () => {
    await withStores(async ({ identities, users, sql }) => {
      const alice = await user(users, 'alice');
      await identities.link(alice.id, issuer, 's1', now);
      const input = { username: 'alice', displayName: 'x', passwordHash: null, isAdmin: false };
      expect(await identities.createUser(input, { issuer, subject: 's2' }, now)).toBe('usernameTaken');
      expect(await identities.createUser({ ...input, username: 'dave' }, { issuer, subject: 's1' }, now)).toBe('identityInUse');
      expect(await users.findByUsername('dave')).toBeUndefined();
      expect(await count(sql, 'users')).toBe(1);
    });
  });

  test('unlinks only when the user has a password', async () => {
    await withStores(async ({ identities, users, sql }) => {
      const alice = await user(users, 'alice');
      const bob = await user(users, 'bob', null);
      await identities.link(alice.id, issuer, 'a', now);
      await identities.link(bob.id, issuer, 'b', now);
      expect(await identities.unlink(bob.id)).toBe('lastSignInMethod');
      expect(await identities.unlink(alice.id)).toBe('unlinked');
      const rows: { subject: string }[] = await sql`select subject from user_identities`;
      expect(rows).toEqual([{ subject: 'b' }]);
      expect(await identities.unlink('not-a-uuid')).toBe('lastSignInMethod');
    });
  });
});
