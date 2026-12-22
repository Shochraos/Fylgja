import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../../src/auth/auth-store';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresSessionStore } from '../../src/storage/postgres-sessions';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { finishedWhileHeld, type Holder, oneWhileHeld, outcomeOf, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T11:00:00.000Z');

async function created(users: PostgresUserStore, name: string, isAdmin: boolean): Promise<UserRecord> {
  const user = await users.create({ username: name, displayName: name, passwordHash: null, isAdmin }, now);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function activeAdmins(sql: SQL): Promise<string[]> {
  const rows: { username: string }[] = await sql`select username from users where is_admin and disabled_at is null order by username`;
  return rows.map((row) => row.username);
}

type AdminWrite = (admin: PostgresUserAdminStore, id: string) => Promise<string>;

const adminWrites: readonly (readonly [string, AdminWrite])[] = [
  ['setAdmin', (admin, id) => admin.setAdmin(id, true, later)],
  ['setDisabled', (admin, id) => admin.setDisabled(id, true, later)],
  ['resetPassword', (admin, id) => admin.resetPassword(id, '$argon2id$new', later)],
  ['deleteUser', (admin, id) => admin.deleteUser(id, later)],
];

/** An open write of the user that holds their row `for key share`, such as a category change. */
function openWriteOf(userId: string) {
  return (holder: Holder) => holder`select id from users where id = ${userId} for key share`;
}

function withBob(run: (race: RaceDatabase, bob: UserRecord) => Promise<void>): Promise<void> {
  return withTestDatabase((database) =>
    withClient(database, async (sql) => {
      const db = openDatabase(database);
      try {
        const users = new PostgresUserStore(db);
        await created(users, 'root', true);
        await run({ database, db, sql }, await created(users, 'bob', true));
      } finally {
        await closeDatabase(db);
      }
    }),
  );
}

describe.skipIf(!databaseAvailable)('user admin locks', () => {
  test('the last active admin cannot be demoted, disabled or deleted, while a disabled admin can', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const users = new PostgresUserStore(db);
          const admin = new PostgresUserAdminStore(db);
          const alice = await created(users, 'alice', true);
          const bob = await created(users, 'bob', true);
          const carol = await created(users, 'carol', true);
          expect(await admin.setDisabled(bob.id, true, now)).toBe('done');
          expect(await admin.setDisabled(carol.id, true, now)).toBe('done');
          expect(await admin.setAdmin(alice.id, false, now)).toBe('lastAdmin');
          expect(await admin.setDisabled(alice.id, true, now)).toBe('lastAdmin');
          expect(await admin.deleteUser(alice.id, now)).toBe('lastAdmin');
          expect(await users.findById(alice.id)).toMatchObject({ isAdmin: true, disabled: false });
          expect(await admin.setAdmin(bob.id, false, now)).toBe('done');
          expect(await admin.deleteUser(carol.id, now)).toBe('done');
          expect(await activeAdmins(sql)).toEqual(['alice']);
        });
      } finally {
        await closeDatabase(db);
      }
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
            expect(await activeAdmins(sql)).toHaveLength(1);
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

  test.each(adminWrites.filter(([name]) => name !== 'deleteUser'))(
    '%s does not wait for a write that holds the row of the user for key share',
    async (_, write) => {
      await withBob(async (race, bob) => {
        const result = await finishedWhileHeld(race, openWriteOf(bob.id), (db) => write(new PostgresUserAdminStore(db), bob.id));
        expect(outcomeOf(result)).toBe('done');
      });
    },
  );

  test('a deletion that waits for the row of the user has already ended their sessions and refuses new ones', async () => {
    await withBob(async (race, bob) => {
      const signIn = (token: number) => new PostgresSessionStore(race.db).create(bob.id, new Uint8Array(32).fill(token), later);
      expect(await signIn(1)).toBeDefined();
      let sessions: unknown;
      const results = await raceWhileHeld(
        race,
        openWriteOf(bob.id),
        (db) => new PostgresUserAdminStore(db).deleteUser(bob.id, later),
        () => signIn(2),
        'commit',
        async () => {
          sessions = await race.sql`select count(*)::int as n from sessions where user_id = ${bob.id}`;
        },
        'finishesWhileLeftWaits',
      );
      expect(outcomes(results)).toEqual(['done', undefined]);
      expect(sessions).toEqual([{ n: 0 }]);
      expect(await race.sql`select username from users`).toEqual([{ username: 'root' }]);
    });
  });

  test.each(adminWrites)(
    '%s under a repeatable read default waits for a concurrent change of the user and then succeeds',
    async (_, write) => {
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
    },
  );
});
