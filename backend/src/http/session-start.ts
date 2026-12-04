import type { Context } from 'hono';
import type { UserRecord } from '../auth/auth-store';
import { newSessionToken } from '../auth/session-token';
import type { AppContext } from './app-context';
import { sessionCookie } from './cookies';

export async function issueSessionCookie(app: AppContext, user: UserRecord): Promise<string> {
  const { token, hash } = newSessionToken();
  const now = app.clock();
  await app.sessions.removeExpired(now);
  await app.sessions.create(user.id, hash, now);
  return sessionCookie(token);
}

export async function startSession(c: Context, app: AppContext, user: UserRecord): Promise<void> {
  c.header('Set-Cookie', await issueSessionCookie(app, user));
}
