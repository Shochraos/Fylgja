import { expect, test } from 'bun:test';
import { ingWebSignInRule } from '../src/banking/fints/ing-web-sign-in';
import { type WebSignInStatus, webSignIn, webSignInStatuses } from '../src/banking/web-sign-in';

const day = 86_400_000;
const rule = { intervalDays: 90, warnDays: 7 };
const confirmedAt = new Date('2026-01-10T08:15:00.000Z');
const dueAt = new Date(confirmedAt.getTime() + 90 * day);

test('lists the status values in order', () => {
  expect(webSignInStatuses).toEqual(['unknown', 'ok', 'dueSoon', 'overdue']);
});

test('ING rule is 90 days with a 7 day warning and cannot change', () => {
  expect(ingWebSignInRule).toEqual({ intervalDays: 90, warnDays: 7 });
  expect(Object.isFrozen(ingWebSignInRule)).toBe(true);
});

test('reports unknown without a confirmation', () => {
  expect(webSignIn(null, rule, new Date('2026-05-01T00:00:00.000Z'))).toEqual({ confirmedAt: null, dueAt: null, status: 'unknown' });
});

test('computes the due date as the interval in exact UTC milliseconds', () => {
  expect(webSignIn(confirmedAt, rule, confirmedAt).dueAt).toEqual(new Date('2026-04-10T08:15:00.000Z'));
});

test('derives the status from the due date and warning lead', () => {
  const cases: [number, WebSignInStatus][] = [
    [confirmedAt.getTime(), 'ok'],
    [dueAt.getTime() - 7 * day - 1, 'ok'],
    [dueAt.getTime() - 7 * day, 'dueSoon'],
    [dueAt.getTime() - 1, 'dueSoon'],
    [dueAt.getTime(), 'overdue'],
    [dueAt.getTime() + 30 * day, 'overdue'],
  ];
  for (const [now, status] of cases) {
    expect(webSignIn(confirmedAt, rule, new Date(now))).toEqual({ confirmedAt, dueAt, status });
  }
});

test('uses the rule it is given', () => {
  const short = { intervalDays: 10, warnDays: 2 };
  const result = webSignIn(confirmedAt, short, new Date(confirmedAt.getTime() + 8 * day));
  expect(result.dueAt).toEqual(new Date(confirmedAt.getTime() + 10 * day));
  expect(result.status).toBe('dueSoon');
});

test('returns fresh dates and leaves its inputs unchanged', () => {
  const input = new Date(confirmedAt.getTime());
  const now = new Date(dueAt.getTime());
  const result = webSignIn(input, rule, now);
  expect(result.confirmedAt).not.toBe(input);
  expect(result.confirmedAt).toEqual(confirmedAt);
  result.confirmedAt?.setTime(0);
  result.dueAt?.setTime(0);
  expect(input.getTime()).toBe(confirmedAt.getTime());
  expect(now.getTime()).toBe(dueAt.getTime());
  expect(webSignIn(input, rule, now)).toEqual({ confirmedAt, dueAt, status: 'overdue' });
});
