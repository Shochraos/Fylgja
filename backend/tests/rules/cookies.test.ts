import { expect, test } from 'bun:test';
import { readCookie } from '../../src/http/cookies';

test('reads a cookie by exact name, the first of repeated ones, skipping a malformed quoted value', () => {
  const request = new Request('http://localhost/', { headers: { cookie: 'other=1; ft_session=tok-en_1;x_ft_session=no' } });
  expect(readCookie(request, 'ft_session')).toBe('tok-en_1');
  expect(readCookie(request, 'other')).toBe('1');
  expect(readCookie(request, 'missing')).toBeUndefined();
  expect(readCookie(new Request('http://localhost/'), 'ft_session')).toBeUndefined();
  const repeated = new Request('http://localhost/', { headers: { cookie: 'ft_session=one; ft_session=two' } });
  const malformed = new Request('http://localhost/', { headers: { cookie: 'ft_session=bad"; ft_session=good' } });
  expect(readCookie(repeated, 'ft_session')).toBe('one');
  expect(readCookie(malformed, 'ft_session')).toBe('good');
});
