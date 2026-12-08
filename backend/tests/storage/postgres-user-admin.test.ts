import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../../src/auth/auth-store';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { eachTable, rowCounts, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { oneWhileHeld, outcomeOf } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T11:00:00.000Z');
const missing = '00000000-0000-4000-8000-000000000000';

interface Stores {
  readonly admin: PostgresUserAdminStore;
  readonly users: PostgresUserStore;
  readonly sql: SQL;
}

async function withStores(run: (stores: Stores) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run({ admin: new PostgresUserAdminStore(db), users: new PostgresUserStore(db), sql }));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function created(users: PostgresUserStore, name: string, isAdmin: boolean, passwordHash: string | null = null): Promise<UserRecord> {
  const user = await users.create({ username: name, displayName: name, passwordHash, isAdmin }, now);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function addSession(sql: SQL, userId: string, token: string): Promise<void> {
  await sql`
    insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
    values (${Buffer.from(token)}, ${userId}, now(), now(), now() + interval '1 day')`;
}

async function activeAdminCount(sql: SQL): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from users where is_admin and disabled_at is null`;
  return row?.n ?? -1;
}

async function sessionCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from sessions where user_id = ${userId}`;
  return row?.n ?? -1;
}

describe.skipIf(!databaseAvailable)('PostgresUserAdminStore', () => {
  test('lists users without hashes, with password and identity flags', async () => {
    await withStores(async ({ admin, users, sql }) => {
      const alice = await created(users, 'alice', true, '$argon2id$secret');
      const bob = await created(users, 'bob', false);
      await sql`insert into user_identities (user_id, issuer, subject, created_at) values (${bob.id}, 'https://idp.test', 'sub', now())`;
      await sql`update users set disabled_at = now() where id = ${bob.id}`;
      const listed = await admin.list();
      expect(listed).toEqual([
        {
          id: alice.id,
          username: 'alice',
          displayName: 'alice',
          isAdmin: true,
          disabled: false,
          hasPassword: true,
          hasIdentity: false,
          createdAt: now,
        },
        {
          id: bob.id,
          username: 'bob',
          displayName: 'bob',
          isAdmin: false,
          disabled: true,
          hasPassword: false,
          hasIdentity: true,
          createdAt: now,
        },
      ]);
      expect(JSON.stringify(listed)).not.toContain('argon2');
    });
  });

  test('answers notFound for a missing or malformed id', async () => {
    await withStores(async ({ admin }) => {
      for (const id of [missing, 'not-a-uuid']) {
        expect(await admin.setAdmin(id, true, now)).toBe('notFound');
        expect(await admin.setDisabled(id, true, now)).toBe('notFound');
        expect(await admin.resetPassword(id, '$argon2id$x', now)).toBe('notFound');
        expect(await admin.deleteUser(id)).toBe('notFound');
      }
    });
  });

  test('refuses to demote, disable or delete the last active admin', async () => {
    await withStores(async ({ admin, users }) => {
      const alice = await created(users, 'alice', true);
      const bob = await created(users, 'bob', true);
      await admin.setDisabled(bob.id, true, now);
      expect(await admin.setAdmin(alice.id, false, now)).toBe('lastAdmin');
      expect(await admin.setDisabled(alice.id, true, now)).toBe('lastAdmin');
      expect(await admin.deleteUser(alice.id)).toBe('lastAdmin');
      expect(await users.findById(alice.id)).toMatchObject({ isAdmin: true, disabled: false });
      expect(await admin.setAdmin(bob.id, false, now)).toBe('done');
      expect(await admin.deleteUser(bob.id)).toBe('done');
    });
  });

  test('demotes one of two admins and promotes a user', async () => {
    await withStores(async ({ admin, users, sql }) => {
      const alice = await created(users, 'alice', true);
      const bob = await created(users, 'bob', true);
      const carol = await created(users, 'carol', false);
      expect(await admin.setAdmin(bob.id, false, later)).toBe('done');
      expect(await admin.setAdmin(alice.id, false, later)).toBe('lastAdmin');
      expect(await admin.setAdmin(carol.id, true, later)).toBe('done');
      expect(await activeAdminCount(sql)).toBe(2);
      expect(await users.findById(bob.id)).toMatchObject({ isAdmin: false });
    });
  });

  test('two admins demoting each other on two connections leave exactly one admin', async () => {
    await withTestDatabase(async (database) => {
      const first = openDatabase(database);
      const second = openDatabase(database);
      try {
        const users = new PostgresUserStore(first);
        const alice = await created(users, 'alice', true);
        const bob = await created(users, 'bob', true);
        const viaFirst = new PostgresUserAdminStore(first);
        const viaSecond = new PostgresUserAdminStore(second);
        await withClient(database, async (sql) => {
          for (let round = 0; round < 5; round += 1) {
            const results = await Promise.all([viaFirst.setAdmin(bob.id, false, now), viaSecond.setAdmin(alice.id, false, now)]);
            expect([...results].sort()).toEqual(['done', 'lastAdmin']);
            expect(await activeAdminCount(sql)).toBe(1);
            await viaFirst.setAdmin(alice.id, true, now);
            await viaFirst.setAdmin(bob.id, true, now);
          }
        });
      } finally {
        await closeDatabase(first);
        await closeDatabase(second);
      }
    });
  });

  test('disables a user, ends their sessions only, and enables them again', async () => {
    await withStores(async ({ admin, users, sql }) => {
      const alice = await created(users, 'alice', true);
      const bob = await created(users, 'bob', false);
      await addSession(sql, alice.id, 'alice');
      await addSession(sql, bob.id, 'bob-1');
      await addSession(sql, bob.id, 'bob-2');
      expect(await admin.setDisabled(bob.id, true, now)).toBe('done');
      expect(await admin.setDisabled(bob.id, true, later)).toBe('done');
      expect(await sql`select disabled_at from users where id = ${bob.id}`).toEqual([{ disabled_at: now }]);
      expect(await sessionCount(sql, bob.id)).toBe(0);
      expect(await sessionCount(sql, alice.id)).toBe(1);
      expect(await admin.setDisabled(bob.id, false, later)).toBe('done');
      expect(await users.findById(bob.id)).toMatchObject({ disabled: false });
    });
  });

  test('resets a password, forces a change and ends the sessions', async () => {
    await withStores(async ({ admin, users, sql }) => {
      const bob = await created(users, 'bob', false, '$argon2id$old');
      await addSession(sql, bob.id, 'bob');
      expect(await admin.resetPassword(bob.id, '$argon2id$new', later)).toBe('done');
      expect(await users.findById(bob.id)).toMatchObject({
        passwordHash: '$argon2id$new',
        mustChangePassword: true,
        passwordChangedAt: later,
      });
      expect(await sessionCount(sql, bob.id)).toBe(0);
    });
  });

  test('deletes a user with their data, or refuses while a sync holds their login', async () => {
    await withStores(async ({ admin, users, sql }) => {
      await created(users, 'alice', true);
      const bob = await created(users, 'bob', false);
      const held = await seedHeldData(sql, bob.id, 'bob-login');
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await admin.deleteUser(bob.id)).toBe('syncRunning');
      });
      expect(await users.findById(bob.id)).toBeDefined();
      expect(await admin.deleteUser(bob.id)).toBe('done');
      expect(await users.findById(bob.id)).toBeUndefined();
      expect(await rowCounts(sql)).toEqual(eachTable(0));
    });
  });
});

type AdminWrite = (admin: PostgresUserAdminStore, id: string) => Promise<string>;

const adminWrites: readonly (readonly [string, AdminWrite])[] = [
  ['setAdmin', (admin, id) => admin.setAdmin(id, true, later)],
  ['setDisabled', (admin, id) => admin.setDisabled(id, true, later)],
  ['resetPassword', (admin, id) => admin.resetPassword(id, '$argon2id$new', later)],
  ['deleteUser', (admin, id) => admin.deleteUser(id)],
];

describe.skipIf(!databaseAvailable)('PostgresUserAdminStore under a repeatable read default', () => {
  test.each(adminWrites)('%s waits for a concurrent change of the user and then succeeds', async (_, write) => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        await sql.unsafe(`alter database ${database.name} set default_transaction_isolation = 'repeatable read'`);
        const db = openDatabase(database);
        try {
          const users = new PostgresUserStore(db);
          await created(users, 'root', true);
          const bob = await created(users, 'bob', false);
          const result = await oneWhileHeld(
            { database, db, sql },
            (holder) => holder`update users set display_name = 'Bobby' where id = ${bob.id}`,
            (other) => write(new PostgresUserAdminStore(other), bob.id),
          );
          expect(outcomeOf(result)).toBe('done');
        } finally {
          await closeDatabase(db);
        }
      });
    });
  });
});
