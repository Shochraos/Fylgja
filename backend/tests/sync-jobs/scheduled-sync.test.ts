import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import type { RunKind } from '../../src/banking/run-kind';
import { syncWindow } from '../../src/banking/sync-window';
import type { SyncSettings } from '../../src/config/app-config';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { PostgresScheduledLogins, type ScheduledLogin } from '../../src/storage/postgres-scheduled-logins';
import { runLoginJob } from '../../src/sync-jobs/login-job';
import { LoginRunner, type StartResult } from '../../src/sync-jobs/login-runner';
import { ScheduledSync } from '../../src/sync-jobs/scheduled-sync';
import { seedBareUser } from '../fixtures/held-data';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const sixAm = { hour: 6, minute: 0 };
const dailyAtSix = { enabled: true, time: sixAm };
const minuteMs = 60_000;
const dayMs = 86_400_000;
const otherBank = '12345678';

interface Gate {
  readonly promise: Promise<void>;
  readonly open: () => void;
}

function gate(): Gate {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

interface Armed {
  readonly callback: () => void;
  readonly ms: number;
  cancelled: boolean;
  fired: boolean;
}

function fakeTimer() {
  const armed: Armed[] = [];
  const pending = () => armed.filter((entry) => !entry.cancelled && !entry.fired);
  return {
    armed,
    pending,
    fire: () => {
      const [entry] = pending();
      if (entry === undefined) throw new Error('no timer armed');
      entry.fired = true;
      entry.callback();
    },
    timer: {
      set(callback: () => void, ms: number): () => void {
        const entry: Armed = { callback, ms, cancelled: false, fired: false };
        armed.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    },
  };
}

function fakeClock(start: string) {
  let now = new Date(start).getTime();
  return {
    clock: () => new Date(now),
    set: (at: string) => {
      now = new Date(at).getTime();
    },
  };
}

function fakeRunner(busy: readonly string[] = []) {
  const starts: string[] = [];
  const jobs = new Map<string, Gate>();
  return {
    starts,
    release: (loginId: string) => jobs.get(loginId)?.open(),
    runner: {
      start(loginId: string, kind: RunKind): StartResult {
        if (busy.includes(loginId) || jobs.has(loginId)) return 'runInProgress';
        starts.push(`${loginId}:${kind}`);
        jobs.set(loginId, gate());
        return 'started';
      },
      finished(loginId: string): Promise<void> | undefined {
        return jobs.get(loginId)?.promise;
      },
    },
  };
}

function login(id: string, overrides: Partial<ScheduledLogin> = {}): ScheduledLogin {
  return { id, bankCode: ingBankCode, webSignInConfirmedAt: new Date('2026-03-01T00:00:00.000Z'), ...overrides };
}

function fixedLogins(list: readonly ScheduledLogin[]) {
  let reads = 0;
  return {
    reads: () => reads,
    logins: {
      candidates: async () => {
        reads += 1;
        return list;
      },
    },
  };
}

async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await Bun.sleep(1);
  expect(condition()).toBe(true);
}

function scheduler(options: {
  readonly runner: ReturnType<typeof fakeRunner>['runner'];
  readonly logins: { candidates: () => Promise<readonly ScheduledLogin[]> };
  readonly clock?: () => Date;
  readonly timer?: ReturnType<typeof fakeTimer>['timer'];
  readonly sync?: SyncSettings;
}) {
  const logs: string[] = [];
  const timer = options.timer ?? fakeTimer().timer;
  const sync = new ScheduledSync({
    runner: options.runner,
    logins: options.logins,
    sync: options.sync ?? dailyAtSix,
    clock: options.clock ?? (() => new Date('2026-03-10T10:00:00.000Z')),
    timer,
    log: (line) => logs.push(line),
  });
  return { sync, logs };
}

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

describe('scheduled sync pass', () => {
  test('starts eligible logins one at a time, each after the previous job finished', async () => {
    const bank = fakeRunner();
    const { sync, logs } = scheduler({ runner: bank.runner, logins: fixedLogins([login('login-a'), login('login-b')]).logins });
    const pass = sync.runPass();
    await until(() => bank.starts.length === 1);
    await Bun.sleep(5);
    expect(bank.starts).toEqual(['login-a:sync']);
    bank.release('login-a');
    await until(() => bank.starts.length === 2);
    expect(bank.starts).toEqual(['login-a:sync', 'login-b:sync']);
    bank.release('login-b');
    expect(await pass).toEqual({ started: 2, skipped: 0 });
    expect(logs).toEqual(['Scheduled sync: 2 started, 0 skipped.']);
  });

  test('skips an ING login whose web sign-in is overdue and a login the runner reports busy', async () => {
    const now = new Date('2026-06-01T04:00:00.000Z');
    const overdueAt = new Date(now.getTime() - 90 * dayMs);
    const dueSoonAt = new Date(now.getTime() - 90 * dayMs + 1);
    const bank = fakeRunner(['busy']);
    const stored = fixedLogins([
      login('overdue', { webSignInConfirmedAt: overdueAt }),
      login('busy'),
      login('due-soon', { webSignInConfirmedAt: dueSoonAt }),
      login('unknown', { webSignInConfirmedAt: null }),
      login('other-bank', { bankCode: otherBank, webSignInConfirmedAt: overdueAt }),
    ]);
    const { sync, logs } = scheduler({ runner: bank.runner, logins: stored.logins, clock: () => now });
    const pass = sync.runPass();
    for (const id of ['due-soon', 'unknown', 'other-bank']) {
      await until(() => bank.starts.includes(`${id}:sync`));
      bank.release(id);
    }
    expect(await pass).toEqual({ started: 3, skipped: 2 });
    expect(bank.starts).toEqual(['due-soon:sync', 'unknown:sync', 'other-bank:sync']);
    expect(logs).toEqual(['Scheduled sync: 3 started, 2 skipped.']);
    expect(stored.reads()).toBe(1);
  });

  test('a second pass requested while one runs joins it and starts no login twice', async () => {
    const bank = fakeRunner();
    const stored = fixedLogins([login('login-a'), login('login-b')]);
    const { sync, logs } = scheduler({ runner: bank.runner, logins: stored.logins });
    const first = sync.runPass();
    await until(() => bank.starts.length === 1);
    const second = sync.runPass();
    bank.release('login-a');
    await until(() => bank.starts.length === 2);
    bank.release('login-b');
    expect(await first).toEqual({ started: 2, skipped: 0 });
    expect(await second).toEqual({ started: 2, skipped: 0 });
    expect(bank.starts).toEqual(['login-a:sync', 'login-b:sync']);
    expect(stored.reads()).toBe(1);
    expect(logs).toEqual(['Scheduled sync: 2 started, 0 skipped.']);
  });

  test('a pass requested after the previous one ended runs anew', async () => {
    const runner = {
      start: (): StartResult => 'started',
      finished: (): Promise<void> | undefined => undefined,
    };
    const stored = fixedLogins([login('login-a')]);
    const { sync, logs } = scheduler({ runner, logins: stored.logins });
    expect(await sync.runPass()).toEqual({ started: 1, skipped: 0 });
    expect(await sync.runPass()).toEqual({ started: 1, skipped: 0 });
    expect(stored.reads()).toBe(2);
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.', 'Scheduled sync: 1 started, 0 skipped.']);
  });

  test('a login whose job ended before the wait is not waited for', async () => {
    const starts: string[] = [];
    const runner = {
      start(loginId: string): StartResult {
        starts.push(loginId);
        return 'started';
      },
      finished: (): Promise<void> | undefined => undefined,
    };
    const { sync } = scheduler({ runner, logins: fixedLogins([login('login-a'), login('login-b')]).logins });
    expect(await sync.runPass()).toEqual({ started: 2, skipped: 0 });
    expect(starts).toEqual(['login-a', 'login-b']);
  });

  test('stop during a pass resolves while the job still runs and starts no further login', async () => {
    const timer = fakeTimer();
    const clock = fakeClock('2026-03-10T10:00:00.000Z');
    const bank = fakeRunner();
    const { sync, logs } = scheduler({
      runner: bank.runner,
      logins: fixedLogins([login('login-a'), login('login-b')]).logins,
      clock: clock.clock,
      timer: timer.timer,
    });
    sync.start();
    clock.set('2026-03-11T05:00:00.000Z');
    timer.fire();
    await until(() => bank.starts.length === 1);
    await sync.stop();
    expect(bank.starts).toEqual(['login-a:sync']);
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.']);
    bank.release('login-a');
    await Bun.sleep(5);
    expect(bank.starts).toEqual(['login-a:sync']);
    expect(timer.armed).toHaveLength(1);
    expect(timer.pending()).toHaveLength(0);
  });

  test('the log line carries counts only, never login ids or bank codes', async () => {
    const bank = fakeRunner(['busy-login-id']);
    const { sync, logs } = scheduler({ runner: bank.runner, logins: fixedLogins([login('busy-login-id')]).logins });
    expect(await sync.runPass()).toEqual({ started: 0, skipped: 1 });
    expect(logs).toEqual(['Scheduled sync: 0 started, 1 skipped.']);
    expect(logs.join('\n')).not.toContain('busy-login-id');
    expect(logs.join('\n')).not.toContain(ingBankCode);
  });
});

interface LastRun {
  readonly auth_halted: boolean;
  readonly last_run_kind: string | null;
  readonly last_run_result: string | null;
  readonly last_run_started_at: Date | null;
  readonly last_run_finished_at: Date | null;
}

async function lastRun(sql: SQL, loginId: string): Promise<LastRun | undefined> {
  const [row]: LastRun[] = await sql`
    select auth_halted, last_run_kind, last_run_result, last_run_started_at, last_run_finished_at
    from bank_logins where id = ${loginId}`;
  return row;
}

function countingBank(scenario: 'initial' | 'init-rejected' = 'initial') {
  const window = { accountKey: fakeIng.accountKey, ...syncWindow(null, accountDay(fakeNow())) };
  const bank = fakeIngBank(scenario, 'mt940', window);
  let requests = 0;
  const exchange: FinTSTransport = (url, wire) => {
    requests += 1;
    return bank.exchange(url, wire);
  };
  return { transport: () => exchange, requests: () => requests };
}

describe.skipIf(!databaseAvailable)('scheduled sync with the store', () => {
  test('a halted login is never offered and reaches the bank only after a credential save lifts the halt', async () => {
    const key = await newKey();
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const userId = await seedBareUser(sql, 'alice');
          const loginId = crypto.randomUUID();
          await sql`insert into bank_logins (id, login_key, bank_code, user_id, updated_at)
            values (${loginId}, ${loginId}, ${ingBankCode}, ${userId}, now())`;
          const credentials = new PostgresBankCredentials(db, key);
          const secret = { username: fakeIng.userId, pin: fakeIng.pin };
          expect(await credentials.save(loginId, secret, fakeNow())).toBe('saved');
          await sql`insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
            values (${fakeIng.accountKey}, ${ingBankCode}, ${fakeIng.iban}, 'EUR', ${loginId}, now())`;
          await sql`update bank_logins set auth_halted = true where id = ${loginId}`;
          const bank = countingBank();
          const jobDeps = {
            db,
            sessionKey: key,
            credentials,
            runs: new PostgresLoginRuns(db),
            productId: () => fakeIng.productId,
            transport: bank.transport,
            clock: fakeNow,
          };
          const runner = new LoginRunner((id, kind) => runLoginJob(jobDeps, id, kind), fakeNow);
          const logs: string[] = [];
          const sync = new ScheduledSync({
            runner,
            logins: new PostgresScheduledLogins(db),
            sync: dailyAtSix,
            clock: fakeNow,
            timer: fakeTimer().timer,
            log: (line) => logs.push(line),
          });
          const before = await lastRun(sql, loginId);
          expect(before).toMatchObject({ auth_halted: true, last_run_result: null });
          expect(await sync.runPass()).toEqual({ started: 0, skipped: 0 });
          await runner.settle(1_000);
          expect(bank.requests()).toBe(0);
          expect(await lastRun(sql, loginId)).toEqual(before);
          expect(await credentials.save(loginId, secret, fakeNow())).toBe('saved');
          expect(await sync.runPass()).toEqual({ started: 1, skipped: 0 });
          expect(bank.requests()).toBeGreaterThan(0);
          expect(await lastRun(sql, loginId)).toMatchObject({ auth_halted: false, last_run_kind: 'sync', last_run_result: 'complete' });
          expect(logs).toEqual(['Scheduled sync: 0 started, 0 skipped.', 'Scheduled sync: 1 started, 0 skipped.']);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('a login the bank refuses is halted by the first pass and not started by the next', async () => {
    const key = await newKey();
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const userId = await seedBareUser(sql, 'alice');
          const loginId = crypto.randomUUID();
          await sql`insert into bank_logins (id, login_key, bank_code, user_id, updated_at)
            values (${loginId}, ${loginId}, ${ingBankCode}, ${userId}, now())`;
          const credentials = new PostgresBankCredentials(db, key);
          expect(await credentials.save(loginId, { username: fakeIng.userId, pin: fakeIng.pin }, fakeNow())).toBe('saved');
          await sql`insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
            values (${fakeIng.accountKey}, ${ingBankCode}, ${fakeIng.iban}, 'EUR', ${loginId}, now())`;
          const bank = countingBank('init-rejected');
          const jobDeps = {
            db,
            sessionKey: key,
            credentials,
            runs: new PostgresLoginRuns(db),
            productId: () => fakeIng.productId,
            transport: bank.transport,
            clock: fakeNow,
          };
          const runner = new LoginRunner((id, kind) => runLoginJob(jobDeps, id, kind), fakeNow);
          const logs: string[] = [];
          const sync = new ScheduledSync({
            runner,
            logins: new PostgresScheduledLogins(db),
            sync: dailyAtSix,
            clock: fakeNow,
            timer: fakeTimer().timer,
            log: (line) => logs.push(line),
          });
          expect(await sync.runPass()).toEqual({ started: 1, skipped: 0 });
          const refused = await lastRun(sql, loginId);
          expect(refused).toMatchObject({ auth_halted: true, last_run_kind: 'sync', last_run_result: 'authHalted' });
          const requests = bank.requests();
          expect(requests).toBeGreaterThan(0);
          expect(await sync.runPass()).toEqual({ started: 0, skipped: 0 });
          await runner.settle(1_000);
          expect(bank.requests()).toBe(requests);
          expect(await lastRun(sql, loginId)).toEqual(refused);
          expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.', 'Scheduled sync: 0 started, 0 skipped.']);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
