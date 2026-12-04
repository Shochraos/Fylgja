import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { UserRecord } from '../src/auth/auth-store';
import { adminFailures, adminGuard } from '../src/http/admin-guard';
import type { SignedInEnv } from '../src/http/api-env';

const createdAt = new Date('2026-12-01T00:00:00.000Z');

function signedInAs(isAdmin: boolean): Hono<SignedInEnv> {
  const user: UserRecord = {
    id: '00000000-0000-4000-8000-000000000001',
    username: 'alice',
    displayName: 'Alice',
    passwordHash: null,
    isAdmin,
    disabled: false,
    mustChangePassword: false,
    createdAt,
  };
  const signIn = createMiddleware<SignedInEnv>(async (c, next) => {
    c.set('user', user);
    c.set('session', { id: 's', userId: user.id, createdAt, lastSeenAt: createdAt });
    await next();
  });
  return new Hono<SignedInEnv>().get('/admin', signIn, adminGuard, (c) => c.json({ admin: c.var.user.username }));
}

test('a non-admin gets 403 adminRequired', async () => {
  const response = await signedInAs(false).request('/admin');
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'adminRequired' });
});

test('an admin reaches the handler', async () => {
  const response = await signedInAs(true).request('/admin');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ admin: 'alice' });
});

test('the admin failures are the session and admin guard reasons', async () => {
  const refused = (await (await signedInAs(false).request('/admin')).json()) as { error: string };
  expect([...adminFailures] as string[]).toContain(refused.error);
  expect([...adminFailures]).toEqual(['signInRequired', 'passwordChangeRequired', 'adminRequired']);
});
