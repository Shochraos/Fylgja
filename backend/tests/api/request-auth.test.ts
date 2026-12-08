import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { UserRecord } from '../../src/auth/auth-store';
import { newSessionToken } from '../../src/auth/session-token';
import { type AppContext, createAppContext } from '../../src/http/app-context';
import { resolveSession } from '../../src/http/request-auth';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { newConfigStore } from '../fixtures/config-store';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const start = new Date('2026-12-01T00:00:00.000Z');
const day = 86_400_000;

interface Harness {
  readonly app: AppContext;
  readonly sql: SQL;
  readonly setNow: (ms: number) => void;
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const config = await newConfigStore();
    const db = openDatabase(database);
    let now = start;
    const settings = { database, sessionKey: await newKey(), publicUrl: undefined, trustedProxies: [], configPath: '' };
    const app = createAppContext(db, settings, config, () => now);
    try {
      await withClient(database, (sql) =>
        run({
          app,
          sql,
          setNow: (ms) => {
            now = new Date(start.getTime() + ms);
          },
        }),
      );
    } finally {
      await closeDatabase(db);
    }
  });
}

async function seedUser(app: AppContext, username: string): Promise<UserRecord> {
  const user = await app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, start);
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

async function signIn(app: AppContext, userId: string): Promise<string> {
  const { token, hash } = newSessionToken();
  await app.sessions.create(userId, hash, start);
  return token;
}

function withCookie(cookie: string | undefined): Request {
  return new Request('http://localhost/api/x', cookie === undefined ? {} : { headers: { cookie } });
}

async function lastSeen(sql: SQL): Promise<Date[]> {
  const rows: { last_seen_at: Date }[] = await sql`select last_seen_at from sessions`;
  return rows.map((row) => row.last_seen_at);
}

describe.skipIf(!databaseAvailable)('resolveSession', () => {
  test('finds the user and session of a valid cookie', async () => {
    await withHarness(async ({ app }) => {
      const user = await seedUser(app, 'alice');
      const token = await signIn(app, user.id);
      const resolved = await resolveSession(app, withCookie(`ft_session=${token}`));
      expect(resolved?.user).toEqual(user);
      expect(resolved?.session.userId).toBe(user.id);
    });
  });

  test('refuses a missing, malformed or unknown cookie', async () => {
    await withHarness(async ({ app }) => {
      expect(await resolveSession(app, withCookie(undefined))).toBeUndefined();
      expect(await resolveSession(app, withCookie('ft_session=short'))).toBeUndefined();
      expect(await resolveSession(app, withCookie(`ft_session=${newSessionToken().token}`))).toBeUndefined();
    });
  });

  test('refuses and removes an expired session', async () => {
    await withHarness(async ({ app, sql, setNow }) => {
      const user = await seedUser(app, 'alice');
      const token = await signIn(app, user.id);
      setNow(7 * day + 1);
      expect(await resolveSession(app, withCookie(`ft_session=${token}`))).toBeUndefined();
      expect(await lastSeen(sql)).toEqual([]);
    });
  });

  test('refuses the session of a disabled user without touching it', async () => {
    await withHarness(async ({ app, sql, setNow }) => {
      const user = await seedUser(app, 'alice');
      const token = await signIn(app, user.id);
      await sql`update users set disabled_at = now() where id = ${user.id}`;
      setNow(60_000);
      expect(await resolveSession(app, withCookie(`ft_session=${token}`))).toBeUndefined();
      expect(await lastSeen(sql)).toEqual([start]);
    });
  });

  test('refuses the session of a deleted user', async () => {
    await withHarness(async ({ app, sql }) => {
      const user = await seedUser(app, 'alice');
      const token = await signIn(app, user.id);
      await sql`delete from users where id = ${user.id}`;
      expect(await resolveSession(app, withCookie(`ft_session=${token}`))).toBeUndefined();
    });
  });

  test('touches the session only after 60 seconds', async () => {
    await withHarness(async ({ app, sql, setNow }) => {
      const user = await seedUser(app, 'alice');
      const cookie = `ft_session=${await signIn(app, user.id)}`;
      setNow(59_999);
      expect(await resolveSession(app, withCookie(cookie))).toBeDefined();
      expect(await lastSeen(sql)).toEqual([start]);
      setNow(60_000);
      const resolved = await resolveSession(app, withCookie(cookie));
      expect(resolved?.session.lastSeenAt).toEqual(new Date(start.getTime() + 60_000));
      expect(await lastSeen(sql)).toEqual([new Date(start.getTime() + 60_000)]);
    });
  });
});
