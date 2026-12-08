import { expect, test } from 'bun:test';
import { isAllowedOrigin } from '../../src/http/origin-check';

const publicUrl = new URL('https://money.example.org');

test('with a public URL only its origin passes', () => {
  expect(isAllowedOrigin({ origin: 'https://money.example.org', host: 'anything' }, publicUrl)).toBe(true);
  expect(isAllowedOrigin({ origin: 'https://evil.example.org', host: 'money.example.org' }, publicUrl)).toBe(false);
  expect(isAllowedOrigin({ origin: 'http://money.example.org', host: 'money.example.org' }, publicUrl)).toBe(false);
  expect(isAllowedOrigin({ origin: null, host: 'money.example.org' }, publicUrl)).toBe(false);
});

test('http://localhost:8080 is accepted without a public URL', () => {
  expect(isAllowedOrigin({ origin: 'http://localhost:8080', host: 'localhost:8080' }, undefined)).toBe(true);
  expect(isAllowedOrigin({ origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }, undefined)).toBe(true);
});

test('an http://evil.test Host is refused without a public URL', () => {
  expect(isAllowedOrigin({ origin: 'http://evil.test', host: 'evil.test' }, undefined)).toBe(false);
  expect(isAllowedOrigin({ origin: 'http://evil.test:8080', host: 'evil.test:8080' }, undefined)).toBe(false);
});

test('without a public URL the origin must match the local Host', () => {
  expect(isAllowedOrigin({ origin: 'http://localhost:8081', host: 'localhost:8080' }, undefined)).toBe(false);
  expect(isAllowedOrigin({ origin: 'http://evil.test', host: 'localhost:8080' }, undefined)).toBe(false);
  expect(isAllowedOrigin({ origin: 'http://localhost', host: 'localhost' }, undefined)).toBe(false);
  expect(isAllowedOrigin({ origin: null, host: 'localhost:8080' }, undefined)).toBe(false);
  expect(isAllowedOrigin({ origin: 'http://localhost:8080', host: null }, undefined)).toBe(false);
});
