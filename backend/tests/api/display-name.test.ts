import { describe, expect, test } from 'bun:test';
import { displayNameMaximum, parseDisplayName } from '../../src/auth/display-name';

const refused = { reason: 'displayNameInvalid' } as const;

describe('parseDisplayName', () => {
  test('trims the name', () => {
    expect(parseDisplayName('  Ann  ')).toEqual({ displayName: 'Ann' });
  });

  test('counts code points up to the maximum', () => {
    const long = '😀'.repeat(displayNameMaximum);
    expect(displayNameMaximum).toBe(100);
    expect(parseDisplayName(long)).toEqual({ displayName: long });
  });

  test.each<[string, unknown]>([
    ['an empty name', ''],
    ['a blank name', '   '],
    ['101 code points', 'ä'.repeat(101)],
    ['a number', 7],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s', (_case, value) => {
    expect(parseDisplayName(value)).toEqual(refused);
  });
});
