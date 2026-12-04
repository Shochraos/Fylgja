import { expect, test } from 'bun:test';
import { parseDateRange, parseLimit, parseStatementId } from '../src/http/read-query';

test('parseLimit uses the default, accepts 1 to max and refuses the rest', () => {
  expect(parseLimit(null, 100, 500)).toBe(100);
  expect(parseLimit('1', 100, 500)).toBe(1);
  expect(parseLimit('500', 100, 500)).toBe(500);
  for (const text of ['0', '501', '', '-1', '1.5', '01', 'abc', '1e2', ' 5', '99999']) {
    expect(`${text} ${String(parseLimit(text, 100, 500))}`).toBe(`${text} invalidRequest`);
  }
});

test('parseDateRange accepts optional calendar dates in order', () => {
  expect(parseDateRange(new URLSearchParams(''))).toEqual({ from: undefined, to: undefined });
  expect(parseDateRange(new URLSearchParams('from=2026-01-01'))).toEqual({ from: '2026-01-01', to: undefined });
  expect(parseDateRange(new URLSearchParams('from=2026-01-01&to=2026-01-01'))).toEqual({ from: '2026-01-01', to: '2026-01-01' });
});

test('parseDateRange refuses invalid dates and from after to', () => {
  for (const query of ['from=2026-02-30', 'to=yesterday', 'from=', 'from=2026-01-02&to=2026-01-01', 'to=2026-01-01T00:00:00Z']) {
    expect(`${query} ${String(parseDateRange(new URLSearchParams(query)))}`).toBe(`${query} invalidRequest`);
  }
});

test('parseStatementId accepts positive integers only', () => {
  expect(parseStatementId('1')).toBe(1);
  expect(parseStatementId('123456789012345')).toBe(123_456_789_012_345);
  for (const text of [undefined, '', '0', '-1', '01', '1.0', 'abc', '1234567890123456']) expect(parseStatementId(text)).toBeUndefined();
});
