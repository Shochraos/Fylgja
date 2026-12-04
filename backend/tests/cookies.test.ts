import { expect, test } from 'bun:test';
import { clearedSessionCookie, readCookie, sessionCookie } from '../src/http/cookies';

test('builds the session cookie', () => {
  expect(sessionCookie('abc')).toBe('ft_session=abc; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000');
});

test('builds the cleared session cookie', () => {
  expect(clearedSessionCookie()).toBe('ft_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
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
