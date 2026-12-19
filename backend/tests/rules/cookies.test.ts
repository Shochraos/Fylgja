import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { readCookie, setOidcCookie, setSessionCookie } from '../../src/http/cookies';

test('setting the session cookie keeps an earlier Set-Cookie', async () => {
  const app = new Hono().get('/', (c) => {
    setOidcCookie(c, 'binding');
    setSessionCookie(c, 'abc');
    return c.body(null, 204);
  });
  const cookies = (await app.request('/')).headers.getSetCookie();
  expect(cookies.map((cookie) => cookie.split(';')[0])).toEqual(['fylgja_oidc=binding', 'fylgja_session=abc']);
});

test('reads a cookie by exact name, the first of repeated ones, skipping a malformed quoted value', () => {
  const request = new Request('http://localhost/', { headers: { cookie: 'other=1; fylgja_session=tok-en_1;x_fylgja_session=no' } });
  expect(readCookie(request, 'fylgja_session')).toBe('tok-en_1');
  expect(readCookie(request, 'other')).toBe('1');
  expect(readCookie(request, 'missing')).toBeUndefined();
  expect(readCookie(new Request('http://localhost/'), 'fylgja_session')).toBeUndefined();
  const repeated = new Request('http://localhost/', { headers: { cookie: 'fylgja_session=one; fylgja_session=two' } });
  const malformed = new Request('http://localhost/', { headers: { cookie: 'fylgja_session=bad"; fylgja_session=good' } });
  expect(readCookie(repeated, 'fylgja_session')).toBe('one');
  expect(readCookie(malformed, 'fylgja_session')).toBe('good');
});
