import { describe, expect, test } from 'bun:test';
import { SignInThrottle } from '../../src/auth/sign-in-throttle';

const minute = 60_000;

function throttleAt(start = 1_000_000): { throttle: SignInThrottle; advance: (ms: number) => void } {
  let now = start;
  return {
    throttle: new SignInThrottle(() => now),
    advance: (ms) => {
      now += ms;
    },
  };
}

function fail(throttle: SignInThrottle, times: number, username = 'alice', ip = '192.0.2.1'): void {
  for (let attempt = 0; attempt < times; attempt += 1) throttle.recordFailure(username, ip);
}

describe('SignInThrottle', () => {
  test('allows four failures and blocks after the fifth for the same pair', () => {
    const { throttle } = throttleAt();
    fail(throttle, 4);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
    fail(throttle, 1);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(true);
  });

  test('does not block a different IP or a different username', () => {
    const { throttle } = throttleAt();
    fail(throttle, 5);
    expect(throttle.isBlocked('alice', '192.0.2.2')).toBe(false);
    expect(throttle.isBlocked('bob', '192.0.2.1')).toBe(false);
  });

  test('lifts the block once 15 minutes pass on the injected clock', () => {
    const { throttle, advance } = throttleAt();
    fail(throttle, 5);
    advance(15 * minute - 1);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(true);
    advance(1);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
  });

  test('slides the window: only failures inside the last 15 minutes count', () => {
    const { throttle, advance } = throttleAt();
    fail(throttle, 3);
    advance(10 * minute);
    fail(throttle, 2);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(true);
    advance(5 * minute);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
    fail(throttle, 2);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
    fail(throttle, 1);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(true);
  });

  test('success clears the key', () => {
    const { throttle } = throttleAt();
    fail(throttle, 4);
    throttle.recordSuccess('alice', '192.0.2.1');
    fail(throttle, 4);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
  });

  test('the sweep drops idle keys', () => {
    const { throttle, advance } = throttleAt();
    fail(throttle, 3, 'alice');
    fail(throttle, 2, 'carol');
    expect(throttle.size).toBe(2);
    advance(15 * minute);
    fail(throttle, 1, 'bob');
    expect(throttle.size).toBe(1);
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
  });

  test('honours a custom limit and window', () => {
    let now = 0;
    const throttle = new SignInThrottle(() => now, 2, 1_000);
    throttle.recordFailure('alice', '192.0.2.1');
    throttle.recordFailure('alice', '192.0.2.1');
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(true);
    now = 1_000;
    expect(throttle.isBlocked('alice', '192.0.2.1')).toBe(false);
  });
});
