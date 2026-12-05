import { expect, test } from 'bun:test';
import { productMinor } from '../src/net-worth/decimal-product';

test('multiplies exactly into minor units', () => {
  expect(productMinor('10', '12.345', 2)).toBe(12345n);
  expect(productMinor('3', '2', 2)).toBe(600n);
  expect(productMinor('1.5', '2.25', 4)).toBe(33750n);
});

test('rounds once, half away from zero', () => {
  expect(productMinor('0.5', '0.01', 2)).toBe(1n);
  expect(productMinor('-0.5', '0.01', 2)).toBe(-1n);
  expect(productMinor('0.4', '0.01', 2)).toBe(0n);
  expect(productMinor('0.333', '0.333', 2)).toBe(11n);
  expect(productMinor('2.5', '1', 0)).toBe(3n);
  expect(productMinor('-2.5', '1', 0)).toBe(-3n);
});

test('accepts trailing fraction zeros', () => {
  expect(productMinor('10.000', '12.3450', 2)).toBe(12345n);
});

test('a non-decimal input has no product', () => {
  expect(productMinor('3', 'x', 2)).toBeUndefined();
  for (const value of ['', '1e3', '1,5', '.5', '5.', '+1', ' 1', 'NaN', 'Infinity', '--1']) {
    expect(productMinor(value, '1', 2)).toBeUndefined();
  }
});
