import { expect, test } from 'bun:test';
import { parseDisplayLabel } from '../../src/banking/display-label';

test('a label is trimmed and keeps 1 to 100 characters', () => {
  expect(parseDisplayLabel('  Giro  ')).toBe('Giro');
  expect(parseDisplayLabel('\tGiro\n')).toBe('Giro');
  expect(parseDisplayLabel('a')).toBe('a');
  expect(parseDisplayLabel('ä'.repeat(100))).toBe('ä'.repeat(100));
  expect(parseDisplayLabel('😀'.repeat(100))).toBe('😀'.repeat(100));
  expect(parseDisplayLabel(` ${'a'.repeat(100)} `)).toBe('a'.repeat(100));
});

test('a label that is empty, too long, not a string or holds a control character is refused', () => {
  const refused: readonly unknown[] = [
    '',
    '   ',
    'a'.repeat(101),
    '😀'.repeat(101),
    'a\u0000b',
    'a\u0007b',
    'a\nb',
    'a\tb',
    'a\u007fb',
    'a\u009fb',
    42,
    null,
    undefined,
    ['a'],
    { label: 'a' },
  ];
  expect(refused.map(parseDisplayLabel)).toEqual(refused.map(() => undefined));
});
