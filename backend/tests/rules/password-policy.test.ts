import { describe, expect, test } from 'bun:test';
import { isAcceptablePassword, normalizePassword } from '../../src/auth/password-policy';

describe('normalizePassword', () => {
  test('composes to NFC', () => {
    expect(normalizePassword('e\u0301')).toBe('\u00e9');
    expect(normalizePassword('\u00e9')).toBe('\u00e9');
  });
});

describe('isAcceptablePassword', () => {
  test('accepts 12 to 256 code points of any kind, not UTF-16 units', () => {
    expect(isAcceptablePassword('a'.repeat(11))).toBe(false);
    expect(isAcceptablePassword('a'.repeat(12))).toBe(true);
    expect(isAcceptablePassword('a'.repeat(256))).toBe(true);
    expect(isAcceptablePassword('a'.repeat(257))).toBe(false);
    expect(isAcceptablePassword('\u{1F600}'.repeat(12))).toBe(true);
    expect(isAcceptablePassword('\u{1F600}'.repeat(256))).toBe(true);
    expect(isAcceptablePassword('\u{1F600}'.repeat(257))).toBe(false);
    expect(isAcceptablePassword(' '.repeat(12))).toBe(true);
  });

  test('counts after NFC', () => {
    expect(isAcceptablePassword('e\u0301'.repeat(11))).toBe(false);
    expect(isAcceptablePassword('e\u0301'.repeat(12))).toBe(true);
  });
});
