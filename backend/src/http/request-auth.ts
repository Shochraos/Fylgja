import type { SessionRecord, UserRecord } from '../auth/auth-store';
import { isSessionLive, sessionLifetime } from '../auth/session-lifetime';
import { hashSessionToken } from '../auth/session-token';
import type { AppContext } from './app-context';
import { readCookie, sessionCookieName } from './cookies';

export interface ResolvedSession {
  readonly user: UserRecord;
  readonly session: SessionRecord;
}

async function liveSession(app: AppContext, request: Request, now: Date): Promise<SessionRecord | undefined> {
  const token = readCookie(request, sessionCookieName);
  const hash = token === undefined ? undefined : hashSessionToken(token);
  const session = hash === undefined ? undefined : await app.sessions.findByHash(hash);
  if (session === undefined || isSessionLive(session, now)) return session;
  await app.sessions.remove(session.id);
  return undefined;
}

async function touched(app: AppContext, session: SessionRecord, now: Date): Promise<SessionRecord> {
  if (now.getTime() - session.lastSeenAt.getTime() < sessionLifetime.touchEveryMs) return session;
  await app.sessions.touch(session.id, now);
  return { ...session, lastSeenAt: now };
}

export async function resolveSession(app: AppContext, request: Request): Promise<ResolvedSession | undefined> {
  const now = app.clock();
  const session = await liveSession(app, request, now);
  if (session === undefined) return undefined;
  const user = await app.users.findById(session.userId);
  if (user === undefined || user.disabled) return undefined;
  return { user, session: await touched(app, session, now) };
}
