import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { TransactionRollbackError } from 'drizzle-orm';
import type { UserRecord } from '../../src/auth/auth-store';
import { normalizeUsername } from '../../src/auth/username-policy';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { insertUser, PostgresUserStore } from '../../src/storage/postgres-users';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T11:00:00.000Z');

async function withUsers(run: (store: PostgresUserStore, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(new PostgresUserStore(db), sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

function username(text: string): string {
  const normalized = normalizeUsername(text);
  if (normalized === undefined) throw new Error('invalid username');
  return normalized;
}

async function created(store: PostgresUserStore, name: string, isAdmin = false): Promise<UserRecord> {
  const user = await store.create({ username: username(name), displayName: name, passwordHash: null, isAdmin }, now);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

describe.skipIf(!databaseAvailable)('PostgresUserStore', () => {
  test('creates a user and finds it by username and id', async () => {
    await withUsers(async (store) => {
      const user = await store.create({ username: 'alice', displayName: 'Alice', passwordHash: '$argon2id$x', isAdmin: true }, now);
      expect(user).toEqual({
        id: expect.any(String),
        username: 'alice',
        displayName: 'Alice',
        passwordHash: '$argon2id$x',
        isAdmin: true,
        disabled: false,
        mustChangePassword: false,
        createdAt: now,
        passwordChangedAt: now,
      });
      if (user === 'usernameTaken') throw new Error('taken');
      expect(await store.findByUsername('alice')).toEqual(user);
      expect(await store.findById(user.id)).toEqual(user);
    });
  });

  test('a user created without a password has no password change date', async () => {
    await withUsers(async (store) => {
      const user = await created(store, 'oscar');
      expect(user.passwordChangedAt).toBeNull();
      expect(await store.findById(user.id)).toMatchObject({ passwordHash: null, passwordChangedAt: null });
    });
  });

  test('misses unknown users', async () => {
    await withUsers(async (store) => {
      expect(await store.findByUsername('nobody')).toBeUndefined();
      expect(await store.findById('00000000-0000-4000-8000-000000000000')).toBeUndefined();
      expect(await store.findById('not-a-uuid')).toBeUndefined();
    });
  });

  test('usernameTaken on a duplicate username, case-insensitively through normalizeUsername', async () => {
    await withUsers(async (store, sql) => {
      await created(store, 'Alice');
      const again = await store.create({ username: username(' ALICE '), displayName: 'Other', passwordHash: null, isAdmin: false }, later);
      expect(again).toBe('usernameTaken');
      expect(await sql`select username, display_name from users`).toEqual([{ username: 'alice', display_name: 'Alice' }]);
    });
  });

  test('stores usernames lower-case and finds them case-insensitively', async () => {
    await withUsers(async (store) => {
      const user = await store.create({ username: 'Bob', displayName: 'Bob', passwordHash: null, isAdmin: false }, now);
      expect(user).toMatchObject({ username: 'bob' });
      expect(await store.create({ username: 'bob', displayName: 'Bob', passwordHash: null, isAdmin: false }, now)).toBe('usernameTaken');
      expect(await store.findByUsername('BOB')).toMatchObject({ username: 'bob' });
    });
  });

  test('sets a password and the must-change flag', async () => {
    await withUsers(async (store, sql) => {
      const user = await created(store, 'carol');
      await store.setPassword(user.id, '$argon2id$new', true, later);
      expect(await store.findById(user.id)).toMatchObject({
        passwordHash: '$argon2id$new',
        mustChangePassword: true,
        passwordChangedAt: later,
      });
      expect(await sql`select updated_at from users`).toEqual([{ updated_at: later }]);
      await store.setPassword(user.id, '$argon2id$newer', false, later);
      expect(await store.findById(user.id)).toMatchObject({ passwordHash: '$argon2id$newer', mustChangePassword: false });
    });
  });

  test('setPassword is a no-op for a non-uuid id', async () => {
    await withUsers(async (store) => {
      const user = await created(store, 'erin');
      await store.setPassword('not-a-uuid', '$argon2id$new', true, later);
      expect(await store.findById(user.id)).toEqual(user);
    });
  });

  test('sets the display name and answers the changed user', async () => {
    await withUsers(async (store, sql) => {
      const user = await created(store, 'gina');
      const renamed = await store.setDisplayName(user.id.toUpperCase(), 'Gina G', later);
      expect(renamed).toEqual({ ...user, displayName: 'Gina G' });
      expect(await store.findById(user.id)).toEqual({ ...user, displayName: 'Gina G' });
      expect(await sql`select display_name, updated_at from users`).toEqual([{ display_name: 'Gina G', updated_at: later }]);
    });
  });

  test('setDisplayName misses an unknown or non-uuid id', async () => {
    await withUsers(async (store) => {
      const user = await created(store, 'hank');
      expect(await store.setDisplayName('00000000-0000-4000-8000-000000000000', 'X', later)).toBeUndefined();
      expect(await store.setDisplayName('not-a-uuid', 'X', later)).toBeUndefined();
      expect(await store.findById(user.id)).toEqual(user);
    });
  });

  test('setDisplayName writes in read committed when the database default is repeatable read', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        await sql.unsafe(`alter database ${database.name} set default_transaction_isolation = 'repeatable read'`);
        const db = openDatabase(database);
        try {
          const store = new PostgresUserStore(db);
          const user = await created(store, 'iris');
          expect(await store.setDisplayName(user.id, 'Iris', later)).toMatchObject({ displayName: 'Iris' });
        } finally {
          await closeDatabase(db);
        }
      });
    });
  });

  test('reports disabled users', async () => {
    await withUsers(async (store, sql) => {
      const user = await created(store, 'dave');
      await sql`update users set disabled_at = now()`;
      expect(await store.findById(user.id)).toMatchObject({ disabled: true });
    });
  });

  test('insertUser writes through a transaction and rolls back with it', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        const input = { username: 'Frank', displayName: 'Frank', passwordHash: null, isAdmin: false };
        const inside: unknown[] = [];
        const rolledBack = db.transaction(async (tx) => {
          inside.push(await insertUser(tx, input, now));
          inside.push(await insertUser(tx, input, now));
          tx.rollback();
        });
        await expect(rolledBack).rejects.toBeInstanceOf(TransactionRollbackError);
        expect(inside).toEqual([expect.objectContaining({ username: 'frank' }), 'usernameTaken']);
        expect(await new PostgresUserStore(db).findByUsername('frank')).toBeUndefined();
        expect(await insertUser(db, input, now)).toMatchObject({ username: 'frank', passwordHash: null, passwordChangedAt: null });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
