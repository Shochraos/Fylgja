import { expect, test } from 'bun:test';
import { canRead } from '../../src/access/item-access';

test('any access role reads', () => {
  expect(canRead('owner')).toBe(true);
  expect(canRead('viewer')).toBe(true);
});

test('a missing access row does not read', () => {
  expect(canRead(undefined)).toBe(false);
});
