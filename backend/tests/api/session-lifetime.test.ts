import { describe, expect, test } from 'bun:test';
import { isSessionLive, sessionExpiry, sessionLifetime } from '../../src/auth/session-lifetime';

const day = 86_400_000;
const start = new Date('2026-12-01T00:00:00.000Z');

function at(ms: number): Date {
  return new Date(start.getTime() + ms);
}

describe('sessionLifetime', () => {
  test('holds the exact values', () => {
    expect(sessionLifetime).toEqual({ idleMs: 7 * day, absoluteMs: 30 * day, touchEveryMs: 60_000 });
  });
});

describe('isSessionLive', () => {
  test('live up to idle 7 days, dead at 7 days and 1 ms', () => {
    expect(isSessionLive({ createdAt: start, lastSeenAt: start }, at(7 * day))).toBe(true);
    expect(isSessionLive({ createdAt: start, lastSeenAt: start }, at(7 * day + 1))).toBe(false);
  });

  test('live up to absolute 30 days, dead at 30 days and 1 ms even when recently seen', () => {
    expect(isSessionLive({ createdAt: start, lastSeenAt: at(30 * day) }, at(30 * day))).toBe(true);
    expect(isSessionLive({ createdAt: start, lastSeenAt: at(30 * day) }, at(30 * day + 1))).toBe(false);
  });
});

describe('sessionExpiry', () => {
  test('is the idle limit while it comes first', () => {
    expect(sessionExpiry({ createdAt: start, lastSeenAt: at(day) })).toEqual(at(8 * day));
  });

  test('is the absolute limit once it comes first', () => {
    expect(sessionExpiry({ createdAt: start, lastSeenAt: at(25 * day) })).toEqual(at(30 * day));
  });
});
