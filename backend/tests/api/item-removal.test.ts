import { describe, expect, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresScheduledLogins } from '../../src/storage/postgres-scheduled-logins';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { ScheduledSync, type WorkerSummary } from '../../src/sync-jobs/scheduled-sync';
import {
  type BankHarness,
  expectFailure,
  listedAccount,
  listedDepot,
  listedLogin,
  type Member,
  member,
  settled,
  trackedId,
  withBankHarness,
} from '../fixtures/bank-login-api';
import { eachTable, type HeldData, rowCounts, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { waitingForLocks } from '../fixtures/held-transaction-race';
import { seedBookings } from '../fixtures/read-api-data';
import { dayMs, fakeClock } from '../fixtures/scheduled-sync';
import { databaseAvailable } from '../fixtures/test-database';

const journalStart = new Date('2026-12-06T10:00:00.000Z');

interface Joint {
  readonly alice: Member;
  readonly bob: Member;
  readonly carol: Member;
  readonly held: HeldData;
  readonly bookings: readonly string[];
}

async function jointAccount(harness: BankHarness): Promise<Joint> {
  const { sql, app } = harness.server;
  const alice = await member(harness, 'alice');
  const bob = await member(harness, 'bob');
  const carol = await member(harness, 'carol');
  const held = await seedHeldData(sql, alice.id, 'alice-login');
  const bookings = await seedBookings(sql, held.accountId, [
    { bookingDate: '2026-01-05', amountMinor: -100n },
    { bookingDate: '2026-01-06', amountMinor: -200n },
  ]);
  await sql`insert into account_access (account_id, user_id, role, granted_by) values (${held.accountId}, ${carol.id}, 'owner', ${alice.id})`;
  await sql`insert into account_access (account_id, user_id, role, granted_by) values (${held.accountId}, ${bob.id}, 'viewer', ${alice.id})`;
  const categories = new PostgresCategories(app.db);
  for (const [userId, assigned] of [
    [alice.id, bookings],
    [carol.id, bookings.slice(0, 1)],
  ] as const) {
    const created = await categories.create(userId, { name: 'Food', colour: '#1a99bf' });
    if (typeof created === 'string') throw new Error(created);
    if ((await categories.assign(userId, assigned, created.id)) !== 'done') throw new Error('no assignment');
  }
  return { alice, bob, carol, held, bookings };
}

async function accountState(harness: BankHarness, accountId: string): Promise<Record<string, unknown>> {
  const [row]: Record<string, unknown>[] = await harness.server.sql`
    select (select login_id from accounts where id = ${accountId}) as login_id,
      (select count(*)::int from accounts where id = ${accountId}) as accounts,
      (select count(*)::int from bookings where account_id = ${accountId}) as bookings,
      (select count(*)::int from sync_state where account_id = ${accountId}) as sync_state,
      (select count(*)::int from sync_runs where account_id = ${accountId}) as sync_runs,
      (select count(*)::int from account_access where account_id = ${accountId}) as access`;
  if (row === undefined) throw new Error('no state');
  return row;
}

async function accessOf(harness: BankHarness, accountId: string): Promise<string[]> {
  const rows: { user_id: string; role: string }[] = await harness.server.sql`
    select user_id, role from account_access where account_id = ${accountId}`;
  return rows.map((row) => `${row.user_id} ${row.role}`).sort();
}

async function assigned(harness: BankHarness, userId: string, accountId: string): Promise<string[]> {
  const rows: { booking_id: string }[] = await harness.server.sql`
    select c.booking_id from booking_categories c join bookings b on b.id = c.booking_id
    where c.user_id = ${userId} and b.account_id = ${accountId} order by c.booking_id`;
  return rows.map((row) => row.booking_id);
}

function remove(harness: BankHarness, cookie: string, accountId: string): Promise<Response> {
  return harness.call('DELETE', `/api/accounts/${accountId}`, cookie);
}

async function removed(response: Response): Promise<void> {
  expect(`${response.status} ${await response.text()}`).toBe('204 ');
}

const gone = { login_id: null, accounts: 0, bookings: 0, sync_state: 0, sync_runs: 0, access: 0 };

async function loginKeys(harness: BankHarness, accountId: string): Promise<{ login: string; account: string }> {
  const [keys]: { login_key: string; account_key: string }[] = await harness.server.sql`
    select l.login_key, a.account_key from accounts a join bank_logins l on l.id = a.login_id where a.id = ${accountId}`;
  return { login: `fylgja-login:${keys?.login_key ?? ''}`, account: `fylgja:${keys?.account_key ?? ''}` };
}

function scheduledSync(harness: BankHarness): () => Promise<WorkerSummary> {
  const { app } = harness.server;
  const time = fakeClock('2026-02-02T04:59:00.000Z');
  const sync = new ScheduledSync({
    runner: app.runner,
    logins: new PostgresScheduledLogins(app.db),
    clock: time.clock,
    timer: { set: () => () => {} },
    log: () => {},
  });
  sync.start();
  let day = 0;
  return async () => {
    day += 1;
    time.set(new Date('2026-02-01T05:00:00.000Z').getTime() + day * dayMs);
    await sync.tick();
    return sync.drained();
  };
}

async function historyOf(harness: BankHarness, accountId: string): Promise<Record<string, unknown>> {
  const [row]: Record<string, unknown>[] = await harness.server.sql`
    select (select login_id from accounts where id = ${accountId}) as login_id,
      (select count(*)::int from sync_runs where account_id = ${accountId}) as sync_runs,
      (select count(*)::int from sync_state where account_id = ${accountId}) as sync_state,
      (select count(*)::int from bookings where account_id = ${accountId}) as bookings,
      (select count(*)::int from balance_snapshots where account_id = ${accountId}) as balance_snapshots`;
  if (row === undefined) throw new Error('no history');
  return row;
}

describe.skipIf(!databaseAvailable)('item removal', () => {
  test('removing an account or a depot deletes its history and nothing else; a run or a held sync lock refuses it', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const { cookie } = await member(harness, 'alice');
      const other = await seedHeldData(sql, (await member(harness, 'bob')).id, 'other-login');
      const loginId = await listedLogin(harness, cookie, [
        listedAccount(fakeIng.iban),
        listedAccount(fakeExtraAccounts.listed.iban, { bankKind: null }),
        listedAccount(fakeExtraAccounts.discovered.iban, { supported: false }),
        listedDepot('0000000045'),
      ]);
      const accountId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, { iban: fakeIng.iban, displayName: 'Giro' }),
      );
      const depotId = await trackedId(
        await harness.call('POST', `/api/bank-logins/${loginId}/depots`, cookie, { depotNumber: '45', displayName: 'Depot' }),
      );
      const keys = await loginKeys(harness, accountId);
      const [row]: { account_key: string }[] = await sql`select account_key from accounts where id = ${accountId}`;
      const window = syncWindow(null, accountDay(fakeNow()));
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: row?.account_key ?? '', ...window }).exchange);
      expect((await harness.call('POST', `/api/bank-logins/${loginId}/sync`, cookie)).status).toBe(202);
      await settled(harness, loginId, cookie);
      expect(await rowCounts(sql)).toMatchObject({ accounts: 2, sync_runs: 2, balance_snapshots: 2, closing_balances: 2, sync_state: 2 });
      expect((await rowCounts(sql)).bookings).toBeGreaterThan(1);
      const gate = Promise.withResolvers<void>();
      harness.use(async () => {
        await gate.promise;
        throw new Error('offline');
      });
      try {
        expect((await harness.call('POST', `/api/bank-logins/${loginId}/listing`, cookie)).status).toBe(202);
        await expectFailure(await remove(harness, cookie, accountId), 409, 'runInProgress');
        await expectFailure(await harness.call('DELETE', `/api/depots/${depotId}`, cookie), 409, 'runInProgress');
        await expectFailure(
          await harness.call('POST', `/api/bank-logins/${loginId}/accounts`, cookie, {
            iban: fakeExtraAccounts.listed.iban,
            displayName: 'x',
            kind: 'savings',
          }),
          409,
          'runInProgress',
        );
        await expectFailure(
          await harness.call('POST', `/api/bank-logins/${loginId}/depots`, cookie, { depotNumber: '46', displayName: 'x' }),
          409,
          'runInProgress',
        );
      } finally {
        gate.resolve();
      }
      await settled(harness, loginId, cookie);
      await withHeldLock(sql, keys.login, async () => {
        await expectFailure(await remove(harness, cookie, accountId), 409, 'syncRunning');
        await expectFailure(await harness.call('DELETE', `/api/depots/${depotId}`, cookie), 409, 'syncRunning');
      });
      await withHeldLock(sql, keys.account, async () => {
        await expectFailure(await remove(harness, cookie, accountId), 409, 'syncRunning');
      });
      expect(await rowCounts(sql)).toMatchObject({ accounts: 2, depots: 2 });
      await removed(await remove(harness, cookie, accountId));
      await removed(await harness.call('DELETE', `/api/depots/${depotId}`, cookie));
      await expectFailure(await harness.call('GET', `/api/accounts/${accountId}/bookings`, cookie), 404, 'notFound');
      await expectFailure(await harness.call('GET', `/api/depots/${depotId}/latest`, cookie), 404, 'notFound');
      await expectFailure(await remove(harness, cookie, accountId), 404, 'notFound');
      await expectFailure(await harness.call('DELETE', `/api/depots/${depotId}`, cookie), 404, 'notFound');
      expect(await rowCounts(sql)).toEqual(eachTable(1, { bank_logins: 2 }));
      expect(await sql`select id from accounts`).toEqual([{ id: other.accountId }]);
      expect(await sql`select id from depots`).toEqual([{ id: other.depotId }]);
      const listing = (await (await harness.call('GET', `/api/bank-logins/${loginId}/listing`, cookie)).json()) as {
        entries: { tracked: boolean }[];
      };
      expect(listing.entries.map((entry) => entry.tracked)).toEqual([false, false, false, false]);
    });
  });

  test("the holder's DELETE detaches a joint account with its history and the co-owner's assignments, and the last owner's deletes it", async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const { alice, bob, carol, held, bookings } = await jointAccount(harness);
      const before = await accountState(harness, held.accountId);
      expect(before.login_id).toBe(held.loginId);
      await removed(await remove(harness, alice.cookie, held.accountId.toUpperCase()));
      expect(await accountState(harness, held.accountId)).toEqual({ ...before, login_id: null, access: 2 });
      expect(await accessOf(harness, held.accountId)).toEqual([`${bob.id} viewer`, `${carol.id} owner`].sort());
      expect(await assigned(harness, alice.id, held.accountId)).toEqual([]);
      expect(await assigned(harness, carol.id, held.accountId)).toEqual(bookings.slice(0, 1));
      expect(await sql`select count(*)::int as n from bank_logins where id = ${held.loginId}`).toEqual([{ n: 1 }]);
      expect(await sql`select count(*)::int as n from accounts where login_id = ${held.loginId}`).toEqual([{ n: 0 }]);
      await expectFailure(await harness.call('GET', `/api/accounts/${held.accountId}/bookings`, alice.cookie), 404, 'notFound');
      expect((await harness.call('GET', `/api/accounts/${held.accountId}/bookings`, carol.cookie)).status).toBe(200);
      for (const id of [held.accountId, held.accountId.toUpperCase()])
        await removed(await harness.call('PATCH', `/api/accounts/${id}`, carol.cookie, {}));
      await expectFailure(await remove(harness, bob.cookie, held.accountId), 404, 'notFound');
      await expectFailure(await remove(harness, alice.cookie, held.accountId), 404, 'notFound');
      await removed(await remove(harness, carol.cookie, held.accountId));
      expect(await accountState(harness, held.accountId)).toEqual(gone);
      expect(await rowCounts(sql)).toMatchObject({ bank_logins: 1, accounts: 0, account_access: 0 });
    });
  });

  test("an account's pending entries count until the holder's DELETE detaches it, because no sync replaces them any more", async () => {
    await withBankHarness(async (harness) => {
      const { alice, carol, held } = await jointAccount(harness);
      const today = accountDay(fakeNow());
      const read = async (path: string) => (await harness.call('GET', path, carol.cookie)).json();
      const pendingFigures = async () => {
        const listed = (await read('/api/transactions')) as { counts: { pending: number } };
        const spent = (await read(`/api/spending?from=${today}&to=${today}&pending=true`)) as {
          totals: { pending: boolean; spentMinor: string }[];
        };
        const overview = (await read('/api/overview')) as { banks: { items: { id: string; afterPending: unknown }[] }[] };
        const item = overview.banks.flatMap((bank) => bank.items).find(({ id }) => id === held.accountId);
        return {
          listed: listed.counts.pending,
          spent: spent.totals.filter(({ pending }) => pending).map(({ spentMinor }) => spentMinor),
          afterPending: item?.afterPending,
        };
      };
      expect(await pendingFigures()).toEqual({ listed: 1, spent: ['500'], afterPending: { amountMinor: '99500', currency: 'EUR' } });
      await removed(await remove(harness, alice.cookie, held.accountId));
      expect(await pendingFigures()).toEqual({ listed: 0, spent: [], afterPending: null });
    });
  });

  test("a co-owner's DELETE drops only their row and assignments and leaves the account on the holder's login", async () => {
    await withBankHarness(async (harness) => {
      const { app, sql } = harness.server;
      const { alice, bob, carol, held, bookings } = await jointAccount(harness);
      const dave = await member(harness, 'dave');
      await sql`insert into account_access (account_id, user_id, role, granted_by) values (${held.accountId}, ${dave.id}, 'owner', ${alice.id})`;
      const categories = new PostgresCategories(app.db);
      const food = await categories.create(dave.id, { name: 'Food', colour: '#1a99bf' });
      if (typeof food === 'string') throw new Error(food);
      expect(await categories.assign(dave.id, bookings, food.id)).toBe('done');
      const before = await accountState(harness, held.accountId);
      await removed(await remove(harness, carol.cookie, held.accountId.toUpperCase()));
      expect(await accountState(harness, held.accountId)).toEqual({ ...before, access: 3 });
      expect(await assigned(harness, carol.id, held.accountId)).toEqual([]);
      const edits = new PostgresTrackedItemEdits(app.db);
      expect(await edits.removeAccount(dave.id.toUpperCase(), held.accountId.toUpperCase())).toBe('done');
      expect(await accountState(harness, held.accountId)).toEqual({ ...before, access: 2 });
      expect(await accessOf(harness, held.accountId)).toEqual([`${alice.id} owner`, `${bob.id} viewer`].sort());
      expect(await assigned(harness, dave.id, held.accountId)).toEqual([]);
      expect(await assigned(harness, alice.id, held.accountId)).toEqual([...bookings].sort());
    });
  });

  test("the last owner's DELETE deletes the account with its history and every viewer's row, also when it has no login", async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const held = await seedHeldData(sql, alice.id, 'alice-login');
      const loose = await seedHeldData(sql, alice.id, 'loose-login');
      await sql`insert into account_access (account_id, user_id, role) values (${held.accountId}, ${bob.id}, 'viewer')`;
      await removed(await remove(harness, alice.cookie, held.accountId));
      expect(await accountState(harness, held.accountId)).toEqual(gone);
      await sql`update accounts set login_id = null where id = ${loose.accountId}`;
      const listed = (await (await harness.call('GET', '/api/accounts', alice.cookie)).json()) as { items: Record<string, unknown>[] };
      expect(listed.items.filter((item) => item.kind === 'account').map((item) => [item.id, item.loginId])).toEqual([
        [loose.accountId, null],
      ]);
      await removed(await remove(harness, alice.cookie, loose.accountId));
      expect(await rowCounts(sql)).toEqual(
        eachTable(0, { bank_logins: 2, depots: 2, depot_access: 2, depot_statements: 2, depot_holdings: 2 }),
      );
    });
  });

  test("a detach closes the account's unfinished run as interrupted and leaves the login journal, its halt and other runs alone", async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const { alice, held } = await jointAccount(harness);
      await sql`update bank_logins set run_started_at = ${journalStart}, auth_halted = false where id = ${held.loginId}`;
      await sql`insert into sync_runs (account_id, started_at, window_from, window_to) values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
      const [sibling]: { id: string }[] = await sql`
        insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
        values ('alice-sibling', '50010517', 'DE89370400440532013000', 'EUR', now(), ${held.loginId}) returning id`;
      await sql`insert into account_access (account_id, user_id, role) values (${sibling?.id ?? ''}, ${alice.id}, 'owner')`;
      await sql`insert into sync_runs (account_id, started_at, window_from, window_to) values (${sibling?.id ?? ''}, now(), '2026-02-01', '2026-02-28')`;
      await removed(await remove(harness, alice.cookie, held.accountId));
      expect(await sql`select result, reason, finished_at from sync_runs where account_id = ${sibling?.id ?? ''}`).toEqual([
        { result: null, reason: null, finished_at: null },
      ]);
      expect(
        await sql`select result, reason from sync_runs where account_id = ${held.accountId} and result is distinct from 'complete'`,
      ).toEqual([{ result: 'interrupted', reason: 'interruptedRun' }]);
      expect(await sql`select count(*)::int as n from sync_runs where account_id = ${held.accountId} and finished_at is null`).toEqual([
        { n: 0 },
      ]);
      expect(await sql`select run_started_at, auth_halted from bank_logins where id = ${held.loginId}`).toEqual([
        { run_started_at: journalStart, auth_halted: false },
      ]);
    });
  });

  test('a viewer or a stranger gets 404 before any sync lock, and a busy login or account refuses the holder and the co-owner with syncRunning', async () => {
    await withBankHarness(async (harness) => {
      const { sql } = harness.server;
      const { alice, bob, carol, held } = await jointAccount(harness);
      const dave = await member(harness, 'dave');
      const keys = await loginKeys(harness, held.accountId);
      const before = await accountState(harness, held.accountId);
      const rows = await accessOf(harness, held.accountId);
      for (const key of [keys.login, keys.account])
        await withHeldLock(sql, key, async () => {
          await expectFailure(await remove(harness, bob.cookie, held.accountId), 404, 'notFound');
          await expectFailure(await remove(harness, dave.cookie, held.accountId), 404, 'notFound');
        });
      await withHeldLock(sql, keys.login, async () => {
        await expectFailure(await remove(harness, alice.cookie, held.accountId), 409, 'syncRunning');
        await expectFailure(await remove(harness, carol.cookie, held.accountId), 409, 'syncRunning');
      });
      await withHeldLock(sql, keys.account, async () => {
        await expectFailure(await remove(harness, alice.cookie, held.accountId), 409, 'syncRunning');
      });
      expect(await accountState(harness, held.accountId)).toEqual(before);
      expect(await accessOf(harness, held.accountId)).toEqual(rows);
      await removed(await remove(harness, alice.cookie, held.accountId));
      await withHeldLock(sql, keys.account, async () => {
        await expectFailure(await remove(harness, carol.cookie, held.accountId), 409, 'syncRunning');
      });
      expect(await accessOf(harness, held.accountId)).toContain(`${carol.id} owner`);
    });
  });

  test.each(['login deletion', 'user deletion'] as const)(
    "the holder's %s keeps a joint account detached for its co-owner and deletes a sole-owned one",
    async (deletion) => {
      await withBankHarness(async (harness) => {
        const { sql } = harness.server;
        const { alice, bob, carol, held, bookings } = await jointAccount(harness);
        const root = await member(harness, 'root', true);
        const [sole]: { id: string }[] = await sql`
          insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
          values ('alice-sole', '50010517', 'DE89370400440532013000', 'EUR', now(), ${held.loginId}) returning id`;
        await sql`insert into account_access (account_id, user_id, role) values (${sole?.id ?? ''}, ${alice.id}, 'owner')`;
        await sql`insert into account_access (account_id, user_id, role) values (${sole?.id ?? ''}, ${carol.id}, 'viewer')`;
        await sql`insert into sync_runs (account_id, started_at, window_from, window_to) values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
        const response =
          deletion === 'login deletion'
            ? await harness.call('DELETE', `/api/bank-logins/${held.loginId}`, alice.cookie)
            : await harness.call('DELETE', `/api/admin/users/${alice.id}`, root.cookie);
        await removed(response);
        expect(await sql`select id, login_id from accounts`).toEqual([{ id: held.accountId, login_id: null }]);
        expect(await accessOf(harness, held.accountId)).toEqual([`${bob.id} viewer`, `${carol.id} owner`].sort());
        expect(await assigned(harness, carol.id, held.accountId)).toEqual(bookings.slice(0, 1));
        expect(await assigned(harness, alice.id, held.accountId)).toEqual([]);
        expect(await sql`select count(*)::int as n from sync_runs where account_id = ${held.accountId} and finished_at is null`).toEqual([
          { n: 0 },
        ]);
        expect(await sql`select count(*)::int as n from bank_logins where id = ${held.loginId}`).toEqual([{ n: 0 }]);
      });
    },
  );

  test("the holder's detach and a scheduled sync of the login serialize, and the run never reads the detached account", async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const bob = await member(harness, 'bob');
      const loginId = await listedLogin(harness, alice.cookie, [
        listedAccount(fakeIng.iban),
        listedAccount(fakeExtraAccounts.listed.iban, { bankKind: null }),
      ]);
      const accounts = `/api/bank-logins/${loginId}/accounts`;
      const giro = await trackedId(await harness.call('POST', accounts, alice.cookie, { iban: fakeIng.iban, displayName: 'Giro' }));
      const joint = await trackedId(
        await harness.call('POST', accounts, alice.cookie, { iban: fakeExtraAccounts.listed.iban, displayName: 'Joint', kind: 'savings' }),
      );
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${joint}, ${bob.id}, 'owner')`;
      await harness.server.sql`update bank_logins set sync_enabled = true where id = ${loginId}`;
      const pass = scheduledSync(harness);
      const { runner } = harness.server.app;
      const gate = Promise.withResolvers<void>();
      harness.use(async () => {
        await gate.promise;
        throw new Error('offline');
      });
      const running = pass();
      try {
        for (let attempt = 0; attempt < 200 && runner.running(loginId) === undefined; attempt += 1) await Bun.sleep(5);
        expect(runner.running(loginId)?.kind).toBe('sync');
        await expectFailure(await remove(harness, alice.cookie, joint), 409, 'runInProgress');
        expect(await harness.server.sql`select login_id from accounts where id = ${joint}`).toEqual([{ login_id: loginId }]);
      } finally {
        gate.resolve();
      }
      expect(await running).toEqual({ started: 1, skipped: 0 });
      await settled(harness, loginId, alice.cookie);
      const before = await historyOf(harness, joint);
      const holder = await harness.server.sql.reserve();
      try {
        await holder`begin`;
        await holder`select id from accounts where id = ${joint} for update`;
        const detaching = remove(harness, alice.cookie, joint);
        await waitingForLocks(harness.server.sql, 1);
        expect(await pass()).toEqual({ started: 0, skipped: 1 });
        expect(runner.running(loginId)).toBeUndefined();
        await holder`commit`;
        await removed(await detaching);
      } finally {
        holder.release();
      }
      expect(await historyOf(harness, joint)).toEqual({ ...before, login_id: null });
      const [keys]: { account_key: string }[] = await harness.server.sql`select account_key from accounts where id = ${giro}`;
      const window = syncWindow(null, accountDay(fakeNow()));
      harness.use(fakeIngBank('initial', 'mt940', { accountKey: keys?.account_key ?? '', ...window }).exchange);
      expect(await pass()).toEqual({ started: 1, skipped: 0 });
      expect(await settled(harness, loginId, alice.cookie)).toMatchObject({
        lastRun: { kind: 'sync', result: 'complete' },
        accounts: [{ id: giro, lastResult: 'complete' }],
      });
      expect(await historyOf(harness, joint)).toEqual({ ...before, login_id: null });
      expect(await historyOf(harness, giro)).toMatchObject({ login_id: loginId, sync_state: 1 });
    });
  });
});
