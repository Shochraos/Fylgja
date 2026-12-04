import { expect, test } from 'bun:test';
import { failure, jsonResponse } from '../src/http/json-response';

test('serializes bigint values as exact strings', async () => {
  const response = jsonResponse({ amountMinor: 9_007_199_254_740_993n, nested: [-1n] });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('{"amountMinor":"9007199254740993","nested":["-1"]}');
});

test('always sets JSON content type and no-store', () => {
  const response = jsonResponse({ ok: true }, 201, { 'cache-control': 'max-age=60', 'set-cookie': 'a=b' });
  expect(response.status).toBe(201);
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('set-cookie')).toBe('a=b');
});

test('builds a failure with the reason status', async () => {
  const response = failure('tooManyAttempts', { 'set-cookie': 'x=y' });
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: 'tooManyAttempts' });
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('set-cookie')).toBe('x=y');
});
