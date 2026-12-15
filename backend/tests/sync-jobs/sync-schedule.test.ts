import { describe, expect, test } from 'bun:test';
import type { ScheduledLogin } from '../../src/storage/postgres-scheduled-logins';
import type { StartResult } from '../../src/sync-jobs/login-runner';
import { atSix, dayMs, fakeRunner, fakeTimer, fixedLogins, gate, login, minuteMs, scheduler, until } from '../fixtures/scheduled-sync';

function recordingRunner(clock: () => Date) {
  const starts: string[] = [];
  return {
    starts,
    runner: {
      start(loginId: string): StartResult {
        starts.push(`${loginId}@${clock().toISOString()}`);
        return 'started';
      },
      finished: (): Promise<void> | undefined => undefined,
    },
  };
}

async function startsOverDay(logins: readonly ScheduledLogin[], from: string, to: string): Promise<string[]> {
  let now = () => new Date(from);
  const bank = recordingRunner(() => now());
  const { sync, clock, tickAt } = scheduler({ runner: bank.runner, logins: fixedLogins(logins).logins, start: from });
  now = clock.clock;
  const end = new Date(to).getTime();
  for (let at = new Date(from).getTime() + minuteMs; at <= end; at += minuteMs) {
    await tickAt(at);
    await sync.drained();
  }
  await sync.stop();
  return bank.starts;
}

describe('scheduled sync timer', () => {
  test('start arms the first tick at the next minute boundary', async () => {
    const timer = fakeTimer();
    const { sync, clock } = scheduler({
      runner: fakeRunner().runner,
      logins: fixedLogins([]).logins,
      start: '2026-03-10T04:59:30.000Z',
      timer: timer.timer,
    });
    sync.start();
    expect(timer.armed.map((entry) => entry.ms)).toEqual([30_000]);
    clock.set(atSix);
    timer.fire();
    await until(() => timer.armed.length === 2);
    expect(timer.pending().map((entry) => entry.ms)).toEqual([minuteMs]);
    await sync.stop();
  });

  test('a timer tick starts a login that is due and arms the next tick', async () => {
    const timer = fakeTimer();
    const bank = fakeRunner();
    const { sync, clock, logs } = scheduler({ runner: bank.runner, logins: fixedLogins([login('login-a')]).logins, timer: timer.timer });
    clock.set(atSix);
    timer.fire();
    await until(() => bank.starts.length === 1);
    await until(() => timer.armed.length === 2);
    bank.release('login-a');
    expect(await sync.drained()).toEqual({ started: 1, skipped: 0 });
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.']);
    await sync.stop();
  });
});

describe('scheduled sync per login', () => {
  test('a login runs at its own time and not at another minute', async () => {
    const bank = fakeRunner();
    const logins = fixedLogins([login('at-six'), login('at-five-past', { syncTime: { hour: 6, minute: 5 } })]);
    const { sync, tickAt } = scheduler({ runner: bank.runner, logins: logins.logins });
    await tickAt('2026-03-10T05:00:00.000Z');
    await until(() => bank.starts.length === 1);
    bank.release('at-six');
    await sync.drained();
    for (const minute of ['01', '02', '03', '04']) await tickAt(`2026-03-10T05:${minute}:00.000Z`);
    expect(bank.starts).toEqual(['at-six:sync']);
    await tickAt('2026-03-10T05:05:00.000Z');
    await until(() => bank.starts.length === 2);
    bank.release('at-five-past');
    await sync.drained();
    expect(bank.starts).toEqual(['at-six:sync', 'at-five-past:sync']);
  });

  test('logins due in the same minute start one after another', async () => {
    const bank = fakeRunner();
    const { sync, logs, tickAt } = scheduler({ runner: bank.runner, logins: fixedLogins([login('login-a'), login('login-b')]).logins });
    await tickAt(atSix);
    await until(() => bank.starts.length === 1);
    await Bun.sleep(5);
    expect(bank.starts).toEqual(['login-a:sync']);
    bank.release('login-a');
    await until(() => bank.starts.length === 2);
    bank.release('login-b');
    expect(await sync.drained()).toEqual({ started: 2, skipped: 0 });
    expect(logs).toEqual(['Scheduled sync: 2 started, 0 skipped.']);
  });

  test('a queued login switched off is not started, one moved to a later time runs once then, one moved to a passed time runs at its turn', async () => {
    const bank = fakeRunner();
    let offered = [login('login-a'), login('login-b'), login('login-c'), login('login-d')];
    const { sync, logs, tickAt } = scheduler({ runner: bank.runner, logins: { candidates: async () => offered } });
    await tickAt(atSix);
    await until(() => bank.starts.length === 1);
    await tickAt('2026-03-10T05:30:00.000Z');
    offered = [
      login('login-a'),
      login('login-c', { syncTime: { hour: 7, minute: 0 } }),
      login('login-d', { syncTime: { hour: 6, minute: 10 } }),
    ];
    bank.release('login-a');
    await until(() => bank.starts.length === 2);
    bank.release('login-d');
    expect(await sync.drained()).toEqual({ started: 2, skipped: 0 });
    expect(bank.starts).toEqual(['login-a:sync', 'login-d:sync']);
    expect(logs).toEqual(['Scheduled sync: 2 started, 0 skipped.']);
    await tickAt('2026-03-10T06:00:00.000Z');
    await until(() => bank.starts.length === 3);
    bank.release('login-c');
    await sync.drained();
    for (const minute of ['01', '02']) await tickAt(`2026-03-10T06:${minute}:00.000Z`);
    expect(bank.starts).toEqual(['login-a:sync', 'login-d:sync', 'login-c:sync']);
  });

  test('a queued login whose time changes to a minute that passes while it waits starts once after the running job', async () => {
    const bank = fakeRunner();
    let offered = [login('login-b'), login('login-a')];
    const { sync, tickAt } = scheduler({ runner: bank.runner, logins: { candidates: async () => offered } });
    await tickAt(atSix);
    await until(() => bank.starts.length === 1);
    offered = [login('login-b'), login('login-a', { syncTime: { hour: 6, minute: 5 } })];
    for (const minute of ['01', '02', '03', '04', '05']) await tickAt(`2026-03-10T05:${minute}:00.000Z`);
    expect(bank.starts).toEqual(['login-b:sync']);
    bank.release('login-b');
    await until(() => bank.starts.length === 2);
    bank.release('login-a');
    expect(await sync.drained()).toEqual({ started: 2, skipped: 0 });
    for (const minute of ['06', '07']) await tickAt(`2026-03-10T05:${minute}:00.000Z`);
    expect(bank.starts).toEqual(['login-b:sync', 'login-a:sync']);
  });

  test('a late tick catches up the minutes it missed but the first tick does not reach back before start', async () => {
    const bank = fakeRunner();
    const logins = fixedLogins([login('at-six'), login('at-three-past', { syncTime: { hour: 6, minute: 3 } })]);
    const { sync, tickAt } = scheduler({ runner: bank.runner, logins: logins.logins, start: '2026-03-10T05:01:00.000Z' });
    await tickAt('2026-03-10T05:02:00.000Z');
    expect(bank.starts).toEqual([]);
    await tickAt('2026-03-10T05:10:00.000Z');
    await until(() => bank.starts.length === 1);
    bank.release('at-three-past');
    await sync.drained();
    expect(bank.starts).toEqual(['at-three-past:sync']);
  });

  test('a failed read logs Scheduled sync failed once and the next good tick runs the logins that fell due meanwhile', async () => {
    const bank = fakeRunner();
    let failing = true;
    const logins = {
      candidates: async () => {
        if (failing) throw new Error('database gone');
        return [login('login-a')];
      },
    };
    const { sync, logs, tickAt } = scheduler({ runner: bank.runner, logins, start: '2026-03-10T04:58:00.000Z' });
    for (const minute of ['04:59', '05:00', '05:01']) await tickAt(`2026-03-10T${minute}:00.000Z`);
    expect(logs).toEqual(['Scheduled sync failed.']);
    expect(bank.starts).toEqual([]);
    failing = false;
    await tickAt('2026-03-10T05:02:00.000Z');
    await until(() => bank.starts.length === 1);
    bank.release('login-a');
    expect(await sync.drained()).toEqual({ started: 1, skipped: 0 });
    for (const at of ['2026-03-10T05:03:00.000Z', '2026-03-10T11:00:00.000Z', '2026-03-11T04:59:00.000Z']) await tickAt(at);
    expect(bank.starts).toEqual(['login-a:sync']);
    failing = true;
    await tickAt('2026-03-11T05:00:00.000Z');
    expect(logs).toEqual(['Scheduled sync failed.', 'Scheduled sync: 1 started, 0 skipped.', 'Scheduled sync failed.']);
  });

  test('catch-up reaches back at most 24 hours', async () => {
    const bank = fakeRunner();
    let failing = false;
    const logins = {
      candidates: async () => {
        if (failing) throw new Error('database gone');
        return [login('login-a', { webSignInConfirmedAt: null })];
      },
    };
    const { sync, tickAt } = scheduler({ runner: bank.runner, logins, start: '2026-10-24T03:59:00.000Z' });
    failing = true;
    await tickAt('2026-10-24T04:00:00.000Z');
    failing = false;
    await tickAt('2026-10-25T04:30:00.000Z');
    expect(bank.starts).toEqual([]);
    await tickAt('2026-10-25T05:00:00.000Z');
    await until(() => bank.starts.length === 1);
    bank.release('login-a');
    await sync.drained();
    expect(bank.starts).toEqual(['login-a:sync']);
  });

  test('a tick that starts while another tick still reads waits for it and queues no login twice', async () => {
    const bank = fakeRunner();
    const firstRead = gate();
    let reads = 0;
    const logins = {
      candidates: async () => {
        reads += 1;
        if (reads === 1) await firstRead.promise;
        return [login('login-a')];
      },
    };
    const { sync, clock } = scheduler({ runner: bank.runner, logins });
    clock.set(atSix);
    const first = sync.tick();
    clock.set('2026-03-10T05:01:00.000Z');
    const second = sync.tick();
    await Bun.sleep(5);
    expect(bank.starts).toEqual([]);
    firstRead.open();
    await Promise.all([first, second]);
    await until(() => bank.starts.length === 1);
    bank.release('login-a');
    expect(await sync.drained()).toEqual({ started: 1, skipped: 0 });
    expect(bank.starts).toEqual(['login-a:sync']);
  });
});

describe('scheduled sync across daylight saving', () => {
  const halfPastTwo = login('half-past-two', { syncTime: { hour: 2, minute: 30 }, webSignInConfirmedAt: null });
  const six = login('six', { webSignInConfirmedAt: null });

  test('the spring-forward day runs a 02:30 login at 03:00 and the autumn day runs it once', async () => {
    expect(await startsOverDay([halfPastTwo], '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z')).toEqual([
      'half-past-two@2026-03-29T01:00:00.000Z',
    ]);
    expect(await startsOverDay([halfPastTwo], '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z')).toEqual([
      'half-past-two@2026-10-25T00:30:00.000Z',
    ]);
  });

  test('a 06:00 login runs exactly once on each of those days', async () => {
    expect(await startsOverDay([six], '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z')).toEqual(['six@2026-03-29T04:00:00.000Z']);
    expect(await startsOverDay([six], '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z')).toEqual(['six@2026-10-25T05:00:00.000Z']);
  });
});

describe('scheduled sync worker', () => {
  test('the worker logs one counts line when its queue drains', async () => {
    const now = new Date(atSix).getTime();
    const overdueAt = new Date(now - 90 * dayMs);
    const bank = fakeRunner();
    const logins = fixedLogins([login('overdue', { webSignInConfirmedAt: overdueAt }), login('login-a')]);
    const { sync, logs, tickAt } = scheduler({ runner: bank.runner, logins: logins.logins });
    await tickAt('2026-03-10T04:59:30.000Z');
    expect(logs).toEqual([]);
    await tickAt(atSix);
    await until(() => bank.starts.length === 1);
    bank.release('login-a');
    expect(await sync.drained()).toEqual({ started: 1, skipped: 1 });
    expect(logs).toEqual(['Scheduled sync: 1 started, 1 skipped.']);
    await tickAt('2026-03-10T05:01:00.000Z');
    expect(logs).toEqual(['Scheduled sync: 1 started, 1 skipped.']);
  });

  test('stop cancels the tick, ends the worker and starts nothing afterwards', async () => {
    const timer = fakeTimer();
    const bank = fakeRunner();
    const stored = fixedLogins([login('login-a'), login('login-b')]);
    const { sync, logs, tickAt } = scheduler({ runner: bank.runner, logins: stored.logins, timer: timer.timer });
    await tickAt(atSix);
    await until(() => bank.starts.length === 1);
    await sync.stop();
    expect(timer.pending()).toHaveLength(0);
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.']);
    const reads = stored.reads();
    bank.release('login-a');
    await tickAt('2026-03-11T05:00:00.000Z');
    timer.armed[0]?.callback();
    sync.start();
    await Bun.sleep(5);
    expect(bank.starts).toEqual(['login-a:sync']);
    expect(stored.reads()).toBe(reads);
    expect(timer.armed).toHaveLength(1);
  });
});
