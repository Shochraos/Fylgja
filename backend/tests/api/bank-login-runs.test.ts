import { describe, expect, spyOn, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { sealText } from '../../src/crypto/sealed-text';
import { loginResponse } from '../../src/http/bank-login-schemas';
import { maxConcurrentRuns } from '../../src/sync-jobs/run-capacity';
import {
  type BankHarness,
  createdLogin,
  earlier,
  expectFailure,
  type Gate,
  gatedExchange,
  type LoginBody,
  loginOf,
  loginsOf,
  member,
  newCredentials,
  now,
  otherCredentials,
  runStartRecorded,
  settled,
  storedUsername,
  trackedAccount,
  withBankHarness,
} from '../fixtures/bank-login-api';
import { seedHeldData, withHeldLock } from '../fixtures/held-data';
import { databaseAvailable } from '../fixtures/test-database';

const bankCode = '50010517';
const syncedWindow = syncWindow(null, accountDay(fakeNow()));

const changes = [
  ['PUT', '/credentials', otherCredentials],
  ['DELETE', '', undefined],
  ['POST', '/listing', undefined],
  ['POST', '/sync', undefined],
  ['POST', '/recover', undefined],
  ['POST', '/web-sign-in', undefined],
] as const;

async function journalOpened(harness: BankHarness, id: string): Promise<boolean> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const [row]: { journal: boolean }[] = await harness.server
      .sql`select run_started_at is not null as journal from bank_logins where id = ${id}`;
    if (row?.journal === true) return true;
    await Bun.sleep(20);
  }
  return false;
}

async function loginRow(harness: BankHarness, id: string): Promise<unknown[]> {
  return harness.server.sql`select * from bank_logins where id = ${id}`;
}

async function storedSession(harness: BankHarness, id: string): Promise<string | null> {
  const [row]: { session: string | null }[] = await harness.server
    .sql`select encode(session_ciphertext, 'hex') as session from bank_logins where id = ${id}`;
  return row?.session ?? null;
}

describe.skipIf(!databaseAvailable)('bank login runs', () => {
  test('a listing run and a sync run through the simulated bank record their last run, and the synced account reads its bookings', async () => {
    await withBankHarness(async (harness) => {
      const { id: userId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      harness.use(fakeIngBank('several-accounts').exchange);
      const listing = await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie);
      expect(listing.status).toBe(202);
      expect(((await listing.json()) as LoginBody).run).toEqual({ kind: 'listing', startedAt: now });
      expect((await settled(harness, login.id, cookie)).lastRun).toEqual({
        kind: 'listing',
        startedAt: now,
        finishedAt: now,
        result: 'complete',
        reason: null,
      });
      const account = await trackedAccount(harness, login.id, userId);
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: fakeIng.accountKey, ...syncedWindow }).exchange);
      const sync = await harness.call('POST', `/api/bank-logins/${login.id}/sync`, cookie);
      expect(sync.status).toBe(202);
      expect(((await sync.json()) as LoginBody).run).toEqual({ kind: 'sync', startedAt: now });
      expect(await settled(harness, login.id, cookie)).toEqual({
        ...login,
        lastRun: { kind: 'sync', startedAt: now, finishedAt: now, result: 'complete', reason: null },
        accounts: [
          {
            id: account.id,
            displayName: fakeIng.accountKey,
            iban: fakeIng.iban,
            kind: null,
            through: syncedWindow.to,
            lastResult: 'complete',
            lastReason: null,
          },
        ],
      });
      expect(harness.built()).toBe(2);
      const bookings = await harness.call('GET', `/api/accounts/${account.id}/bookings?from=2025-01-01`, cookie);
      expect(bookings.status).toBe(200);
      expect(((await bookings.json()) as { bookings: unknown[] }).bookings.length).toBeGreaterThan(0);
    });
  });

  test('saving the same username again discards a session of unknown format, so the next sync completes instead of ending sessionFormatUnknown', async () => {
    await withBankHarness(async (harness) => {
      const { id: userId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      await trackedAccount(harness, login.id, userId);
      const sealed = await sealText(harness.server.app.sessionKey, login.id, 'stored-session');
      await harness.server.sql`update bank_logins set session_ciphertext = set_byte(${sealed}, 0, 2) where id = ${login.id}`;
      const unknown = await storedSession(harness, login.id);
      expect(unknown?.slice(0, 2)).toBe('02');
      const sync = async (): Promise<LoginBody> => {
        harness.use(fakeIngBank('initial', 'mt940', { accountKey: fakeIng.accountKey, ...syncedWindow }).exchange);
        expect((await harness.call('POST', `/api/bank-logins/${login.id}/sync`, cookie)).status).toBe(202);
        return settled(harness, login.id, cookie);
      };
      expect((await sync()).lastRun).toMatchObject({ kind: 'sync', reason: 'sessionFormatUnknown' });
      expect(await storedSession(harness, login.id)).toBe(unknown);
      const saved = await harness.call('PUT', `/api/bank-logins/${login.id}/credentials`, cookie, {
        username: fakeIng.userId,
        pin: fakeIng.pin,
      });
      expect(saved.status).toBe(204);
      expect(await storedSession(harness, login.id)).toBeNull();
      expect(await sync()).toMatchObject({
        lastRun: { kind: 'sync', result: 'complete', reason: null },
        accounts: [{ through: syncedWindow.to, lastResult: 'complete', lastReason: null }],
      });
    });
  });

  test('while a run is in progress every change answers runInProgress and the credentials stay unchanged', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const gate = gatedExchange();
      harness.use(gate.exchange);
      const base = `/api/bank-logins/${login.id}`;
      try {
        const started = await harness.call('POST', `${base}/listing`, cookie);
        expect(started.status).toBe(202);
        expect(((await started.json()) as LoginBody).run).toEqual({ kind: 'listing', startedAt: now });
        const running = await runStartRecorded(harness, login.id, cookie);
        expect(running.run).toEqual({ kind: 'listing', startedAt: now });
        expect(running.interrupted).toBe(false);
        expect(await journalOpened(harness, login.id)).toBe(true);
        expect(running.lastRun).toEqual({ kind: 'listing', startedAt: now, finishedAt: null, result: null, reason: null });
        for (const [method, suffix, body] of changes)
          await expectFailure(await harness.call(method, `${base}${suffix}`, cookie, body), 409, 'runInProgress');
        expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
        expect(harness.server.app.runner.running(login.id)).toEqual({ kind: 'listing', startedAt: fakeNow() });
        await harness.server.sql`
          update bank_logins set last_run_kind = 'sync', last_run_started_at = ${earlier}, last_run_finished_at = ${earlier},
            last_run_result = 'complete', last_run_reason = null where id = ${login.id}`;
        const stale = await loginOf(harness, login.id, cookie);
        expect(stale.run).toEqual({ kind: 'listing', startedAt: now });
        expect(stale.lastRun).toEqual({
          kind: 'sync',
          startedAt: earlier.toISOString(),
          finishedAt: earlier.toISOString(),
          result: 'complete',
          reason: null,
        });
        expect(stale.interrupted).toBe(false);
      } finally {
        gate.open();
      }
      expect((await settled(harness, login.id, cookie)).lastRun).toMatchObject({ result: 'failed', reason: 'transportFailed' });
      expect(harness.built()).toBe(1);
      expect((await harness.call('PUT', `${base}/credentials`, cookie, otherCredentials)).status).toBe(204);
    });
  });

  test('a run that finishes while its login is read is shown as running or as finished, never as unfinished and idle', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const { app } = harness.server;
      const readState = app.bankLogins.state.bind(app.bankLogins);
      const readList = app.bankLogins.list.bind(app.bankLogins);
      const finishDuring = async <T>(read: () => Promise<T>, gate: Gate): Promise<T> => {
        const value = await read();
        gate.open();
        await app.runner.settle(10_000);
        return value;
      };
      const first = gatedExchange();
      harness.use(first.exchange);
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie)).status).toBe(202);
      await runStartRecorded(harness, login.id, cookie);
      let reads = 0;
      const state = spyOn(app.bankLogins, 'state').mockImplementation((userId, id) => {
        reads += 1;
        return reads === 1 ? finishDuring(() => readState(userId, id), first) : readState(userId, id);
      });
      try {
        const read = await loginOf(harness, login.id, cookie);
        expect(reads).toBe(1);
        expect(read.run).toEqual({ kind: 'listing', startedAt: now });
        expect(read.lastRun).toMatchObject({ finishedAt: null, result: null });
      } finally {
        state.mockRestore();
        first.open();
      }
      const second = gatedExchange();
      harness.use(second.exchange);
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie)).status).toBe(202);
      await runStartRecorded(harness, login.id, cookie);
      const list = spyOn(app.bankLogins, 'list').mockImplementationOnce((userId) => finishDuring(() => readList(userId), second));
      try {
        expect((await loginsOf(harness, cookie)).map((entry) => [entry.run, entry.lastRun?.result])).toEqual([[null, 'failed']]);
      } finally {
        list.mockRestore();
        second.open();
      }
    });
  });

  test('while credentials are being saved no run starts and no other change runs', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const { app } = harness.server;
      const base = `/api/bank-logins/${login.id}`;
      const save = app.bankCredentials.save.bind(app.bankCredentials);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const held = spyOn(app.bankCredentials, 'save').mockImplementationOnce(async (id, credentials, at) => {
        entered.resolve();
        await release.promise;
        return save(id, credentials, at);
      });
      try {
        const saving = harness.call('PUT', `${base}/credentials`, cookie, otherCredentials);
        await entered.promise;
        for (const [method, suffix, body] of [
          ['POST', '/sync', undefined],
          ['POST', '/listing', undefined],
          ['PUT', '/credentials', newCredentials],
          ['DELETE', '', undefined],
          ['POST', '/recover', undefined],
          ['POST', '/web-sign-in', undefined],
        ] as const)
          await expectFailure(await harness.call(method, `${base}${suffix}`, cookie, body), 409, 'runInProgress');
        expect(app.runner.running(login.id)).toBeUndefined();
        release.resolve();
        const saved = await saving;
        expect(`${saved.status} ${await saved.text()}`).toBe('204 ');
      } finally {
        release.resolve();
        held.mockRestore();
      }
      expect(await storedUsername(harness, login.id)).toBe(otherCredentials.username);
      expect(harness.built()).toBe(0);
      expect((await harness.call('POST', `${base}/sync`, cookie)).status).toBe(202);
    });
  });

  test('runs started on twelve logins of one member leave database connections for the requests of another user', async () => {
    await withBankHarness(async (harness) => {
      const mallory = await member(harness, 'mallory');
      const victor = await member(harness, 'victor');
      const gate = gatedExchange();
      harness.use(gate.exchange);
      const ids: string[] = [];
      for (let index = 0; index < 12; index += 1) {
        const login = { ...otherCredentials, bank: 'ing', label: `Login ${index}`, username: `customer-${index}` };
        ids.push((await createdLogin(harness, mallory.cookie, login)).id);
      }
      try {
        const starts = await Promise.all(ids.map((id) => harness.call('POST', `/api/bank-logins/${id}/listing`, mallory.cookie)));
        expect(starts.map((response) => response.status)).toEqual(ids.map(() => 202));
        for (let attempt = 0; attempt < 200 && harness.built() < maxConcurrentRuns; attempt += 1) await Bun.sleep(25);
        await Bun.sleep(300);
        const answered = await fetch(`${harness.server.base}/api/auth/me`, {
          headers: { cookie: victor.cookie },
          signal: AbortSignal.timeout(3_000),
        }).then(
          (response) => response.status,
          () => 'no answer',
        );
        expect(answered).toBe(200);
        expect(harness.built()).toBe(maxConcurrentRuns);
        expect((await loginsOf(harness, mallory.cookie)).filter((login) => login.run !== null)).toHaveLength(12);
      } finally {
        gate.open();
        if (harness.built() > maxConcurrentRuns) {
          await harness.server.sql`
            select pg_terminate_backend(pid) from pg_stat_activity
            where datname = current_database() and pid <> pg_backend_pid() and state = 'idle in transaction'`;
        }
      }
      for (const id of ids)
        expect((await settled(harness, id, mallory.cookie)).lastRun).toMatchObject({ kind: 'listing', result: 'failed' });
      expect(harness.built()).toBe(12);
    });
  });

  test('an uppercase login id cannot start a second run of a running login', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const upper = login.id.toUpperCase();
      const gate = gatedExchange();
      harness.use(gate.exchange);
      try {
        expect((await harness.call('POST', `/api/bank-logins/${login.id}/listing`, cookie)).status).toBe(202);
        for (const suffix of ['/listing', '/sync'])
          await expectFailure(await harness.call('POST', `/api/bank-logins/${upper}${suffix}`, cookie), 404, 'notFound');
        expect(harness.server.app.runner.running(upper)).toBeUndefined();
        expect(harness.server.app.runner.running(login.id)).toEqual({ kind: 'listing', startedAt: fakeNow() });
      } finally {
        gate.open();
      }
      await settled(harness, login.id, cookie);
      expect(harness.built()).toBe(1);
      expect((await loginOf(harness, login.id, cookie)).label).toBe(login.label);
    });
  });

  test('a held login or account sync lock refuses credentials, delete, recovery and Done with syncRunning and changes nothing', async () => {
    await withBankHarness(async (harness) => {
      const { id: userId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      const account = await trackedAccount(harness, login.id, userId);
      const base = `/api/bank-logins/${login.id}`;
      await harness.server.sql`update bank_logins set web_sign_in_confirmed_at = ${earlier}, auth_halted = true where id = ${login.id}`;
      const before = await loginRow(harness, login.id);
      await withHeldLock(harness.server.sql, `finance-tracker-login:${login.id}`, async () => {
        await expectFailure(await harness.call('PUT', `${base}/credentials`, cookie, otherCredentials), 409, 'syncRunning');
        await expectFailure(await harness.call('DELETE', base, cookie), 409, 'syncRunning');
        await expectFailure(await harness.call('POST', `${base}/recover`, cookie), 409, 'syncRunning');
        await expectFailure(await harness.call('POST', `${base}/web-sign-in`, cookie), 409, 'syncRunning');
      });
      await withHeldLock(harness.server.sql, `finance-tracker:${account.key}`, async () => {
        await expectFailure(await harness.call('DELETE', base, cookie), 409, 'syncRunning');
      });
      expect(await loginRow(harness, login.id)).toEqual(before);
      expect((await loginOf(harness, login.id, cookie)).webSignIn?.confirmedAt).toBe(earlier.toISOString());
      expect(await storedUsername(harness, login.id)).toBe(fakeIng.userId);
      expect(await harness.server.sql`select count(*)::int as n from accounts`).toEqual([{ n: 1 }]);
      expect((await harness.call('DELETE', base, cookie)).status).toBe(204);
    });
  });

  test('recover closes an interrupted run and halts the login until Done or a credential save', async () => {
    await withBankHarness(async (harness) => {
      const { id: userId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      await trackedAccount(harness, login.id, userId);
      await harness.server.sql`update bank_logins set run_started_at = now() where id = ${login.id}`;
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ interrupted: true, authHalted: false });
      const base = `/api/bank-logins/${login.id}`;
      const recovered = await harness.call('POST', `${base}/recover`, cookie);
      expect(`${recovered.status} ${await recovered.text()}`).toBe('200 {"result":"recovered"}');
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ interrupted: false, authHalted: true });
      const again = await harness.call('POST', `${base}/recover`, cookie);
      expect(`${again.status} ${await again.text()}`).toBe('200 {"result":"notNeeded"}');
      expect((await harness.call('PUT', `${base}/credentials`, cookie, otherCredentials)).status).toBe(204);
      expect((await loginOf(harness, login.id, cookie)).authHalted).toBe(false);
      expect(harness.built()).toBe(0);
    });
  });

  test('a recovery that cannot close the run answers recoveryFailed every time and leaves the run interrupted', async () => {
    await withBankHarness(async (harness) => {
      const { cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      await harness.server.sql`
        insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
        values ('foreign-bank-account', '12345678', ${fakeIng.iban}, 'EUR', ${login.id}, now())`;
      await harness.server.sql`update bank_logins set run_started_at = now() where id = ${login.id}`;
      for (let attempt = 0; attempt < 2; attempt += 1)
        await expectFailure(await harness.call('POST', `/api/bank-logins/${login.id}/recover`, cookie), 500, 'recoveryFailed');
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ interrupted: true, authHalted: false });
      expect(harness.built()).toBe(0);
    });
  });

  test('an unfinished run that is not running is shown as is, not as running, and an open journal or account run shows as interrupted', async () => {
    await withBankHarness(async (harness) => {
      const { id: userId, cookie } = await member(harness, 'alice');
      const login = await createdLogin(harness, cookie);
      await harness.server.sql`
        update bank_logins set last_run_kind = 'sync', last_run_started_at = ${now}, last_run_finished_at = null,
          last_run_result = null, last_run_reason = null where id = ${login.id}`;
      const unfinished = { kind: 'sync', startedAt: now, finishedAt: null, result: null, reason: null };
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ run: null, interrupted: false, lastRun: unfinished });
      await harness.server.sql`update bank_logins set run_started_at = now() where id = ${login.id}`;
      expect(await loginOf(harness, login.id, cookie)).toMatchObject({ run: null, interrupted: true, lastRun: unfinished });
      expect((await loginsOf(harness, cookie)).map((entry) => [entry.run, entry.interrupted])).toEqual([[null, true]]);
      await harness.server.sql`update bank_logins set run_started_at = null where id = ${login.id}`;
      const account = await trackedAccount(harness, login.id, userId);
      expect((await loginOf(harness, login.id, cookie)).interrupted).toBe(false);
      await harness.server.sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${account.id}, now() - interval '1 hour', '2026-02-01', '2026-02-28')`;
      expect((await loginOf(harness, login.id, cookie)).interrupted).toBe(true);
    });
  });

  test('a run of a login without a product ID records bankAccessUnconfigured', async () => {
    await withBankHarness(
      async (harness) => {
        const { cookie } = await member(harness, 'alice');
        const { id } = await createdLogin(harness, cookie);
        expect((await harness.call('POST', `/api/bank-logins/${id}/sync`, cookie)).status).toBe(202);
        await harness.server.app.runner.settle(10_000);
        expect((await loginOf(harness, id, cookie)).lastRun).toMatchObject({ result: 'bankAccessUnconfigured', reason: null });
      },
      { config: {} },
    );
  });

  test('a login shows its approval need, its last run and its tracked accounts and depots with names, kinds, results and dates', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const held = await seedHeldData(sql, alice.id, 'alice-login');
      const [second]: { id: string }[] = await sql`
        insert into accounts (account_key, bank_code, iban, currency, created_at, login_id, display_name, kind)
        values ('second-account', ${bankCode}, 'DE89370400440532013000', 'EUR', now() + interval '1 second', ${held.loginId}, 'Tagesgeld', 'savings')
        returning id`;
      const [third]: { id: string }[] = await sql`
        insert into accounts (account_key, bank_code, iban, currency, created_at, login_id, kind)
        values ('third-account', ${bankCode}, 'DE30500105170000000043', 'EUR', now() + interval '2 seconds', ${held.loginId}, null)
        returning id`;
      await sql`
        insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason)
        values (${second?.id ?? ''}, now() - interval '1 day', now(), '2026-02-01', '2026-02-28', 'failed', 'transportFailed'),
               (${second?.id ?? ''}, now(), now(), '2026-03-01', '2026-03-31', 'partial', 'accountUnavailable')`;
      await sql`
        insert into depot_statements (depot_id, statement_date, observed_at, total_minor, total_currency, holding_count)
        values (${held.depotId}, '2026-03-31', now(), 1, 'EUR', 0), (${held.depotId}, '2026-02-28', now(), 1, 'EUR', 0)`;
      await sql`
        update depots set display_name = 'Depot', last_run_at = now(), last_result = 'failed', last_reason = 'transportFailed'
        where id = ${held.depotId}`;
      const started = new Date('2026-03-01T10:00:00.000Z');
      const finished = new Date('2026-03-01T10:01:00.000Z');
      await sql`
        update bank_logins set last_run_kind = 'sync', last_run_started_at = ${started}, last_run_finished_at = ${finished},
          last_run_result = 'partial', last_run_reason = 'accountUnavailable', approval_needed_at = ${finished} where id = ${held.loginId}`;
      const login = await loginOf(harness, held.loginId, alice.cookie);
      expect<unknown>(loginResponse.parse(login)).toEqual(login);
      expect(login).toEqual({
        id: held.loginId,
        bank: 'ing',
        label: 'ING',
        credentials: 'missing',
        authHalted: false,
        approvalNeededSince: finished.toISOString(),
        webSignIn: { confirmedAt: null, dueAt: null, status: 'unknown' },
        interrupted: false,
        run: null,
        lastRun: {
          kind: 'sync',
          startedAt: started.toISOString(),
          finishedAt: finished.toISOString(),
          result: 'partial',
          reason: 'accountUnavailable',
        },
        accounts: [
          {
            id: held.accountId,
            displayName: held.accountKey,
            iban: 'DE02500105170000000000',
            kind: null,
            through: '2026-01-31',
            lastResult: 'complete',
            lastReason: null,
          },
          {
            id: second?.id,
            displayName: 'Tagesgeld',
            iban: 'DE89370400440532013000',
            kind: 'savings',
            through: null,
            lastResult: 'partial',
            lastReason: 'accountUnavailable',
          },
          {
            id: third?.id,
            displayName: 'third-account',
            iban: 'DE30500105170000000043',
            kind: null,
            through: null,
            lastResult: null,
            lastReason: null,
          },
        ],
        depots: [
          {
            id: held.depotId,
            displayName: 'Depot',
            depotNumber: '0000000045',
            through: '2026-03-31',
            lastResult: 'failed',
            lastReason: 'transportFailed',
          },
        ],
        sync: { enabled: false, time: '06:00' },
      });
      await sql`update depots set display_name = null where id = ${held.depotId}`;
      await sql`delete from depot_holdings`;
      await sql`delete from depot_statements`;
      await sql`update bank_logins set last_run_result = 'exploded' where id = ${held.loginId}`;
      const changed = await loginOf(harness, held.loginId, alice.cookie);
      expect(changed.depots[0]).toMatchObject({ displayName: 'depot-alice-login', through: null });
      expect(changed.lastRun).toMatchObject({ result: null, reason: 'accountUnavailable' });
      await sql`
        update bank_logins set last_run_kind = 'listing', last_run_finished_at = null, last_run_result = null, last_run_reason = null
        where id = ${held.loginId}`;
      expect((await loginOf(harness, held.loginId, alice.cookie)).lastRun).toEqual({
        kind: 'listing',
        startedAt: started.toISOString(),
        finishedAt: null,
        result: null,
        reason: null,
      });
      await sql`update bank_logins set last_run_started_at = null where id = ${held.loginId}`;
      expect((await loginOf(harness, held.loginId, alice.cookie)).lastRun).toBeNull();
    });
  });
});
