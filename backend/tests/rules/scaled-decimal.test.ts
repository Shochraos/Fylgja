import { expect, test } from 'bun:test';
import { scaledDecimal } from '../../src/decimals/scaled-decimal';

test('reads a decimal string as an integer with its scale', () => {
  expect(scaledDecimal('12.345')).toEqual({ value: 12345n, scale: 3 });
  expect(scaledDecimal('-0.5')).toEqual({ value: -5n, scale: 1 });
  expect(scaledDecimal('7')).toEqual({ value: 7n, scale: 0 });
  expect(scaledDecimal('10.000')).toEqual({ value: 10000n, scale: 3 });
  expect(scaledDecimal('007')).toEqual({ value: 7n, scale: 0 });
});

test('refuses text that is not a plain decimal', () => {
  for (const text of ['', 'x', '1e3', '1,5', '.5', '5.', '+1', ' 1', '1 ', '--1', '-', 'NaN']) {
    expect(scaledDecimal(text)).toBeUndefined();
  }
});
