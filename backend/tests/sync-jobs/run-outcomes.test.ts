import { describe, expect, spyOn, test } from 'bun:test';
import type { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeDepot, fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import type { ReadWindow } from '../../src/banking/fints/types';
import type { RunSummary } from '../../src/banking/run-summary';
import { syncWindow } from '../../src/banking/sync-window';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { type LoginJobDeps, runLoginJob } from '../../src/sync-jobs/login-job';
import { loadLoginStores } from '../../src/sync-jobs/login-stores';
import { newConfigStore } from '../fixtures/config-store';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const bankCode = '50010517';
const credentials = { username: fakeIng.userId, pin: fakeIng.pin };
const expectedWindow = { accountKey: fakeIng.accountKey, ...syncWindow(null, accountDay(fakeNow())) };
const zeroCounts = { bookings: 0, runs: 0, states: 0, statements: 0 };

type Scenario = Parameters<typeof fakeIngBank>[0];

interface Bank {
  readonly transport: () => FinTSTransport;
  readonly requests: () => number;
  readonly seen?: readonly string[];
}

function countingBank(scenario: Scenario, window: ReadWindow = expectedWindow): Bank {
  const bank = fakeIngBank(scenario, 'mt940', window);
  let requests = 0;
  const exchange: FinTSTransport = (url, wire) => {
    requests += 1;
    return bank.exchange(url, wire);
  };
  return { transport: () => exchange, requests: () => requests, seen: bank.seen };
}

interface Context {
  readonly db: Database;
  readonly sql: SQL;
  readonly key: CryptoKey;
  readonly runs: PostgresLoginRuns;
  readonly deps: (bank: Bank, overrides?: Partial<LoginJobDeps>) => LoginJobDeps;
  readonly seedLogin: (options?: { readonly loginKey?: string; readonly stored?: boolean }) => Promise<string>;
  readonly trackAccount: (loginId: string, account?: { readonly accountKey: string; readonly iban: string }) => Promise<void>;
  readonly trackDepot: (loginId: string) => Promise<void>;
}

async function withJobs(run: (context: Context) => Promise<void>): Promise<void> {
  const key = await newKey();
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const runs = new PostgresLoginRuns(db);
        const stored = new PostgresBankCredentials(db, key);
        const deps = (bank: Bank, overrides: Partial<LoginJobDeps> = {}): LoginJobDeps => ({
          db,
          sessionKey: key,
          credentials: stored,
          runs,
          productId: () => fakeIng.productId,
          transport: bank.transport,
          clock: fakeNow,
          ...overrides,
        });
        const seedLogin = async (options: { readonly loginKey?: string; readonly stored?: boolean } = {}) => {
          const id = crypto.randomUUID();
          const loginKey = options.loginKey ?? id;
          await sql`insert into bank_logins (id, login_key, bank_code, updated_at) values (${id}, ${loginKey}, ${bankCode}, now())`;
          if (options.stored !== false) expect(await stored.save(id, credentials, fakeNow())).toBe('saved');
          return id;
        };
        const trackAccount = async (loginId: string, { accountKey, iban }: { accountKey: string; iban: string } = fakeIng) => {
          await sql`insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
            values (${accountKey}, ${bankCode}, ${iban}, 'EUR', ${loginId}, now())`;
        };
        const trackDepot = async (loginId: string) => {
          await sql`insert into depots (depot_key, bank_code, depot_number, login_id, created_at)
            values (${fakeDepot.depotKey}, ${bankCode}, ${fakeDepot.depotNumber}, ${loginId}, now())`;
        };
        await run({ db, sql, key, runs, deps, seedLogin, trackAccount, trackDepot });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

async function loginRow(sql: SQL, loginId: string) {
  const [row]: {
    last_run_kind: string | null;
    last_run_result: string | null;
    last_run_reason: string | null;
    finished: boolean;
    auth_halted: boolean;
    approval_needed_at: Date | null;
  }[] = await sql`
    select last_run_kind, last_run_result, last_run_reason, last_run_finished_at is not null as finished, auth_halted, approval_needed_at
    from bank_logins where id = ${loginId}`;
  return row;
}

async function journalAndSession(sql: SQL, loginId: string) {
  const [row]: { journal: boolean; session: boolean; halted: boolean }[] = await sql`
    select run_started_at is not null as journal, session_ciphertext is not null as session, auth_halted as halted
    from bank_logins where id = ${loginId}`;
  return row;
}

async function bankData(sql: SQL) {
  const [row]: { bookings: number; runs: number; states: number; statements: number }[] = await sql`
    select (select count(*)::int from bookings) as bookings,
      (select count(*)::int from sync_runs) as runs,
      (select count(*)::int from sync_state) as states,
      (select count(*)::int from depot_statements) as statements`;
  return row;
}

async function storedText(sql: SQL): Promise<string> {
  const tables: { name: string }[] = await sql`
    select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  const texts: string[] = [];
  for (const { name } of tables) {
    const rows: { text: string | null }[] = await sql.unsafe(
      `select string_agg((to_jsonb(t) - 'credentials_ciphertext')::text, ' ') as text from "${name}" t`,
    );
    texts.push(rows[0]?.text ?? '');
  }
  return texts.join('\n');
}

const unreachableBank = (): Bank => {
  let requests = 0;
  return {
    transport: () => () => {
      requests += 1;
      return Promise.reject(new Error('bank unreachable'));
    },
    requests: () => requests,
  };
};

async function requestsOfRun(bank: Bank, withDepot: boolean): Promise<{ summary: RunSummary; requests: number; depotResults: unknown }> {
  let observed: { summary: RunSummary; requests: number; depotResults: unknown } | undefined;
  await withJobs(async ({ sql, deps, seedLogin, trackAccount, trackDepot }) => {
    const loginId = await seedLogin();
    await trackAccount(loginId);
    if (withDepot) await trackDepot(loginId);
    const summary = await runLoginJob(deps(bank), loginId, 'sync');
    const depotResults = await sql`select last_result, last_run_at from depots`;
    expect(await bankData(sql)).toMatchObject({ statements: 0 });
    observed = { summary, requests: bank.requests(), depotResults };
  });
  if (observed === undefined) throw new Error('no run');
  return observed;
}

function refused(result: RunSummary['result']): RunSummary {
  return { result, reason: null, approvalRequested: false };
}

describe.skipIf(!databaseAvailable)('a bank login run', () => {
  test('a sync reads a tracked account in its own window and records complete', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      const bank = countingBank('initial');
      expect(await runLoginJob(deps(bank), loginId, 'sync')).toEqual({ result: 'complete', reason: null, approvalRequested: false });
      expect(bank.requests()).toBeGreaterThan(0);
      expect((await bankData(sql))?.bookings).toBeGreaterThan(0);
      expect(await sql`select through::text as through from sync_state`).toEqual([{ through: expectedWindow.to }]);
      expect(await loginRow(sql, loginId)).toMatchObject({
        last_run_kind: 'sync',
        last_run_result: 'complete',
        last_run_reason: null,
        finished: true,
        auth_halted: false,
      });
    });
  });

  test('a sync reads every tracked account over one connection with one synchronization, and a listing after it reuses the saved session', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      for (const account of [fakeIng, fakeExtraAccounts.listed, fakeExtraAccounts.discovered]) await trackAccount(loginId, account);
      const first = countingBank('several-accounts');
      expect(await runLoginJob(deps(first), loginId, 'sync')).toEqual(refused('complete'));
      expect(first.seen?.filter((segment) => segment === 'HKSYN')).toEqual(['HKSYN']);
      expect(first.seen?.filter((segment) => segment === 'HKSPA')).toEqual(['HKSPA']);
      expect(await sql`select count(*)::int as n from sync_state where through = ${expectedWindow.to}`).toEqual([{ n: 3 }]);
      expect(await journalAndSession(sql, loginId)).toEqual({ journal: false, session: true, halted: false });
      const listing = countingBank('several-accounts');
      expect(await runLoginJob(deps(listing), loginId, 'listing')).toEqual(refused('complete'));
      expect(await sql`select count(*)::int as n from bank_login_listing where login_id = ${loginId}`).toEqual([{ n: 5 }]);
      expect(listing.seen).not.toContain('HKSYN');
    });
  });

  test('a sync reads tracked depots after the accounts and records each depot result', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount, trackDepot }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      await trackDepot(loginId);
      const bank = countingBank('depot');
      expect(await runLoginJob(deps(bank), loginId, 'sync')).toEqual(refused('complete'));
      expect(await bankData(sql)).toMatchObject({ statements: 1 });
      expect(await sql`select depot_key, last_result, last_reason, last_run_at from depots`).toEqual([
        { depot_key: fakeDepot.depotKey, last_result: 'saved', last_reason: null, last_run_at: fakeNow() },
      ]);
    });
  });

  test('a sync of a login with only depots reads the depots', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackDepot }) => {
      const loginId = await seedLogin();
      await trackDepot(loginId);
      const bank = countingBank('depot');
      expect(await runLoginJob(deps(bank), loginId, 'sync')).toEqual(refused('complete'));
      expect(await bankData(sql)).toEqual({ ...zeroCounts, statements: 1 });
    });
  });

  test('a sync of a login with nothing tracked completes without contacting the bank', async () => {
    await withJobs(async ({ sql, deps, seedLogin }) => {
      const loginId = await seedLogin();
      const bank = countingBank('initial');
      expect(await runLoginJob(deps(bank), loginId, 'sync')).toEqual(refused('complete'));
      expect(bank.requests()).toBe(0);
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'complete', finished: true });
    });
  });

  test('a listing stores the several-accounts entries and the session that the next sync reuses', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      const bank = countingBank('several-accounts');
      expect(await runLoginJob(deps(bank), loginId, 'listing')).toEqual(refused('complete'));
      const rows: { position: number; entry_kind: string; iban: string | null; depot_number: string | null }[] = await sql`
        select position, entry_kind, iban, depot_number from bank_login_listing where login_id = ${loginId} order by position`;
      expect(rows.map((row) => row.position)).toEqual(rows.map((_row, index) => index + 1));
      expect(rows.filter((row) => row.entry_kind === 'account').map((row) => row.iban)).toEqual(
        expect.arrayContaining([fakeIng.iban, fakeExtraAccounts.listed.iban, fakeExtraAccounts.discovered.iban]),
      );
      expect(rows.filter((row) => row.entry_kind === 'depot').map((row) => row.depot_number)).toEqual([fakeDepot.depotNumber]);
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_kind: 'listing', last_run_result: 'complete', finished: true });
      expect(await journalAndSession(sql, loginId)).toEqual({ journal: false, session: true, halted: false });
      await trackAccount(loginId);
      const sync = countingBank('several-accounts');
      expect(await runLoginJob(deps(sync), loginId, 'sync')).toEqual(refused('complete'));
      expect(sync.seen).toContain('HKKAZ');
      expect(sync.seen).not.toContain('HKSYN');
    });
  });

  test('a failed listing keeps the previous listing, closes the journal and leaves the login usable', async () => {
    await withJobs(async ({ sql, deps, seedLogin }) => {
      const loginId = await seedLogin();
      expect(await runLoginJob(deps(countingBank('several-accounts')), loginId, 'listing')).toEqual(refused('complete'));
      const before = await sql`select * from bank_login_listing where login_id = ${loginId} order by position`;
      expect(await runLoginJob(deps(unreachableBank()), loginId, 'listing')).toEqual({
        result: 'failed',
        reason: 'transportFailed',
        approvalRequested: false,
      });
      expect(await sql`select * from bank_login_listing where login_id = ${loginId} order by position`).toEqual(before);
      expect(await journalAndSession(sql, loginId)).toMatchObject({ journal: false, halted: false });
      expect(await runLoginJob(deps(countingBank('several-accounts')), loginId, 'listing')).toEqual(refused('complete'));
    });
  });

  for (const kind of ['sync', 'listing'] as const) {
    test(`a ${kind} without stored credentials records credentialsMissing and sends nothing`, async () => {
      await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin({ stored: false });
        await trackAccount(loginId);
        const bank = countingBank('initial');
        expect(await runLoginJob(deps(bank), loginId, kind)).toEqual(refused('credentialsMissing'));
        expect(bank.requests()).toBe(0);
        expect(await loginRow(sql, loginId)).toMatchObject({ last_run_kind: kind, last_run_result: 'credentialsMissing', finished: true });
        expect(await bankData(sql)).toEqual(zeroCounts);
      });
    });

    test(`a ${kind} after a session passphrase change records credentialsUnreadable and sends nothing`, async () => {
      await withJobs(async ({ db, sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin({ stored: false });
        await trackAccount(loginId);
        expect(await new PostgresBankCredentials(db, await newKey()).save(loginId, credentials, fakeNow())).toBe('saved');
        const bank = countingBank('initial');
        expect(await runLoginJob(deps(bank), loginId, kind)).toEqual(refused('credentialsUnreadable'));
        expect(bank.requests()).toBe(0);
        expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'credentialsUnreadable', finished: true });
        expect(await bankData(sql)).toEqual(zeroCounts);
      });
    });

    test(`a ${kind} without a product ID records bankAccessUnconfigured and sends nothing`, async () => {
      await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        const bank = countingBank('initial');
        expect(await runLoginJob(deps(bank, { productId: () => null }), loginId, kind)).toEqual(refused('bankAccessUnconfigured'));
        expect(bank.requests()).toBe(0);
        expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'bankAccessUnconfigured', finished: true });
      });
    });

    test(`a ${kind} of a halted login records authHalted and sends nothing`, async () => {
      await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        await sql`update bank_logins set auth_halted = true where id = ${loginId}`;
        const bank = countingBank('initial');
        expect(await runLoginJob(deps(bank), loginId, kind)).toEqual(refused('authHalted'));
        expect(bank.requests()).toBe(0);
        expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'authHalted', finished: true, auth_halted: true });
        expect(await bankData(sql)).toEqual(zeroCounts);
      });
    });

    test(`a ${kind} of an interrupted login records recoveryRequired and sends nothing`, async () => {
      await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        await sql`update bank_logins set run_started_at = now() where id = ${loginId}`;
        const bank = countingBank('initial');
        expect(await runLoginJob(deps(bank), loginId, kind)).toEqual({
          result: 'recoveryRequired',
          reason: 'interruptedRun',
          approvalRequested: false,
        });
        expect(bank.requests()).toBe(0);
        expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'recoveryRequired', last_run_reason: 'interruptedRun' });
      });
    });
  }

  test('reads the product ID from the config at each run', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      const config = await newConfigStore();
      const configured = (bank: Bank) => deps(bank, { productId: () => config.current().productId });
      const unconfigured = countingBank('initial');
      expect(await runLoginJob(configured(unconfigured), loginId, 'sync')).toEqual(refused('bankAccessUnconfigured'));
      expect(unconfigured.requests()).toBe(0);
      expect(await config.update((current) => ({ ...current, productId: fakeIng.productId }))).toBe('saved');
      const bank = countingBank('initial');
      expect(await runLoginJob(configured(bank), loginId, 'sync')).toEqual(refused('complete'));
      expect(bank.requests()).toBeGreaterThan(0);
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'complete', finished: true });
    });
  });

  test('a halted login with nothing tracked records authHalted and sends nothing', async () => {
    await withJobs(async ({ sql, deps, seedLogin }) => {
      const loginId = await seedLogin();
      await sql`update bank_logins set auth_halted = true where id = ${loginId}`;
      const bank = countingBank('initial');
      expect(await runLoginJob(deps(bank), loginId, 'sync')).toEqual(refused('authHalted'));
      expect(bank.requests()).toBe(0);
    });
  });

  test('an approval request records actionRequired and approval_needed_at; a later complete run clears it', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      expect(await runLoginJob(deps(countingBank('challenge')), loginId, 'sync')).toEqual({
        result: 'actionRequired',
        reason: 'approvalRequired',
        approvalRequested: true,
      });
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'actionRequired', approval_needed_at: fakeNow() });
      expect(await runLoginJob(deps(countingBank('initial')), loginId, 'sync')).toEqual(refused('complete'));
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'complete', approval_needed_at: null });
    });
  });

  test('a rejected login records authHalted, halts the login and skips the depots', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount, trackDepot }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      await trackDepot(loginId);
      const summary = await runLoginJob(deps(countingBank('rejected')), loginId, 'sync');
      expect(summary.result).toBe('authHalted');
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'authHalted', auth_halted: true });
      expect(await sql`select last_result from depots`).toEqual([{ last_result: null }]);
    });
  });

  for (const kind of ['sync', 'listing'] as const) {
    test(`a ${kind} while another store holds the login lock records busy, sends nothing and writes no account data`, async () => {
      await withJobs(async ({ db, sql, key, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin({ loginKey: bankCode });
        await trackAccount(loginId);
        const other = new PostgresAccountStore(
          db,
          key,
          [{ accountKey: fakeIng.accountKey, bankCode, iban: fakeIng.iban, currency: 'EUR' }],
          { loginKey: bankCode, bankCode },
        );
        const bank = countingBank(kind === 'sync' ? 'initial' : 'several-accounts');
        const held = await other.withLogin(bankCode, () => runLoginJob(deps(bank), loginId, kind));
        expect(held).toEqual(refused('busy'));
        expect(bank.requests()).toBe(0);
        expect(await loginRow(sql, loginId)).toMatchObject({ last_run_kind: kind, last_run_result: 'busy', finished: true });
        expect(await bankData(sql)).toEqual(zeroCounts);
        expect(await sql`select count(*)::int as n from bank_login_listing`).toEqual([{ n: 0 }]);
      });
    });
  }

  test('a thrown error records failed with unexpectedError', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      const throwing: Bank = {
        transport: () => {
          throw new Error(fakeIng.pin);
        },
        requests: () => 0,
      };
      const summary = await runLoginJob(deps(throwing), loginId, 'sync');
      expect(summary).toEqual({ result: 'failed', reason: 'unexpectedError', approvalRequested: false });
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'failed', last_run_reason: 'unexpectedError', finished: true });
    });
  });

  test('a depot approval request survives a failing depot bookkeeping write', async () => {
    await withJobs(async ({ sql, runs, deps, seedLogin, trackDepot }) => {
      const loginId = await seedLogin();
      await trackDepot(loginId);
      const failingDepotWrite = {
        start: runs.start.bind(runs),
        finish: runs.finish.bind(runs),
        replaceListing: runs.replaceListing.bind(runs),
        recordDepot: () => Promise.reject(new Error('depot write failed')),
      };
      expect(await runLoginJob(deps(countingBank('depot-tan'), { runs: failingDepotWrite }), loginId, 'sync')).toEqual({
        result: 'actionRequired',
        reason: 'approvalRequired',
        approvalRequested: true,
      });
      expect(await loginRow(sql, loginId)).toMatchObject({
        last_run_result: 'actionRequired',
        last_run_reason: 'approvalRequired',
        approval_needed_at: fakeNow(),
      });
    });
  });

  test('a listing whose storage fails records failed with deliveryFailed and keeps the old listing', async () => {
    await withJobs(async ({ sql, runs, deps, seedLogin }) => {
      const loginId = await seedLogin();
      expect(await runLoginJob(deps(countingBank('several-accounts')), loginId, 'listing')).toEqual(refused('complete'));
      const before = await sql`select * from bank_login_listing where login_id = ${loginId} order by position`;
      const failingListing = {
        start: runs.start.bind(runs),
        finish: runs.finish.bind(runs),
        recordDepot: runs.recordDepot.bind(runs),
        replaceListing: () => Promise.reject(new Error('listing write failed')),
      };
      expect(await runLoginJob(deps(countingBank('several-accounts'), { runs: failingListing }), loginId, 'listing')).toEqual({
        result: 'failed',
        reason: 'deliveryFailed',
        approvalRequested: false,
      });
      expect(await sql`select * from bank_login_listing where login_id = ${loginId} order by position`).toEqual(before);
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'failed', last_run_reason: 'deliveryFailed' });
    });
  });

  for (const [name, bank] of [
    ['an account approval request', () => countingBank('challenge')],
    ['a rejected login', () => countingBank('rejected')],
    ['an unreachable bank', unreachableBank],
  ] as const) {
    test(`${name} with a tracked depot leaves the depot unread`, async () => {
      const accountOnly = await requestsOfRun(bank(), false);
      const withDepot = await requestsOfRun(bank(), true);
      expect(withDepot.summary).toEqual(accountOnly.summary);
      expect(['actionRequired', 'authHalted', 'failed']).toContain(withDepot.summary.result);
      expect(withDepot.requests).toBeGreaterThan(0);
      expect(withDepot.requests).toBe(accountOnly.requests);
      expect(withDepot.depotResults).toEqual([{ last_result: null, last_run_at: null }]);
    });
  }

  test('a second sync a day later reads from the stored checkpoint day to the new yesterday', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
      const loginId = await seedLogin();
      await trackAccount(loginId);
      expect(await runLoginJob(deps(countingBank('initial')), loginId, 'sync')).toEqual(refused('complete'));
      const nextDay = () => new Date(fakeNow().getTime() + 24 * 60 * 60 * 1000);
      const checkpoint = { accountKey: fakeIng.accountKey, from: expectedWindow.to, to: accountDay(fakeNow()) };
      expect(syncWindow(expectedWindow.to, accountDay(nextDay()))).toEqual({ from: checkpoint.from, to: checkpoint.to });
      expect(checkpoint.from < checkpoint.to).toBe(true);
      const second = countingBank('initial', checkpoint);
      await runLoginJob(deps(second, { clock: nextDay }), loginId, 'sync');
      expect(second.seen).toContain('HKKAZ');
      const runs: { window_from: string; window_to: string }[] = await sql`
        select window_from::text, window_to::text from sync_runs order by id`;
      expect(runs).toEqual([
        { window_from: expectedWindow.from, window_to: expectedWindow.to },
        { window_from: checkpoint.from, window_to: checkpoint.to },
      ]);
    });
  });

  for (const kind of ['listing', 'sync'] as const) {
    test(`a ${kind} whose user is deleted after its stores were loaded re-creates no login and sends nothing`, async () => {
      await withJobs(async ({ db, sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        const [user]: { id: string }[] = await sql`
          insert into users (username, display_name, password_hash, created_at, updated_at)
          values ('leaving', 'leaving', null, now(), now()) returning id`;
        await sql`update bank_logins set user_id = ${user?.id ?? ''} where id = ${loginId}`;
        const bank = countingBank('several-accounts');
        const loadThenDelete: typeof loadLoginStores = async (database, key, id) => {
          const stores = await loadLoginStores(database, key, id);
          expect(await new PostgresUserAdminStore(db).deleteUser(user?.id ?? '', new Date())).toBe('done');
          return stores;
        };
        expect(await runLoginJob(deps(bank, { loadStores: loadThenDelete }), loginId, kind)).toEqual({
          result: 'failed',
          reason: 'stateUnreadable',
          approvalRequested: false,
        });
        expect(bank.requests()).toBe(0);
        expect(await sql`select count(*)::int as n from bank_logins`).toEqual([{ n: 0 }]);
        expect(await bankData(sql)).toEqual(zeroCounts);
      });
    });
  }

  test('a failing start still finishes the run and a failing finish does not throw', async () => {
    await withJobs(async ({ sql, runs, deps, seedLogin }) => {
      const loginId = await seedLogin();
      const finished: RunSummary[] = [];
      const failingStart = {
        start: () => Promise.reject(new Error('start failed')),
        finish: async (id: string, summary: RunSummary, at: Date) => {
          finished.push(summary);
          await runs.finish(id, summary, at);
        },
        recordDepot: runs.recordDepot.bind(runs),
        replaceListing: runs.replaceListing.bind(runs),
      };
      const bank = countingBank('initial');
      expect(await runLoginJob(deps(bank, { runs: failingStart }), loginId, 'sync')).toEqual({
        result: 'failed',
        reason: 'unexpectedError',
        approvalRequested: false,
      });
      expect(finished).toHaveLength(1);
      expect(bank.requests()).toBe(0);
      expect(await loginRow(sql, loginId)).toMatchObject({ last_run_result: 'failed' });
      const failingFinish = { ...failingStart, start: () => Promise.resolve(), finish: () => Promise.reject(new Error('finish failed')) };
      expect(await runLoginJob(deps(bank, { runs: failingFinish }), loginId, 'sync')).toEqual(refused('complete'));
    });
  });

  test.each([
    ['initial', 'sync', 'complete', 1],
    ['initial, one account unknown to the bank', 'sync', 'partial', 1],
    ['interrupted', 'sync', 'failed', 0],
    ['rejected', 'sync', 'authHalted', 0],
    ['initial', 'listing', 'complete', 0],
  ] as const)(
    'a run (%s, %s) that ends %s calls the after-sync hook %d times, with the newest run before it, unfinished and with nothing held',
    async (bank, kind, result, calls) => {
      await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        if (result === 'partial') await trackAccount(loginId, fakeExtraAccounts.listed);
        const seen: unknown[] = [];
        const newestRun = async () => ((await loginRow(sql, loginId))?.last_run_kind === null ? 41 : 42);
        const afterSync = async (id: string, afterRun: number | null) => {
          const [held] = await sql`
          select (select count(*)::int from pg_stat_activity where datname = current_database() and state like 'idle in transaction%') as open,
            (select count(*)::int from pg_locks where locktype = 'advisory'
              and database = (select oid from pg_database where datname = current_database())) as advisory`;
          seen.push({ id, afterRun, finished: (await loginRow(sql, loginId))?.finished, ...held });
        };
        const [scenario = 'initial'] = bank.split(',') as [Scenario];
        expect((await runLoginJob(deps(countingBank(scenario), { newestRun, afterSync }), loginId, kind)).result).toBe(result);
        expect(seen).toEqual(Array.from({ length: calls }, () => ({ id: loginId, afterRun: 41, finished: false, open: 0, advisory: 0 })));
      });
    },
  );

  test('a throwing after-sync hook leaves the result, the stored run and the debug block as they are without it', async () => {
    const run = async (hook: Partial<LoginJobDeps>) => {
      let observed: unknown;
      await withJobs(async ({ sql, deps, seedLogin, trackAccount }) => {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        const blocks: string[] = [];
        const debug = (block: string) => void blocks.push(block.replaceAll(loginId, 'login'));
        const summary = await runLoginJob(deps(countingBank('initial'), { ...hook, debug }), loginId, 'sync');
        observed = { summary, row: await loginRow(sql, loginId), blocks };
      });
      return observed;
    };
    let called = 0;
    const afterSync = () => {
      called += 1;
      return Promise.reject(new Error('tagging failed'));
    };
    const plain = await run({});
    expect(plain).toMatchObject({ summary: { result: 'complete' }, row: { last_run_result: 'complete' }, blocks: [expect.any(String)] });
    expect(await run({ afterSync })).toEqual(plain);
    expect(called).toBe(1);
  });

  test('no log line or stored text other than credentials_ciphertext holds the login name or PIN', async () => {
    await withJobs(async ({ sql, deps, seedLogin, trackAccount, trackDepot }) => {
      const written: string[] = [];
      const record = (...parts: unknown[]) => {
        written.push(parts.map(String).join(' '));
      };
      const spies = [
        spyOn(console, 'log').mockImplementation(record),
        spyOn(console, 'info').mockImplementation(record),
        spyOn(console, 'warn').mockImplementation(record),
        spyOn(console, 'error').mockImplementation(record),
        spyOn(console, 'debug').mockImplementation(record),
        spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
          record(chunk);
          return true;
        }),
        spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
          record(chunk);
          return true;
        }),
      ];
      try {
        const loginId = await seedLogin();
        await trackAccount(loginId);
        await trackDepot(loginId);
        for (const scenario of ['several-accounts', 'challenge', 'rejected'] as const) {
          await runLoginJob(deps(countingBank(scenario)), loginId, 'listing');
          await sql`update bank_logins set auth_halted = false where id = ${loginId}`;
        }
        for (const scenario of ['depot', 'challenge', 'rejected'] as const) {
          await runLoginJob(deps(countingBank(scenario)), loginId, 'sync');
          await sql`update bank_logins set auth_halted = false where id = ${loginId}`;
        }
        await runLoginJob(
          deps({
            transport: () => {
              throw new Error(`${fakeIng.userId} ${fakeIng.pin}`);
            },
            requests: () => 0,
          }),
          loginId,
          'sync',
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const text = `${written.join('\n')}\n${await storedText(sql)}`;
      expect(text).toContain('last_run_result');
      for (const canary of [fakeIng.pin, fakeIng.userId]) expect(text.includes(canary)).toBe(false);
    });
  });
});
