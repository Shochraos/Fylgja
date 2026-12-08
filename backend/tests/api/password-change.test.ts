import { describe, expect, spyOn, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../../src/auth/auth-store';
import { changePassword, type PasswordChangeCaller, type PasswordChangeDeps } from '../../src/auth/password-change';
import { hashPassword, verifyPassword } from '../../src/auth/password-hashing';
import { newSessionToken } from '../../src/auth/session-token';
import { SignInThrottle } from '../../src/auth/sign-in-throttle';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresSessionStore } from '../../src/storage/postgres-sessions';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T11:00:00.000Z');
const current = 'correct horse battery';
const next = 'another long passphrase';

interface Fixture {
  readonly users: PostgresUserStore;
  readonly sessions: PostgresSessionStore;
  readonly sql: SQL;
  readonly throttle: SignInThrottle;
}

const ip = '192.0.2.10';

function deps({ users, sessions, throttle }: Fixture, at: Date = now): PasswordChangeDeps {
  return { users, sessions, throttle, now: at };
}

function caller(user: UserRecord, sessionId: string): PasswordChangeCaller {
  return { user, sessionId, ip };
}

async function withStores(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) =>
        run({
          users: new PostgresUserStore(db),
          sessions: new PostgresSessionStore(db),
          sql,
          throttle: new SignInThrottle(() => now.getTime()),
        }),
      );
    } finally {
      await closeDatabase(db);
    }
  });
}

async function seedUser(users: PostgresUserStore, username: string, password: string | null, mustChange = false): Promise<UserRecord> {
  const hash = password === null ? null : await hashPassword(password);
  const user = await users.create({ username, displayName: username, passwordHash: hash, isAdmin: false }, now);
  if (user === 'usernameTaken') throw new Error('taken');
  if (hash !== null && mustChange) await users.setPassword(user.id, hash, true, now);
  const reread = await users.findById(user.id);
  if (reread === undefined) throw new Error('missing');
  return reread;
}

async function sessionIds({ sessions }: Fixture, userId: string, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push((await sessions.create(userId, newSessionToken().hash, now)).id);
  return ids;
}

async function remainingSessions(sql: SQL): Promise<string[]> {
  const rows: { id: string }[] = await sql`select id from sessions order by id`;
  return rows.map((row) => row.id);
}

async function storedHash(users: PostgresUserStore, id: string): Promise<string | null> {
  return (await users.findById(id))?.passwordHash ?? null;
}

describe.skipIf(!databaseAvailable)('changePassword', () => {
  test('password change keeps the calling session and removes the others', async () => {
    await withStores(async (fixture) => {
      const { users, sql } = fixture;
      const alice = await seedUser(users, 'alice', current);
      const bob = await seedUser(users, 'bob', current);
      const [calling] = await sessionIds(fixture, alice.id, 3);
      const [bobs] = await sessionIds(fixture, bob.id, 1);
      if (calling === undefined || bobs === undefined) throw new Error('no session');
      expect(await changePassword(deps(fixture, later), caller(alice, calling), { current, next })).toBe('changed');
      expect(await remainingSessions(sql)).toEqual([calling, bobs].sort());
      expect(await verifyPassword(next, await storedHash(users, alice.id))).toBe(true);
      const [row]: { updated_at: Date }[] = await sql`select updated_at from users where id = ${alice.id}`;
      expect(row?.updated_at).toEqual(later);
      expect((await users.findById(alice.id))?.passwordChangedAt).toEqual(later);
    });
  });

  test('requires the current password', async () => {
    await withStores(async (fixture) => {
      const alice = await seedUser(fixture.users, 'alice', current);
      const [calling] = await sessionIds(fixture, alice.id, 2);
      if (calling === undefined) throw new Error('no session');
      expect(await changePassword(deps(fixture), caller(alice, calling), { next })).toBe('currentPasswordRejected');
      expect(await changePassword(deps(fixture), caller(alice, calling), { current: 'wrong password!', next })).toBe(
        'currentPasswordRejected',
      );
      expect(await changePassword(deps(fixture), caller(alice, calling), { current: 12, next })).toBe('currentPasswordRejected');
      expect(await verifyPassword(current, await storedHash(fixture.users, alice.id))).toBe(true);
      expect(await remainingSessions(fixture.sql)).toHaveLength(2);
    });
  });

  test('rejects an unacceptable new password', async () => {
    await withStores(async (fixture) => {
      const alice = await seedUser(fixture.users, 'alice', current);
      const [calling] = await sessionIds(fixture, alice.id, 1);
      if (calling === undefined) throw new Error('no session');
      expect(await changePassword(deps(fixture), caller(alice, calling), { current, next: 'short' })).toBe('passwordInvalid');
      expect(await changePassword(deps(fixture), caller(alice, calling), { current, next: 42 })).toBe('passwordInvalid');
      expect(await verifyPassword(current, await storedHash(fixture.users, alice.id))).toBe(true);
    });
  });

  test('skips the current password when a change is forced and clears the flag', async () => {
    await withStores(async (fixture) => {
      const alice = await seedUser(fixture.users, 'alice', current, true);
      expect(alice.mustChangePassword).toBe(true);
      const [calling] = await sessionIds(fixture, alice.id, 1);
      if (calling === undefined) throw new Error('no session');
      expect(await changePassword(deps(fixture), caller(alice, calling), { next })).toBe('changed');
      const updated = await fixture.users.findById(alice.id);
      expect(updated?.mustChangePassword).toBe(false);
      expect(await verifyPassword(next, updated?.passwordHash ?? null)).toBe(true);
    });
  });

  test('lets a user without a password set one', async () => {
    await withStores(async (fixture) => {
      const carol = await seedUser(fixture.users, 'carol', null);
      const [calling] = await sessionIds(fixture, carol.id, 1);
      if (calling === undefined) throw new Error('no session');
      expect(await changePassword(deps(fixture), caller(carol, calling), { next })).toBe('changed');
      expect(await verifyPassword(next, await storedHash(fixture.users, carol.id))).toBe(true);
    });
  });

  test('counts wrong current passwords against the throttle and blocks the sixth attempt without verifying', async () => {
    await withStores(async (fixture) => {
      const alice = await seedUser(fixture.users, 'alice', current);
      const [calling] = await sessionIds(fixture, alice.id, 1);
      if (calling === undefined) throw new Error('no session');
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect(await changePassword(deps(fixture), caller(alice, calling), { current: 'wrong password!', next })).toBe(
          'currentPasswordRejected',
        );
      }
      expect(fixture.throttle.isBlocked('alice', ip)).toBe(true);
      const verify = spyOn(Bun.password, 'verify');
      try {
        expect(await changePassword(deps(fixture), caller(alice, calling), { current, next })).toBe('tooManyAttempts');
        expect(verify).toHaveBeenCalledTimes(0);
      } finally {
        verify.mockRestore();
      }
      expect(fixture.throttle.isBlocked('alice', '192.0.2.11')).toBe(false);
      expect(await verifyPassword(current, await storedHash(fixture.users, alice.id))).toBe(true);
    });
  });

  test('a correct current password clears the throttle key', async () => {
    await withStores(async (fixture) => {
      const alice = await seedUser(fixture.users, 'alice', current);
      const [calling] = await sessionIds(fixture, alice.id, 1);
      if (calling === undefined) throw new Error('no session');
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await changePassword(deps(fixture), caller(alice, calling), { current: 'wrong password!', next });
      }
      expect(await changePassword(deps(fixture), caller(alice, calling), { current, next: 'short' })).toBe('passwordInvalid');
      expect(fixture.throttle.size).toBe(0);
    });
  });

  test('a forced change does not touch the throttle', async () => {
    await withStores(async (fixture) => {
      const alice = await seedUser(fixture.users, 'alice', current, true);
      const [calling] = await sessionIds(fixture, alice.id, 1);
      if (calling === undefined) throw new Error('no session');
      for (let attempt = 0; attempt < 5; attempt += 1) fixture.throttle.recordFailure('alice', ip);
      expect(await changePassword(deps(fixture), caller(alice, calling), { next })).toBe('changed');
      expect(fixture.throttle.isBlocked('alice', ip)).toBe(true);
    });
  });

  test('a user without a password sets one despite a blocked key and the key stays blocked', async () => {
    await withStores(async (fixture) => {
      const carol = await seedUser(fixture.users, 'carol', null);
      const [calling] = await sessionIds(fixture, carol.id, 1);
      if (calling === undefined) throw new Error('no session');
      for (let attempt = 0; attempt < 5; attempt += 1) fixture.throttle.recordFailure('carol', ip);
      expect(await changePassword(deps(fixture), caller(carol, calling), { next })).toBe('changed');
      expect(fixture.throttle.isBlocked('carol', ip)).toBe(true);
      expect(await verifyPassword(next, await storedHash(fixture.users, carol.id))).toBe(true);
    });
  });
});
