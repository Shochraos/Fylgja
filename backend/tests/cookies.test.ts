import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { clearedSessionCookie, clearSessionCookie, readCookie, sessionCookie } from '../src/http/cookies';
import { cookieParts } from './fixtures/cookie-parts';

test('builds the session cookie', () => {
  expect(cookieParts(sessionCookie('abc'))).toEqual(['ft_session=abc', 'HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Lax', 'Secure']);
});

test('builds the cleared session cookie', () => {
  expect(cookieParts(clearedSessionCookie())).toEqual(['ft_session=', 'HttpOnly', 'Max-Age=0', 'Path=/', 'SameSite=Lax', 'Secure']);
});

test('clears the session cookie on a response', async () => {
  const app = new Hono().get('/', (c) => {
    clearSessionCookie(c);
    return c.body(null, 204);
  });
  const response = await app.request('/');
  expect(response.headers.get('set-cookie')).toBe(clearedSessionCookie());
});

test('reads a cookie by exact name', () => {
  const request = new Request('http://localhost/', { headers: { cookie: 'other=1; ft_session=tok-en_1;x_ft_session=no' } });
  expect(readCookie(request, 'ft_session')).toBe('tok-en_1');
  expect(readCookie(request, 'other')).toBe('1');
  expect(readCookie(request, 'missing')).toBeUndefined();
  expect(readCookie(new Request('http://localhost/'), 'ft_session')).toBeUndefined();
});

test('takes the first of repeated cookies', () => {
  const request = new Request('http://localhost/', { headers: { cookie: 'ft_session=one; ft_session=two' } });
  expect(readCookie(request, 'ft_session')).toBe('one');
});

test('skips a malformed quoted value and takes the next cookie of the same name', () => {
  const request = new Request('http://localhost/', { headers: { cookie: 'ft_session=bad"; ft_session=good' } });
  expect(readCookie(request, 'ft_session')).toBe('good');
});
