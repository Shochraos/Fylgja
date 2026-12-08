import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { hashPassword, verifyPassword } from '../../src/auth/password-hashing';

afterEach(() => {
  mock.restore();
});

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

  test('a missing hash never verifies and verifies once against the argon2id dummy hash', async () => {
    const verify = spyOn(Bun.password, 'verify');
    expect(await verifyPassword('x', null)).toBe(false);
    expect(verify).toHaveBeenCalledTimes(1);
    const [, hash] = verify.mock.calls[0] ?? [];
    expect(String(hash).startsWith('$argon2id$v=19$m=65536,t=2,p=1$')).toBe(true);
    expect(await verifyPassword('correct horse battery', null)).toBe(false);
  });

  test('a malformed or failing stored hash is false while a failing dummy verify surfaces', async () => {
    expect(await verifyPassword('correct horse battery', 'not-a-hash')).toBe(false);
    spyOn(Bun.password, 'verify').mockRejectedValue(new Error('broken'));
    await expect(verifyPassword('x', null)).rejects.toThrow('broken');
    expect(await verifyPassword('x', 'h')).toBe(false);
  });
});
