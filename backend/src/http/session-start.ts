import type { UserRecord } from '../auth/auth-store';
import { newSessionToken } from '../auth/session-token';
import type { AppContext } from './app-context';
import { sessionCookie } from './cookies';
import { jsonResponse } from './json-response';
import { userJson } from './user-json';

export async function issueSessionCookie(app: AppContext, user: UserRecord): Promise<string> {
  const { token, hash } = newSessionToken();
  const now = app.clock();
  await app.sessions.removeExpired(now);
  await app.sessions.create(user.id, hash, now);
  return sessionCookie(token);
}

export async function startSession(app: AppContext, user: UserRecord, status: number): Promise<Response> {
  return jsonResponse({ user: userJson(user) }, status, { 'set-cookie': await issueSessionCookie(app, user) });
}
