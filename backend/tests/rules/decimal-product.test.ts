import { expect, test } from 'bun:test';
import { decimalProduct, decimalSum, productMinor, roundedMinor } from '../../src/net-worth/decimal-product';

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

test('keeps the exact product with its scale', () => {
  expect(decimalProduct('1.5', '-0.25')).toEqual({ value: -375n, scale: 3 });
  expect(decimalProduct('1', 'x')).toBeUndefined();
});

test('sums exact decimals at a common scale and rounds once', () => {
  const half = { value: 5n, scale: 3 };
  expect(decimalSum([half, half])).toEqual({ value: 10n, scale: 3 });
  expect(
    decimalSum([
      { value: 12n, scale: 1 },
      { value: 3n, scale: 0 },
    ]),
  ).toEqual({ value: 42n, scale: 1 });
  expect(decimalSum([])).toEqual({ value: 0n, scale: 0 });
  expect(roundedMinor(decimalSum([half, half]), 2)).toBe(1n);
  expect(roundedMinor({ value: -5n, scale: 3 }, 2)).toBe(-1n);
  expect(roundedMinor({ value: 5n, scale: 0 }, 2)).toBe(500n);
  expect(roundedMinor(half, -1)).toBeUndefined();
});
