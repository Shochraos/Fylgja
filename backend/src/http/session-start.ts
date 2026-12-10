import type { Context } from 'hono';
import type { UserRecord } from '../auth/auth-store';
import { newSessionToken } from '../auth/session-token';
import type { AppContext } from './app-context';
import { setSessionCookie } from './cookies';

async function createSession(app: AppContext, user: UserRecord, verifiedPasswordHash?: string): Promise<string | undefined> {
  const { token, hash } = newSessionToken();
  const now = app.clock();
  await app.sessions.removeExpired(now);
  const session = await app.sessions.create(user.id, hash, now, verifiedPasswordHash);
  return session === undefined ? undefined : token;
}

export async function startSession(c: Context, app: AppContext, user: UserRecord, verifiedPasswordHash?: string): Promise<boolean> {
  const token = await createSession(app, user, verifiedPasswordHash);
  if (token === undefined) return false;
  setSessionCookie(c, token);
  return true;
}

export async function startNewUserSession(c: Context, app: AppContext, user: UserRecord): Promise<void> {
  if (!(await startSession(c, app, user))) throw new Error('new user has no session');
}
