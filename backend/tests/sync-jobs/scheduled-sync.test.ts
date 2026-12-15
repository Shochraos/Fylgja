import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import { syncWindow } from '../../src/banking/sync-window';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { PostgresScheduledLogins } from '../../src/storage/postgres-scheduled-logins';
import { runLoginJob } from '../../src/sync-jobs/login-job';
import { LoginRunner, type StartResult } from '../../src/sync-jobs/login-runner';
import { maxConcurrentRuns } from '../../src/sync-jobs/run-capacity';
import { ScheduledSync } from '../../src/sync-jobs/scheduled-sync';
import { seedBareUser } from '../fixtures/held-data';
import { newKey, withClient } from '../fixtures/postgres-store';
import {
  dailyAtSix,
  dayMs,
  fakeClock,
  fakeRunner,
  fakeTimer,
  fixedLogins,
  login,
  otherBank,
  scheduler,
  until,
} from '../fixtures/scheduled-sync';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const otherBankCode = '12030000';
const credentialBytes = new Uint8Array([4, 5, 6]);
const confirmed = new Date('2026-03-01T12:00:00.000Z');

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
      login('near-bank', { bankCode: '50010518', webSignInConfirmedAt: overdueAt }),
    ]);
    const { sync, logs } = scheduler({ runner: bank.runner, logins: stored.logins, clock: () => now });
    const pass = sync.runPass();
    for (const id of ['due-soon', 'unknown', 'other-bank', 'near-bank']) {
      await until(() => bank.starts.includes(`${id}:sync`));
      bank.release(id);
    }
    expect(await pass).toEqual({ started: 4, skipped: 2 });
    expect(bank.starts).toEqual(['due-soon:sync', 'unknown:sync', 'other-bank:sync', 'near-bank:sync']);
    expect(logs).toEqual(['Scheduled sync: 4 started, 2 skipped.']);
    expect(stored.reads()).toBe(4);
  });

  test('a login that stops being eligible while an earlier job runs is not started', async () => {
    const bank = fakeRunner();
    let offered = [login('login-a'), login('login-b'), login('login-c')];
    const { sync, logs } = scheduler({ runner: bank.runner, logins: { candidates: async () => offered } });
    const pass = sync.runPass();
    await until(() => bank.starts.length === 1);
    offered = [login('login-a'), login('login-c')];
    bank.release('login-a');
    await until(() => bank.starts.length === 2);
    const startedSecond = [...bank.starts];
    for (const id of ['login-b', 'login-c']) bank.release(id);
    expect(startedSecond).toEqual(['login-a:sync', 'login-c:sync']);
    expect(await pass).toEqual({ started: 2, skipped: 0 });
    expect(logs).toEqual(['Scheduled sync: 2 started, 0 skipped.']);
  });

  test('a pass that cannot read the logins again starts no further login and reports the failure after its counts', async () => {
    const bank = fakeRunner();
    let reads = 0;
    const logins = {
      candidates: async () => {
        reads += 1;
        if (reads > 1) throw new Error('database gone');
        return [login('login-a'), login('login-b')];
      },
    };
    const { sync, logs } = scheduler({ runner: bank.runner, logins });
    let settled = false;
    const pass = sync.runPass().finally(() => {
      settled = true;
    });
    await until(() => bank.starts.length === 1);
    bank.release('login-a');
    await until(() => settled || bank.starts.length === 2).catch(() => undefined);
    const starts = [...bank.starts];
    bank.release('login-b');
    expect(starts).toEqual(['login-a:sync']);
    expect(await pass).toEqual({ started: 1, skipped: 0 });
    expect(logs).toEqual(['Scheduled sync: 1 started, 0 skipped.', 'Scheduled sync failed.']);
  });

  test('a pass starts no further login once scheduled sync is switched off', async () => {
    const bank = fakeRunner();
    const { sync, logs } = scheduler({ runner: bank.runner, logins: fixedLogins([login('login-a'), login('login-b')]).logins });
    const pass = sync.runPass();
    await until(() => bank.starts.length === 1);
    sync.apply({ ...dailyAtSix, enabled: false });
    bank.release('login-a');
    await until(() => logs.length === 1 || bank.starts.length === 2);
    bank.release('login-b');
    expect(bank.starts).toEqual(['login-a:sync']);
    expect(await pass).toEqual({ started: 1, skipped: 0 });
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
    expect(stored.reads()).toBe(2);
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
          await sql`insert into bank_logins (id, login_key, bank_code, user_id, updated_at, sync_enabled)
            values (${loginId}, ${loginId}, ${ingBankCode}, ${userId}, now(), true)`;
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
          const runner = new LoginRunner((id, kind) => runLoginJob(jobDeps, id, kind), fakeNow, maxConcurrentRuns);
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
          await sql`insert into bank_logins (id, login_key, bank_code, user_id, updated_at, sync_enabled)
            values (${loginId}, ${loginId}, ${ingBankCode}, ${userId}, now(), true)`;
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
          const runner = new LoginRunner((id, kind) => runLoginJob(jobDeps, id, kind), fakeNow, maxConcurrentRuns);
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

interface SeededLogin {
  readonly loginKey: string;
  readonly createdAt: string;
  readonly userId?: string | null;
  readonly bankCode?: string;
  readonly stored?: boolean;
  readonly halted?: boolean;
  readonly runStartedAt?: Date | null;
  readonly approvalNeededAt?: Date | null;
  readonly confirmedAt?: Date | null;
  readonly account?: boolean;
  readonly depot?: boolean;
}

async function seedLogin(sql: SQL, input: SeededLogin): Promise<string> {
  const {
    loginKey,
    createdAt,
    userId = null,
    bankCode = ing,
    stored = true,
    halted = false,
    runStartedAt = null,
    approvalNeededAt = null,
    confirmedAt = null,
    account = false,
    depot = false,
  } = input;
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, credentials_ciphertext, run_started_at, approval_needed_at,
      web_sign_in_confirmed_at, updated_at, created_at, user_id, sync_enabled)
    values (${loginKey}, ${bankCode}, ${halted}, ${stored ? credentialBytes : null}, ${runStartedAt}, ${approvalNeededAt},
      ${confirmedAt}, now(), ${createdAt}, ${userId}, true) returning id`;
  if (!row) throw new Error('no login');
  if (account) {
    await sql`
      insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
      values (${`account-${loginKey}`}, ${bankCode}, 'DE02500105170000000000', 'EUR', now(), ${row.id})`;
  }
  if (depot) {
    await sql`
      insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
      values (${`depot-${loginKey}`}, ${bankCode}, '0000000045', now(), ${row.id})`;
  }
  return row.id;
}

describe.skipIf(!databaseAvailable)('scheduled sync candidates', () => {
  test('the pass offers only held ING logins with credentials, no halt, no open journal, no approval need and something tracked', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const alice = await seedBareUser(sql, 'alice');
          const started = new Date('2026-03-02T06:00:00.000Z');
          const depotOnly = await seedLogin(sql, { loginKey: 'depot-only', createdAt: '2026-01-03T00:00:00Z', userId: alice, depot: true });
          const eligible = await seedLogin(sql, {
            loginKey: 'eligible',
            createdAt: '2026-01-01T00:00:00Z',
            userId: alice,
            confirmedAt: confirmed,
            account: true,
            depot: true,
          });
          await seedLogin(sql, {
            loginKey: 'other-bank',
            createdAt: '2026-01-02T00:00:00Z',
            userId: alice,
            bankCode: otherBankCode,
            confirmedAt: confirmed,
            account: true,
            depot: true,
          });
          await seedLogin(sql, { loginKey: 'unheld', createdAt: '2026-01-04T00:00:00Z', account: true });
          await seedLogin(sql, {
            loginKey: 'no-credentials',
            createdAt: '2026-01-05T00:00:00Z',
            userId: alice,
            stored: false,
            account: true,
          });
          await seedLogin(sql, { loginKey: 'halted', createdAt: '2026-01-06T00:00:00Z', userId: alice, halted: true, account: true });
          await seedLogin(sql, {
            loginKey: 'journal-open',
            createdAt: '2026-01-07T00:00:00Z',
            userId: alice,
            runStartedAt: started,
            account: true,
          });
          await seedLogin(sql, {
            loginKey: 'approval-needed',
            createdAt: '2026-01-08T00:00:00Z',
            userId: alice,
            approvalNeededAt: started,
            account: true,
          });
          await seedLogin(sql, { loginKey: 'nothing-tracked', createdAt: '2026-01-09T00:00:00Z', userId: alice });
          const logins = new PostgresScheduledLogins(db);
          expect(await logins.candidates()).toEqual([
            { id: eligible, bankCode: ing, webSignInConfirmedAt: confirmed, syncTime: { hour: 6, minute: 0 } },
            { id: depotOnly, bankCode: ing, webSignInConfirmedAt: null, syncTime: { hour: 6, minute: 0 } },
          ]);
          const bank = fakeRunner();
          const { sync, logs } = scheduler({ runner: { ...bank.runner, finished: () => undefined }, logins });
          expect(await sync.runPass()).toEqual({ started: 2, skipped: 0 });
          expect(bank.starts).toEqual([`${eligible}:sync`, `${depotOnly}:sync`]);
          expect(logs).toEqual(['Scheduled sync: 2 started, 0 skipped.']);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('a disabled user hides the login until enabled again, logins created together are ordered by id, and none are offered from an empty database', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const logins = new PostgresScheduledLogins(db);
          expect(await logins.candidates()).toEqual([]);
          const bob = await seedBareUser(sql, 'bob');
          const loginId = await seedLogin(sql, {
            loginKey: 'held-by-bob',
            createdAt: '2026-01-01T00:00:00Z',
            userId: bob,
            confirmedAt: confirmed,
            account: true,
          });
          const listed = [{ id: loginId, bankCode: ing, webSignInConfirmedAt: confirmed, syncTime: { hour: 6, minute: 0 } }];
          expect(await logins.candidates()).toEqual(listed);
          await sql`update users set disabled_at = now() where id = ${bob}`;
          expect(await logins.candidates()).toEqual([]);
          await sql`update users set disabled_at = null where id = ${bob}`;
          expect(await logins.candidates()).toEqual(listed);
          await sql`update users set disabled_at = now() where id = ${bob}`;
          const alice = await seedBareUser(sql, 'alice');
          const ids: string[] = [];
          for (const loginKey of ['a', 'b', 'c']) {
            ids.push(await seedLogin(sql, { loginKey, createdAt: '2026-01-02T00:00:00Z', userId: alice, account: true }));
          }
          expect((await logins.candidates()).map((login) => login.id)).toEqual([...ids].sort());
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
