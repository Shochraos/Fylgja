import { describe, expect, test } from 'bun:test';
import type { StartResult } from '../../src/sync-jobs/login-runner';
import {
  dailyAtSix,
  dayMs,
  fakeClock,
  fakeRunner,
  fakeTimer,
  fixedLogins,
  login,
  minuteMs,
  scheduler,
  sixAm,
  until,
} from '../fixtures/scheduled-sync';

describe('scheduled sync timer', () => {
  test('start arms the timer once for the next 06:00 Berlin time', () => {
    const timer = fakeTimer();
    const { sync } = scheduler({
      runner: fakeRunner().runner,
      logins: fixedLogins([]).logins,
      clock: () => new Date('2026-03-10T10:00:00.000Z'),
      timer: timer.timer,
    });
    sync.start();
    sync.start();
    expect(timer.armed.map((entry) => entry.ms)).toEqual([19 * 3_600_000]);
  });

  test('start before 06:00 arms for the same morning', () => {
    const timer = fakeTimer();
    const { sync } = scheduler({
      runner: fakeRunner().runner,
      logins: fixedLogins([]).logins,
      clock: () => new Date('2026-07-10T03:30:00.000Z'),
      timer: timer.timer,
    });
    sync.start();
    expect(timer.armed.map((entry) => entry.ms)).toEqual([30 * 60_000]);
  });

  test('the timer runs a pass, writes the log line and re-arms for the next day', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const bank = fakeRunner();
    const stored = fixedLogins([login('login-a')]);
    const { sync, logs } = scheduler({ runner: bank.runner, logins: stored.logins, clock: clock.clock, timer: timer.timer });
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => bank.starts.length === 1);
    expect(timer.pending()).toHaveLength(0);
    clock.set('2026-03-11T05:20:00.000Z');
    bank.release('login-a');
    await until(() => logs.length === 1);
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.']);
    await until(() => timer.armed.length === 2);
    expect(timer.armed[1]?.ms).toBe(dayMs - 20 * 60_000);
    expect(timer.pending()).toHaveLength(1);
  });

  test('a timer that fires a moment early still re-arms for the next day', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const { sync, logs } = scheduler({
      runner: fakeRunner().runner,
      logins: fixedLogins([]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    sync.start();
    clock.set('2026-03-11T04:59:59.990Z');
    timer.fire();
    await until(() => timer.armed.length === 2);
    expect(logs).toEqual(['Scheduled sync: 0 started, 0 skipped.']);
    expect(timer.armed[1]?.ms).toBe(dayMs + 10);
  });

  test('a failing candidate read ends the pass with zero counts, writes the failure line and re-arms', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const bank = fakeRunner();
    const { sync, logs } = scheduler({
      runner: bank.runner,
      logins: {
        candidates: async () => {
          throw new Error('database gone');
        },
      },
      clock: clock.clock,
      timer: timer.timer,
    });
    expect(await sync.runPass()).toEqual({ started: 0, skipped: 0 });
    expect(logs).toEqual(['Scheduled sync failed.']);
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => timer.armed.length === 2);
    expect(logs).toEqual(['Scheduled sync failed.', 'Scheduled sync failed.']);
    expect(timer.armed[1]?.ms).toBe(dayMs);
    expect(bank.starts).toEqual([]);
  });

  test('a runner that throws still writes one log line and the timer re-arms', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const runner = {
      start(): StartResult {
        throw new Error('runner broken');
      },
      finished: (): Promise<void> | undefined => undefined,
    };
    const { sync, logs } = scheduler({
      runner,
      logins: fixedLogins([login('login-a'), login('login-b')]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    await expect(sync.runPass()).rejects.toThrow('runner broken');
    expect(logs).toEqual(['Scheduled sync: 0 started, 0 skipped.']);
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => timer.armed.length === 2);
    expect(logs).toEqual(['Scheduled sync: 0 started, 0 skipped.', 'Scheduled sync: 0 started, 0 skipped.']);
    expect(timer.armed[1]?.ms).toBe(dayMs);
    expect(timer.pending()).toHaveLength(1);
  });

  test('a job wait that fails still writes one log line and the timer re-arms', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const starts: string[] = [];
    const runner = {
      start(loginId: string): StartResult {
        starts.push(loginId);
        return 'started';
      },
      finished: (): Promise<void> | undefined => Promise.reject(new Error('job wait broken')),
    };
    const { sync, logs } = scheduler({
      runner,
      logins: fixedLogins([login('login-a'), login('login-b')]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => timer.armed.length === 2);
    expect(starts).toEqual(['login-a']);
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.']);
    expect(timer.armed[1]?.ms).toBe(dayMs);
    expect(timer.pending()).toHaveLength(1);
  });

  test('a timer that fires during a pass started by hand joins it, logs once and re-arms once', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const bank = fakeRunner();
    const stored = fixedLogins([login('login-a')]);
    const { sync, logs } = scheduler({ runner: bank.runner, logins: stored.logins, clock: clock.clock, timer: timer.timer });
    sync.start();
    clock.set('2026-03-11T04:59:00.000Z');
    const pass = sync.runPass();
    await until(() => bank.starts.length === 1);
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await Bun.sleep(5);
    expect(timer.armed).toHaveLength(1);
    clock.set('2026-03-11T05:10:00.000Z');
    bank.release('login-a');
    expect(await pass).toEqual({ started: 1, skipped: 0 });
    await until(() => timer.armed.length === 2);
    await Bun.sleep(5);
    expect(timer.armed).toHaveLength(2);
    expect(timer.armed[1]?.ms).toBe(dayMs - 10 * 60_000);
    expect(timer.pending()).toHaveLength(1);
    expect(bank.starts).toEqual(['login-a:sync']);
    expect(stored.reads()).toBe(1);
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.']);
  });

  test('stop cancels the armed timer and a later start arms nothing', async () => {
    const timer = fakeTimer();
    const { sync } = scheduler({ runner: fakeRunner().runner, logins: fixedLogins([]).logins, timer: timer.timer });
    sync.start();
    expect(timer.pending()).toHaveLength(1);
    await sync.stop();
    expect(timer.pending()).toHaveLength(0);
    sync.start();
    expect(timer.armed).toHaveLength(1);
  });
});

describe('scheduled sync settings', () => {
  test('a disabled schedule arms nothing at start and arms once enabled', () => {
    const timer = fakeTimer();
    const { sync } = scheduler({
      runner: fakeRunner().runner,
      logins: fixedLogins([]).logins,
      clock: () => new Date('2026-03-10T10:00:00.000Z'),
      timer: timer.timer,
      sync: { enabled: false, time: sixAm },
    });
    sync.start();
    expect(timer.armed).toEqual([]);
    sync.apply(dailyAtSix);
    expect(timer.pending().map((entry) => entry.ms)).toEqual([19 * 3_600_000]);
  });

  test('apply to an earlier time later today runs today', () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T02:00:00.000Z');
    const { sync } = scheduler({ runner: fakeRunner().runner, logins: fixedLogins([]).logins, clock: clock.clock, timer: timer.timer });
    sync.start();
    expect(timer.armed.map((entry) => entry.ms)).toEqual([3 * 3_600_000]);
    clock.set('2026-03-10T03:00:00.000Z');
    sync.apply({ enabled: true, time: { hour: 5, minute: 0 } });
    expect(timer.armed[0]?.cancelled).toBe(true);
    expect(timer.pending().map((entry) => entry.ms)).toEqual([3_600_000]);
  });

  test('after the pass at 06:00, apply 07:00 at 06:30 arms for 07:00 today', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const { sync, logs } = scheduler({
      runner: fakeRunner().runner,
      logins: fixedLogins([]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => timer.armed.length === 2);
    expect(logs).toEqual(['Scheduled sync: 0 started, 0 skipped.']);
    clock.set('2026-03-11T05:30:00.000Z');
    sync.apply({ enabled: true, time: { hour: 7, minute: 0 } });
    expect(timer.pending().map((entry) => entry.ms)).toEqual([30 * minuteMs]);
  });

  test('apply with enabled false cancels the armed timer', () => {
    const timer = fakeTimer();
    const { sync } = scheduler({ runner: fakeRunner().runner, logins: fixedLogins([]).logins, timer: timer.timer });
    sync.start();
    sync.apply({ enabled: false, time: sixAm });
    expect(timer.armed).toHaveLength(1);
    expect(timer.pending()).toEqual([]);
  });

  test('apply before start only stores the settings', () => {
    const timer = fakeTimer();
    const { sync } = scheduler({ runner: fakeRunner().runner, logins: fixedLogins([]).logins, timer: timer.timer });
    sync.apply({ enabled: true, time: { hour: 12, minute: 0 } });
    expect(timer.armed).toEqual([]);
    sync.start();
    expect(timer.armed.map((entry) => entry.ms)).toEqual([60 * minuteMs]);
  });

  test('apply after stop arms nothing', async () => {
    const timer = fakeTimer();
    const { sync } = scheduler({ runner: fakeRunner().runner, logins: fixedLogins([]).logins, timer: timer.timer });
    sync.start();
    await sync.stop();
    sync.apply({ enabled: true, time: { hour: 12, minute: 0 } });
    expect(timer.armed).toHaveLength(1);
    expect(timer.pending()).toEqual([]);
  });

  test('apply during a running pass leaves exactly one timer, at the new time, after the pass', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const bank = fakeRunner();
    const { sync, logs } = scheduler({
      runner: bank.runner,
      logins: fixedLogins([login('login-a')]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => bank.starts.length === 1);
    clock.set('2026-03-11T05:10:00.000Z');
    sync.apply({ enabled: true, time: { hour: 7, minute: 0 } });
    expect(timer.pending().map((entry) => entry.ms)).toEqual([50 * minuteMs]);
    bank.release('login-a');
    await until(() => logs.length === 1);
    await Bun.sleep(5);
    expect(timer.armed).toHaveLength(2);
    expect(timer.pending().map((entry) => entry.ms)).toEqual([50 * minuteMs]);
  });

  test('a disable during a running pass leaves no timer after the pass', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const bank = fakeRunner();
    const { sync, logs } = scheduler({
      runner: bank.runner,
      logins: fixedLogins([login('login-a')]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => bank.starts.length === 1);
    sync.apply({ enabled: false, time: sixAm });
    bank.release('login-a');
    await until(() => logs.length === 1);
    await Bun.sleep(5);
    expect(timer.armed).toHaveLength(1);
    expect(timer.pending()).toEqual([]);
  });
});
