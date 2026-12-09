import { describe, expect, test } from 'bun:test';
import { TransactionRollbackError } from 'drizzle-orm';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresIdentityStore } from '../../src/storage/postgres-identities';
import { insertUser, PostgresUserStore } from '../../src/storage/postgres-users';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T11:00:00.000Z');
const issuer = 'https://id.example.test';

describe.skipIf(!databaseAvailable)('user transactions', () => {
  test('a user insert writes through its transaction and rolls back with it, and an OIDC user creation that fails leaves no user behind', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const input = { username: 'Frank', displayName: 'Frank', passwordHash: null, isAdmin: false };
          const inside: unknown[] = [];
          const rolledBack = db.transaction(async (tx) => {
            inside.push(await insertUser(tx, input, now));
            inside.push(await insertUser(tx, input, now));
            tx.rollback();
          });
          await expect(rolledBack).rejects.toBeInstanceOf(TransactionRollbackError);
          expect(inside).toEqual([expect.objectContaining({ username: 'frank' }), 'usernameTaken']);
          const users = new PostgresUserStore(db);
          expect(await users.findByUsername('frank')).toBeUndefined();
          expect(await insertUser(db, input, now)).toMatchObject({ username: 'frank', passwordHash: null, passwordChangedAt: null });
          const identities = new PostgresIdentityStore(db);
          const alice = await identities.createUser({ ...input, username: 'Alice', displayName: 'Alice' }, { issuer, subject: 's1' }, now);
          if (typeof alice === 'string') throw new Error(alice);
          expect(alice).toMatchObject({ username: 'alice', passwordHash: null });
          const late = { username: 'alice', displayName: 'x', passwordHash: null, isAdmin: false };
          expect(await identities.createUser(late, { issuer, subject: 's2' }, now)).toBe('usernameTaken');
          expect(await identities.createUser({ ...late, username: 'dave' }, { issuer, subject: 's1' }, now)).toBe('identityInUse');
          expect(await users.findByUsername('dave')).toBeUndefined();
          expect(await sql`select username from users order by username`).toEqual([{ username: 'alice' }, { username: 'frank' }]);
          expect(await sql`select user_id, subject from user_identities`).toEqual([{ user_id: alice.id, subject: 's1' }]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('a display name change writes in read committed when the database default is repeatable read', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        await sql.unsafe(`alter database ${database.name} set default_transaction_isolation = 'repeatable read'`);
        const db = openDatabase(database);
        try {
          const store = new PostgresUserStore(db);
          const user = await store.create({ username: 'iris', displayName: 'iris', passwordHash: null, isAdmin: false }, now);
          if (user === 'usernameTaken') throw new Error('taken');
          expect(await store.setDisplayName(user.id.toUpperCase(), 'Iris', later)).toEqual({ ...user, displayName: 'Iris' });
          expect(await sql`select display_name, updated_at from users`).toEqual([{ display_name: 'Iris', updated_at: later }]);
        } finally {
          await closeDatabase(db);
        }
      });
    });
  });
});
