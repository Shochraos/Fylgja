import { describe, expect, test } from 'bun:test';
import type { UserRecord } from '../../src/auth/auth-store';
import { hashPassword } from '../../src/auth/password-hashing';
import { newSessionToken } from '../../src/auth/session-token';
import type { AppContext } from '../../src/http/app-context';
import { userJson } from '../../src/http/user-json';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { apiServerStart, sessionCookieOf, withServer } from '../fixtures/api-server';
import { databaseAvailable } from '../fixtures/test-database';

const alicePassword = 'alice correct horse';
const bobPassword = 'bob battery staple';

async function seedUser(app: AppContext, username: string, password: string): Promise<UserRecord> {
  const user = await app.users.create(
    { username, displayName: username, passwordHash: await hashPassword(password), isAdmin: false },
    apiServerStart,
  );
  if (user === 'usernameTaken') throw new Error('taken');
  return user;
}

describe.skipIf(!databaseAvailable)('session start', () => {
  test('a sign-in removes expired sessions and keeps live sessions of other users', async () => {
    await withServer(async ({ app, sql, get, post }) => {
      const alice = await seedUser(app, 'alice', alicePassword);
      const bob = await seedUser(app, 'bob', bobPassword);
      const bobLogin = await post('/api/auth/login', { username: 'bob', password: bobPassword });
      expect(bobLogin.status).toBe(200);
      const expiredAt = new Date(apiServerStart.getTime() - 1000);
      const createdAt = new Date(apiServerStart.getTime() - 40 * 24 * 60 * 60 * 1000);
      const [expired] = await sql`
        insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
        values (${newSessionToken().hash}, ${alice.id}, ${createdAt}, ${createdAt}, ${expiredAt})
        returning id`;
      expect((await post('/api/auth/login', { username: 'alice', password: alicePassword })).status).toBe(200);
      expect((await sql`select id from sessions where id = ${expired.id}`).length).toBe(0);
      expect((await sql`select id from sessions where user_id = ${bob.id}`).length).toBe(1);
      expect((await sql`select id from sessions where user_id = ${alice.id}`).length).toBe(1);
      expect(await (await get('/api/auth/me', sessionCookieOf(bobLogin))).json()).toEqual({
        user: userJson(bob),
        hasPhoto: false,
        preferences: defaultPreferences,
      });
    });
  });
});
