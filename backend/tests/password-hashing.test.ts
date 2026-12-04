import { describe, expect, test } from 'bun:test';
import { hashPassword, verifyPassword } from '../src/auth/password-hashing';

describe('password hashing', () => {
  test('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
  });

  test('composed and decomposed forms verify equal', async () => {
    const composed = 'caf\u00e9-password';
    const decomposed = 'cafe\u0301-password';
    expect(await verifyPassword(decomposed, await hashPassword(composed))).toBe(true);
    expect(await verifyPassword(composed, await hashPassword(decomposed))).toBe(true);
  });

  test('a missing hash never verifies', async () => {
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('correct horse battery', null)).toBe(false);
  });

  test('a malformed hash does not verify', async () => {
    expect(await verifyPassword('correct horse battery', 'not-a-hash')).toBe(false);
  });
});
