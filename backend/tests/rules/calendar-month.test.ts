import { expect, test } from 'bun:test';
import {
  addDays,
  daysOfMonth,
  isCalendarMonth,
  lastDayOfPreviousMonth,
  monthEndsBefore,
  monthOf,
  monthRange,
  previousMonth,
} from '../../src/dates/calendar-month';

test('lists the months of a range, both ends included', () => {
  expect(monthRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  expect(monthRange('2026-03', '2026-03')).toEqual(['2026-03']);
  expect(monthRange('2026-04', '2026-03')).toEqual([]);
});

test('adds and subtracts days across month and year ends', () => {
  expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
  expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  expect(addDays('2026-03-10', -6)).toBe('2026-03-04');
  expect(addDays('2026-03-29', 0)).toBe('2026-03-29');
});

test('the last day of the previous month follows month lengths and leap years', () => {
  expect(lastDayOfPreviousMonth('2026-03-15')).toBe('2026-02-28');
  expect(lastDayOfPreviousMonth('2028-03-01')).toBe('2028-02-29');
  expect(lastDayOfPreviousMonth('2026-01-01')).toBe('2025-12-31');
  expect(lastDayOfPreviousMonth('2026-05-31')).toBe('2026-04-30');
});

test('lists every day of a month in order', () => {
  const february = daysOfMonth('2026-02');
  expect(february).toHaveLength(28);
  expect(february[0]).toBe('2026-02-01');
  expect(february[27]).toBe('2026-02-28');
  expect(daysOfMonth('2028-02')).toHaveLength(29);
  expect(daysOfMonth('2026-12')).toHaveLength(31);
});

test('finds the month of a day and the previous month', () => {
  expect(monthOf('2026-12-05')).toBe('2026-12');
  expect(previousMonth('2026-01')).toBe('2025-12');
  expect(previousMonth('2026-03')).toBe('2026-02');
});

test('lists the month ends before a day, oldest first', () => {
  expect(monthEndsBefore('2026-01-10', 2)).toEqual(['2025-11-30', '2025-12-31']);
  expect(monthEndsBefore('2026-03-31', 3)).toEqual(['2025-12-31', '2026-01-31', '2026-02-28']);
  expect(monthEndsBefore('2026-03-31', 0)).toEqual([]);
});

test('accepts only real calendar months in YYYY-MM form', () => {
  expect(isCalendarMonth('2026-12')).toBe(true);
  expect(isCalendarMonth('2026-01')).toBe(true);
  for (const value of [
    '0000-01',
    '1999-12',
    '2100-01',
    '2026-13',
    '2026-00',
    '2026-1',
    '2026-12-01',
    '202612',
    ' 2026-12',
    '',
    202612,
    null,
    undefined,
  ]) {
    expect(isCalendarMonth(value)).toBe(false);
  }
});
