import { expect, test } from 'bun:test';
import { isCalendarDate as fintsCalendarDate } from '../../src/banking/fints/checks';
import { isCalendarDate } from '../../src/dates/calendar-date';

test('accepts real calendar dates in YYYY-MM-DD form', () => {
  for (const value of ['2026-01-31', '2024-02-29', '1999-12-31', '0001-01-01']) expect(isCalendarDate(value)).toBe(true);
});

test('refuses impossible dates, other formats and non-strings', () => {
  for (const value of [
    '2026-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-01-32',
    '2026-1-31',
    '20260131',
    '2026-01-31T00:00:00Z',
    ' 2026-01-31',
    '',
    20260131,
    null,
    undefined,
  ]) {
    expect(isCalendarDate(value)).toBe(false);
  }
});

test('the FinTS checks module re-exports the same function', () => {
  expect(fintsCalendarDate).toBe(isCalendarDate);
});
