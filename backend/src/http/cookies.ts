import type { Context } from 'hono';
import { generateCookie, setCookie } from 'hono/cookie';
import { type CookieOptions, parse } from 'hono/utils/cookie';

export const sessionCookieName = 'ft_session';
const sessionMaxAgeSeconds = 2_592_000;
const sessionAttributes: CookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'Lax' };
const clearedAttributes: CookieOptions = { ...sessionAttributes, maxAge: 0 };

export function sessionCookie(token: string): string {
  return generateCookie(sessionCookieName, token, { ...sessionAttributes, maxAge: sessionMaxAgeSeconds });
}

export function clearedSessionCookie(): string {
  return generateCookie(sessionCookieName, '', clearedAttributes);
}

export function clearSessionCookie(c: Context): void {
  setCookie(c, sessionCookieName, '', clearedAttributes);
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie');
  return header === null ? undefined : parse(header, name)[name];
}
