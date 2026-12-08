import { expect, test } from 'bun:test';
import { bankKindOf } from '../../src/banking/listed-entry';

test.each([
  [0, null],
  [1, 'checking'],
  [9, 'checking'],
  [10, 'savings'],
  [19, 'savings'],
  [20, null],
  [30, 'depot'],
  [39, 'depot'],
  [50, 'creditCard'],
  [59, 'creditCard'],
  [60, null],
  [undefined, null],
] as const)('bankKindOf(%p) is %p', (code, kind) => {
  expect(bankKindOf(code)).toBe(kind);
});

test.each([29, 40, 49, 1.5, -1, Number.NaN])('bankKindOf(%p) is null', (code) => {
  expect(bankKindOf(code)).toBeNull();
});
