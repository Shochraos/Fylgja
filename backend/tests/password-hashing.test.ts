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

  test('a malformed stored hash does not verify and returns quickly', async () => {
    const started = performance.now();
    expect(await verifyPassword('correct horse battery', 'not-a-hash')).toBe(false);
    expect(performance.now() - started).toBeLessThan(10);
  });

  test('a missing hash still runs a full argon2id verify against the dummy hash', async () => {
    const started = performance.now();
    expect(await verifyPassword('correct horse battery', null)).toBe(false);
    expect(performance.now() - started).toBeGreaterThanOrEqual(10);
  });
});
