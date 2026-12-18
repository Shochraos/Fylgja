import { expect, test } from 'bun:test';
import { retryUntilReady, type WaitClock } from '../../src/storage/database-wait';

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

function failingAttempts(takesMs = 0, state?: { now: number }) {
  const calls = { count: 0 };
  const attempt = async () => {
    calls.count += 1;
    if (state) state.now += takesMs;
    return undefined;
  };
  return { calls, attempt };
}

test('shortens the last sleep so slow attempts never start after the 30-second deadline', async () => {
  const { state, clock } = fakeClock();
  const { calls, attempt } = failingAttempts(700, state);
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

test('a database that appears during the wait is used, after one wait message', async () => {
  const { state, clock } = fakeClock();
  let calls = 0;
  let failures = 0;
  const value = await retryUntilReady(
    async () => {
      calls += 1;
      return calls < 3 ? undefined : 'ready';
    },
    clock,
    () => {
      failures += 1;
    },
  );
  expect(value).toBe('ready');
  expect(calls).toBe(3);
  expect(state.sleeps).toEqual([1000, 1000]);
  expect(failures).toBe(1);
});

test('a stop request ends the wait before the next attempt, or before the first one', async () => {
  const stopped = fakeClock();
  const later = failingAttempts();
  let failures = 0;
  const value = await retryUntilReady(
    later.attempt,
    stopped.clock,
    () => {
      failures += 1;
    },
    () => later.calls.count >= 3,
  );
  expect(value).toBeUndefined();
  expect(later.calls.count).toBe(3);
  expect(stopped.state.sleeps).toEqual([1000, 1000]);
  expect(failures).toBe(1);

  const early = fakeClock();
  const none = failingAttempts();
  expect(
    await retryUntilReady(
      none.attempt,
      early.clock,
      () => {},
      () => true,
    ),
  ).toBeUndefined();
  expect(none.calls.count).toBe(0);
  expect(early.state.sleeps).toEqual([]);
});
