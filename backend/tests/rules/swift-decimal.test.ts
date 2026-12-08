import { expect, test } from 'bun:test';
import { isCanonicalDecimal, minorUnits, swiftDecimal } from '../../src/banking/fints/swift-decimal';

test('converts SWIFT decimals to canonical decimal strings', () => {
  expect(swiftDecimal('0,')).toBe('0');
  expect(swiftDecimal('00012,500')).toBe('12.5');
  expect(swiftDecimal('N5,')).toBe('-5');
  expect(swiftDecimal('1')).toBe('1');
  expect(swiftDecimal('15,5')).toBe('15.5');
  expect(swiftDecimal('221,2012438')).toBe('221.2012438');
  expect(swiftDecimal('N0,000')).toBe('0');
  expect(swiftDecimal('0,0000000001')).toBe('0.0000000001');
  expect(swiftDecimal('999999999999999,9999999999')).toBe('999999999999999.9999999999');
});

test('refuses everything that is not a SWIFT decimal', () => {
  for (const text of [',5', '', 'N', 'N,5', '-5', '1.5', '1,5,0', ' 1', '1 ', 'n5', '+5', '1e3', '1,5\n']) {
    expect(swiftDecimal(text)).toBeUndefined();
  }
});

test('refuses more than 15 integer or 10 fraction digits before dropping zeros', () => {
  expect(swiftDecimal('1234567890123456,')).toBeUndefined();
  expect(swiftDecimal('0000000000000001')).toBeUndefined();
  expect(swiftDecimal('123456789012345,')).toBe('123456789012345');
  expect(swiftDecimal('1,12345678901')).toBeUndefined();
  expect(swiftDecimal('1,10000000000')).toBeUndefined();
  expect(swiftDecimal('1,1234567890')).toBe('1.123456789');
});

test('recognizes canonical decimal strings', () => {
  for (const value of ['0', '1', '-5', '12.5', '0.0000000001', '999999999999999.9999999999']) {
    expect(isCanonicalDecimal(value)).toBe(true);
  }
  for (const value of ['-0', '01', '1.', '1.50', '.5', '1,5', '1234567890123456', '0.00000000001', '', 5, undefined, null]) {
    expect(isCanonicalDecimal(value)).toBe(false);
  }
});

test('converts canonical decimals to exact minor units', () => {
  expect(minorUnits('12.3', 2)).toBe(1230n);
  expect(minorUnits('12.34', 2)).toBe(1234n);
  expect(minorUnits('-5', 2)).toBe(-500n);
  expect(minorUnits('0', 2)).toBe(0n);
  expect(minorUnits('123456789012345.67', 2)).toBe(12345678901234567n);
  expect(minorUnits('7', 0)).toBe(7n);
});

test('refuses minor units for too many fraction digits or a non-canonical decimal', () => {
  expect(minorUnits('0.001', 2)).toBeUndefined();
  expect(minorUnits('1.5', 0)).toBeUndefined();
  expect(minorUnits('12.30', 2)).toBeUndefined();
  expect(minorUnits('-0', 2)).toBeUndefined();
  expect(minorUnits('12,3', 2)).toBeUndefined();
  expect(minorUnits('1', -1)).toBeUndefined();
  expect(minorUnits('1', 1.5)).toBeUndefined();
});
