import type { Context } from 'hono';
import { deleteCookie, generateCookie, getCookie, setCookie } from 'hono/cookie';
import { type CookieOptions, parse } from 'hono/utils/cookie';

export const sessionCookieName = 'ft_session';
const sessionMaxAgeSeconds = 2_592_000;
const sessionAttributes: CookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'Lax' };
const clearedAttributes: CookieOptions = { ...sessionAttributes, maxAge: 0 };
const oidcCookieName = 'ft_oidc';
const oidcMaxAgeSeconds = 600;
const oidcAttributes: CookieOptions = { path: '/api/auth/oidc', httpOnly: true, secure: true, sameSite: 'Lax' };

export function sessionCookie(token: string): string {
  return generateCookie(sessionCookieName, token, { ...sessionAttributes, maxAge: sessionMaxAgeSeconds });
}

export function clearSessionCookie(c: Context): void {
  setCookie(c, sessionCookieName, '', clearedAttributes);
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie');
  return header === null ? undefined : parse(header, name)[name];
}

export function setOidcCookie(c: Context, binding: string): void {
  setCookie(c, oidcCookieName, binding, { ...oidcAttributes, maxAge: oidcMaxAgeSeconds });
}

export function clearOidcCookie(c: Context): void {
  deleteCookie(c, oidcCookieName, oidcAttributes);
}

export function readOidcCookie(c: Context): string | undefined {
  return getCookie(c, oidcCookieName);
}
