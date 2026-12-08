import { describe, expect, test } from 'bun:test';
import { hashSessionToken, newSessionToken } from '../../src/auth/session-token';

describe('session tokens', () => {
  test('a new token is 43 base64url characters', () => {
    const { token } = newSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  test('the hash is SHA-256 of the token and equal on recompute', () => {
    const { token, hash } = newSessionToken();
    expect(hash).toBeInstanceOf(Uint8Array);
    expect(hash.length).toBe(32);
    expect(hashSessionToken(token)).toEqual(hash);
    const expected = new Uint8Array(new Bun.CryptoHasher('sha256').update(token).digest());
    expect(hash).toEqual(expected);
  });

  test('tokens differ', () => {
    expect(newSessionToken().token).not.toBe(newSessionToken().token);
  });

  test.each([
    'short',
    '',
    'a'.repeat(42),
    'a'.repeat(44),
    `${'a'.repeat(42)}=`,
    `${'a'.repeat(42)}+`,
    `${'a'.repeat(43)}\n`,
    `${'a'.repeat(42)}\u00e9`,
  ])('rejects %p', (token) => {
    expect(hashSessionToken(token)).toBeUndefined();
  });
});
