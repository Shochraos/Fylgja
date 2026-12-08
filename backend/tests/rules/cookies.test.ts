import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { clearOidcCookie, clearSessionCookie, readCookie, readOidcCookie, setOidcCookie, setSessionCookie } from '../../src/http/cookies';
import { cookieParts } from '../fixtures/cookie-parts';

test('sets the session cookie on a response', async () => {
  const app = new Hono().get('/', (c) => {
    setSessionCookie(c, 'abc');
    return c.body(null, 204);
  });
  const response = await app.request('/');
  expect(response.headers.getSetCookie().length).toBe(1);
  expect(cookieParts(response.headers.get('set-cookie'))).toEqual([
    'ft_session=abc',
    'HttpOnly',
    'Max-Age=2592000',
    'Path=/',
    'SameSite=Lax',
    'Secure',
  ]);
});

test('setting the session cookie keeps an earlier Set-Cookie', async () => {
  const app = new Hono().get('/', (c) => {
    setOidcCookie(c, 'binding');
    setSessionCookie(c, 'abc');
    return c.body(null, 204);
  });
  const cookies = (await app.request('/')).headers.getSetCookie();
  expect(cookies.map((cookie) => cookie.split(';')[0])).toEqual(['ft_oidc=binding', 'ft_session=abc']);
});

test('clears the session cookie on a response', async () => {
  const app = new Hono().get('/', (c) => {
    clearSessionCookie(c);
    return c.body(null, 204);
  });
  const response = await app.request('/');
  expect(response.headers.getSetCookie().length).toBe(1);
  expect(cookieParts(response.headers.get('set-cookie'))).toEqual([
    'ft_session=',
    'HttpOnly',
    'Max-Age=0',
    'Path=/',
    'SameSite=Lax',
    'Secure',
  ]);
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

test('sets, reads and clears the OIDC flow cookie', async () => {
  const app = new Hono()
    .get('/set', (c) => {
      setOidcCookie(c, 'binding');
      return c.body(null, 204);
    })
    .get('/clear', (c) => {
      clearOidcCookie(c);
      return c.body(null, 204);
    })
    .get('/read', (c) => c.text(readOidcCookie(c) ?? '-'));
  const set = await app.request('/set');
  expect(set.headers.getSetCookie().length).toBe(1);
  expect(cookieParts(set.headers.get('set-cookie'))).toEqual([
    'ft_oidc=binding',
    'HttpOnly',
    'Max-Age=600',
    'Path=/api/auth/oidc',
    'SameSite=Lax',
    'Secure',
  ]);
  const cleared = await app.request('/clear');
  expect(cleared.headers.getSetCookie().length).toBe(1);
  expect(cookieParts(cleared.headers.get('set-cookie'))).toEqual([
    'ft_oidc=',
    'HttpOnly',
    'Max-Age=0',
    'Path=/api/auth/oidc',
    'SameSite=Lax',
    'Secure',
  ]);
  expect(await (await app.request('/read', { headers: { cookie: 'ft_session=s; ft_oidc=flow; ft_oidc=late' } })).text()).toBe('flow');
  expect(await (await app.request('/read')).text()).toBe('-');
});
