import { expect, test } from 'bun:test';
import { formatClockTime, nextRunAt, parseClockTime, parseSyncTime } from '../src/sync-jobs/sync-time';

const six = { hour: 6, minute: 0 };

test('defaults to 06:00 when unset or empty', () => {
  expect(parseSyncTime(undefined)).toEqual(six);
  expect(parseSyncTime('')).toEqual(six);
});

test('turns the scheduler off for off', () => {
  expect(parseSyncTime('off')).toBe('off');
});

test('parses HH:MM in 24 hour form', () => {
  const cases: [string, { hour: number; minute: number }][] = [
    ['00:00', { hour: 0, minute: 0 }],
    ['06:00', six],
    ['09:05', { hour: 9, minute: 5 }],
    ['13:30', { hour: 13, minute: 30 }],
    ['23:59', { hour: 23, minute: 59 }],
  ];
  for (const [text, time] of cases) expect(parseSyncTime(text)).toEqual(time);
});

test('refuses anything else', () => {
  for (const text of ['6:00', '24:00', ' 06:00', '06:00 ', 'OFF', 'Off', '06:60', '0600', '06:00:00', '6', '-1:00', '٠٦:٠٠']) {
    expect(parseSyncTime(text)).toBe('syncTimeInvalid');
  }
});

test('parses and formats a clock time', () => {
  expect(parseClockTime('09:05')).toEqual({ hour: 9, minute: 5 });
  expect(parseClockTime('23:59')).toEqual({ hour: 23, minute: 59 });
  for (const text of ['6:00', '24:00', 'off', '', '06:00 ']) expect(parseClockTime(text)).toBeUndefined();
  expect(formatClockTime({ hour: 6, minute: 0 })).toBe('06:00');
  expect(formatClockTime({ hour: 23, minute: 5 })).toBe('23:05');
});

function next(now: string, time: { hour: number; minute: number }): string {
  return nextRunAt(new Date(now), time).toISOString();
}

test('runs later the same day when the time is still ahead', () => {
  expect(next('2026-01-15T04:00:00.000Z', six)).toBe('2026-01-15T05:00:00.000Z');
});

test('runs later the same local day when now is in local hour 0', () => {
  expect(next('2026-07-14T22:30:00.000Z', six)).toBe('2026-07-15T04:00:00.000Z');
});

test('runs the next day when the time has passed', () => {
  expect(next('2026-01-15T05:00:00.001Z', six)).toBe('2026-01-16T05:00:00.000Z');
  expect(next('2026-01-15T12:00:00.000Z', six)).toBe('2026-01-16T05:00:00.000Z');
});

test('runs the next day when now is exactly the time', () => {
  expect(next('2026-01-15T05:00:00.000Z', six)).toBe('2026-01-16T05:00:00.000Z');
});

test('follows the Berlin offset in winter and summer', () => {
  expect(next('2026-01-15T00:00:00.000Z', six)).toBe('2026-01-15T05:00:00.000Z');
  expect(next('2026-07-15T00:00:00.000Z', six)).toBe('2026-07-15T04:00:00.000Z');
});

test('crosses the DST changes at the local wall time', () => {
  expect(next('2026-03-28T12:00:00.000Z', six)).toBe('2026-03-29T04:00:00.000Z');
  expect(next('2026-10-24T12:00:00.000Z', six)).toBe('2026-10-25T05:00:00.000Z');
});

test('runs after the gap when the wall time does not exist', () => {
  const time = { hour: 2, minute: 30 };
  expect(next('2026-03-28T12:00:00.000Z', time)).toBe('2026-03-29T01:00:00.000Z');
  expect(next('2026-03-29T01:00:00.000Z', time)).toBe('2026-03-30T00:30:00.000Z');
});

test('runs once at the first occurrence of a repeated wall time', () => {
  const time = { hour: 2, minute: 30 };
  expect(next('2026-10-24T12:00:00.000Z', time)).toBe('2026-10-25T00:30:00.000Z');
  expect(next('2026-10-25T00:30:00.000Z', time)).toBe('2026-10-26T01:30:00.000Z');
  expect(next('2026-10-25T01:00:00.000Z', time)).toBe('2026-10-26T01:30:00.000Z');
});

test('rolls over month and year ends', () => {
  expect(next('2026-01-31T20:00:00.000Z', six)).toBe('2026-02-01T05:00:00.000Z');
  expect(next('2026-12-31T20:00:00.000Z', six)).toBe('2027-01-01T05:00:00.000Z');
  expect(next('2026-12-31T23:30:00.000Z', { hour: 0, minute: 15 })).toBe('2027-01-01T23:15:00.000Z');
});

test('handles midnight and late times near the local day boundary', () => {
  expect(next('2026-07-14T21:59:00.000Z', { hour: 0, minute: 0 })).toBe('2026-07-14T22:00:00.000Z');
  expect(next('2026-07-14T22:00:00.000Z', { hour: 23, minute: 59 })).toBe('2026-07-15T21:59:00.000Z');
});

test('leaves its input unchanged', () => {
  const now = new Date('2026-01-15T04:00:00.000Z');
  nextRunAt(now, six);
  expect(now.toISOString()).toBe('2026-01-15T04:00:00.000Z');
});
