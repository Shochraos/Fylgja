import { describe, expect, test } from 'bun:test';
import { databaseWait, retryUntilReady, type WaitClock } from '../../src/live-check/database-wait';

function fakeClock() {
  const state = { now: 0, sleeps: [] as number[] };
  const clock: WaitClock = {
    now: () => state.now,
    sleep: async (ms) => {
      state.sleeps.push(ms);
      state.now += ms;
    },
  };
  return { state, clock };
}

function attempts(readyOn: number | undefined, takesMs = 0, state?: { now: number }) {
  const calls = { count: 0 };
  const attempt = async () => {
    calls.count += 1;
    if (state) state.now += takesMs;
    return calls.count === readyOn ? 'ready' : undefined;
  };
  return { calls, attempt };
}

describe('retryUntilReady', () => {
  test('waits 30 seconds, one second apart', () => {
    expect(databaseWait).toEqual({ timeoutMs: 30_000, intervalMs: 1_000 });
  });

  test('returns the first value without waiting', async () => {
    const { state, clock } = fakeClock();
    const { calls, attempt } = attempts(1);
    let failures = 0;
    const value = await retryUntilReady(attempt, clock, () => {
      failures += 1;
    });
    expect(value).toBe('ready');
    expect(calls.count).toBe(1);
    expect(failures).toBe(0);
    expect(state.sleeps).toEqual([]);
  });

  test('retries until the third attempt and reports the wait once', async () => {
    const { state, clock } = fakeClock();
    const { calls, attempt } = attempts(3);
    let failures = 0;
    const value = await retryUntilReady(attempt, clock, () => {
      failures += 1;
    });
    expect(value).toBe('ready');
    expect(calls.count).toBe(3);
    expect(failures).toBe(1);
    expect(state.sleeps).toEqual([1000, 1000]);
  });

  test('gives up after 30 seconds', async () => {
    const { state, clock } = fakeClock();
    const { calls, attempt } = attempts(undefined);
    let failures = 0;
    const value = await retryUntilReady(attempt, clock, () => {
      failures += 1;
    });
    expect(value).toBeUndefined();
    expect(calls.count).toBe(31);
    expect(state.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(30_000);
    expect(failures).toBe(1);
  });

  test('shortens the last sleep so slow attempts never start after the deadline', async () => {
    const { state, clock } = fakeClock();
    const { calls, attempt } = attempts(undefined, 700, state);
    let failures = 0;
    const value = await retryUntilReady(attempt, clock, () => {
      failures += 1;
    });
    expect(value).toBeUndefined();
    expect(calls.count).toBe(19);
    expect(state.sleeps).toEqual([...Array.from({ length: 17 }, () => 1000), 400]);
    expect(state.now).toBe(30_700);
    expect(failures).toBe(1);
  });

  test('stops before the next attempt once a stop is requested', async () => {
    const { state, clock } = fakeClock();
    const { calls, attempt } = attempts(undefined);
    let failures = 0;
    const value = await retryUntilReady(
      attempt,
      clock,
      () => {
        failures += 1;
      },
      () => calls.count >= 3,
    );
    expect(value).toBeUndefined();
    expect(calls.count).toBe(3);
    expect(state.sleeps).toEqual([1000, 1000]);
    expect(failures).toBe(1);
  });

  test('makes no attempt when a stop is already requested', async () => {
    const { state, clock } = fakeClock();
    const { calls, attempt } = attempts(1);
    const value = await retryUntilReady(
      attempt,
      clock,
      () => {},
      () => true,
    );
    expect(value).toBeUndefined();
    expect(calls.count).toBe(0);
    expect(state.sleeps).toEqual([]);
  });
});
