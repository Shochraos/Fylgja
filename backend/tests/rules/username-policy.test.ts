import { describe, expect, test } from 'bun:test';
import { normalizeUsername, usernameFromClaim } from '../../src/auth/username-policy';

describe('normalizeUsername', () => {
  test('trims and lower-cases', () => {
    expect(normalizeUsername(' Alice ')).toBe('alice');
    expect(normalizeUsername('A.b_c-1')).toBe('a.b_c-1');
  });

  test('accepts 3 and 64 characters', () => {
    expect(normalizeUsername('abc')).toBe('abc');
    expect(normalizeUsername('a'.repeat(64))).toBe('a'.repeat(64));
  });

  test.each(['Ab', 'a b', '', '   ', 'a'.repeat(65), 'adm!n', 'j\u00f6hn', 'a\nbc'])('rejects %p', (text) => {
    expect(normalizeUsername(text)).toBeUndefined();
  });
});

describe('usernameFromClaim', () => {
  test('replaces characters outside the set', () => {
    expect(usernameFromClaim('J\u00f6hn Doe')).toBe('j-hn-doe');
    expect(usernameFromClaim('Alice.Smith')).toBe('alice.smith');
  });

  test('falls back to user', () => {
    expect(usernameFromClaim(undefined)).toBe('user');
    expect(usernameFromClaim(null)).toBe('user');
    expect(usernameFromClaim(42)).toBe('user');
    expect(usernameFromClaim('')).toBe('user');
    expect(usernameFromClaim('ab')).toBe('user');
  });

  test('strips leading and trailing punctuation before the fallback', () => {
    expect(usernameFromClaim(' bob')).toBe('bob');
    expect(usernameFromClaim('-.Bob_')).toBe('bob');
    expect(usernameFromClaim('!!!')).toBe('user');
    expect(usernameFromClaim('a!!')).toBe('user');
    expect(usernameFromClaim('a.b')).toBe('a.b');
  });

  test('strips punctuation left at the end by the 64-character cut', () => {
    expect(usernameFromClaim(`${'a'.repeat(63)} b`)).toBe('a'.repeat(63));
  });

  test('trims to 64 characters', () => {
    expect(usernameFromClaim('B'.repeat(80))).toBe('b'.repeat(64));
  });

  test('always yields a valid username', () => {
    for (const claim of ['J\u00f6hn Doe', ' bob', '!!!', '\u{1F600}\u{1F600}\u{1F600}', 'x'.repeat(100), undefined, 'ab']) {
      const username = usernameFromClaim(claim);
      expect(normalizeUsername(username)).toBe(username);
    }
  });
});
