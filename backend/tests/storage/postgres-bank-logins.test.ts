import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { deleteLoginsWithData } from '../../src/storage/postgres-login-deletion';
import { eachTable, rowCounts, seedBareUser, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { newKey, withClient } from '../fixtures/postgres-store';
import { isLoginLockFor, withStatementHook } from '../fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const login = { username: fakeIng.userId, pin: fakeIng.pin };
const other = { username: `${fakeIng.userId}-other`, pin: fakeIng.pin };
const missingId = '00000000-0000-4000-8000-000000000000';
const createdAt = new Date('2026-03-01T09:00:00.000Z');
const notUuids = ['', 'not-a-uuid', `${missingId}x`];

interface Fixture {
  readonly db: Database;
  readonly sql: SQL;
  readonly key: CryptoKey;
  readonly logins: PostgresBankLogins;
}

async function withLogins(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      const key = await newKey();
      await withClient(database, (sql) => run({ db, sql, key, logins: new PostgresBankLogins(db, new PostgresBankCredentials(db, key)) }));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function created(logins: PostgresBankLogins, userId: string, label: string, credentials = login): Promise<string> {
  const result = await logins.create(userId, { bankCode: ing, label, credentials }, createdAt);
  if (result.kind !== 'created') throw new Error('not created');
  return result.id;
}

async function loginCount(sql: SQL): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from bank_logins`;
  return row?.n ?? -1;
}

async function listingCount(sql: SQL): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from bank_login_listing`;
  return row?.n ?? -1;
}

async function seedListing(sql: SQL, loginId: string): Promise<void> {
  await sql`
    insert into bank_login_listing (login_id, position, entry_kind, iban, currency, bank_kind, supported, listed_at)
    values (${loginId}, 1, 'account', 'DE02500105170000000000', 'EUR', 'checking', true, now())`;
}

async function waitForLockWaiters(sql: SQL, count: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [row]: { n: number }[] = await sql`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= count) return;
    await Bun.sleep(20);
  }
  throw new Error('lock waiters missing');
}

describe.skipIf(!databaseAvailable)('postgres bank logins', () => {
  test('create a login with stored credentials and no tracked items', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const id = await created(logins, alice, 'Girokonto');
      expect(await sql`select login_key, bank_code, label, user_id from bank_logins where id = ${id}`).toEqual([
        { login_key: id, bank_code: ing, label: 'Girokonto', user_id: alice },
      ]);
      expect(await logins.state(alice, id)).toEqual({
        id,
        bankCode: ing,
        label: 'Girokonto',
        credentials: 'stored',
        authHalted: false,
        approvalNeededSince: null,
        webSignInConfirmedAt: createdAt,
        interrupted: false,
        lastRun: null,
        accounts: [],
        depots: [],
      });
      expect(await sql`select web_sign_in_confirmed_at as confirmed, updated_at as updated from bank_logins where id = ${id}`).toEqual([
        { confirmed: createdAt, updated: createdAt },
      ]);
    });
  });

  test('create nothing when the user already stores the username for that bank', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      await created(logins, alice, 'First');
      expect(await logins.create(alice, { bankCode: ing, label: 'Second', credentials: login }, createdAt)).toEqual({
        kind: 'loginDuplicate',
      });
      expect(await loginCount(sql)).toBe(1);
      await created(logins, alice, 'Second', other);
      await created(logins, await seedBareUser(sql, 'bob'), 'Bob', login);
      expect(await loginCount(sql)).toBe(3);
    });
  });

  test('refuse one of two concurrent creates of the same username', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const connection = await sql.reserve();
      let creates: Promise<{ readonly kind: string }>[] = [];
      try {
        await connection`begin`;
        await connection`select id from users where id = ${alice} for update`;
        creates = [
          logins.create(alice, { bankCode: ing, label: 'First', credentials: login }, createdAt),
          logins.create(alice, { bankCode: ing, label: 'Second', credentials: login }, createdAt),
        ];
        await waitForLockWaiters(sql, 2);
      } finally {
        await connection`rollback`;
        connection.release();
        await Promise.allSettled(creates);
      }
      expect((await Promise.all(creates)).map((result) => result.kind).sort()).toEqual(['created', 'loginDuplicate']);
      expect(await loginCount(sql)).toBe(1);
    });
  }, 15000);

  test('create nothing and answer notFound for a user that does not exist', async () => {
    await withLogins(async ({ sql, logins }) => {
      const gone = await seedBareUser(sql, 'gone');
      await sql`delete from users where id = ${gone}`;
      expect(await logins.create(gone, { bankCode: ing, label: 'Gone', credentials: login }, createdAt)).toEqual({ kind: 'notFound' });
      for (const id of notUuids) {
        expect(await logins.create(id, { bankCode: ing, label: 'Bad', credentials: login }, createdAt)).toEqual({ kind: 'notFound' });
      }
      expect(await loginCount(sql)).toBe(0);
    });
  });

  test('list only the user own logins, oldest first', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const first = await created(logins, alice, 'Zweitbank', other);
      const second = await created(logins, alice, 'Hauptbank');
      const third = await created(logins, alice, 'Aaa', { username: `${fakeIng.userId}-third`, pin: fakeIng.pin });
      await created(logins, bob, 'Bob');
      await sql`update bank_logins set created_at = '2026-01-01T00:00:00Z' where id = ${third}`;
      await sql`update bank_logins set created_at = '2026-01-02T00:00:00Z' where id = ${first}`;
      await sql`update bank_logins set created_at = '2026-01-03T00:00:00Z' where id = ${second}`;
      expect((await logins.list(alice)).map((state) => [state.id, state.label])).toEqual([
        [third, 'Aaa'],
        [first, 'Zweitbank'],
        [second, 'Hauptbank'],
      ]);
      expect(await logins.list(await seedBareUser(sql, 'carol'))).toEqual([]);
      for (const id of notUuids) expect(await logins.list(id)).toEqual([]);
    });
  });

  test('show the live check login as held, labelled ING and without credentials', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const [row]: { id: string }[] = await sql`
        insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
        values (${ing}, ${ing}, true, now(), ${alice}) returning id`;
      expect(await logins.list(alice)).toEqual([
        {
          id: row?.id ?? '',
          bankCode: ing,
          label: 'ING',
          credentials: 'missing',
          authHalted: true,
          approvalNeededSince: null,
          webSignInConfirmedAt: null,
          interrupted: false,
          lastRun: null,
          accounts: [],
          depots: [],
        },
      ]);
    });
  });

  test('answer the held bank code only for the holder, never for an admin or another user', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const admin = await seedBareUser(sql, 'admin');
      await sql`update users set is_admin = true where id = ${admin}`;
      const id = await created(logins, alice, 'Alice');
      const [unheld]: { id: string }[] = await sql`
        insert into bank_logins (login_key, bank_code, updated_at) values ('unheld', ${ing}, now()) returning id`;
      const otherBank = crypto.randomUUID();
      await sql`insert into bank_logins (id, login_key, bank_code, user_id, updated_at) values (${otherBank}, ${otherBank}, '12345678', ${alice}, now())`;
      expect(await logins.heldBankCode(alice, id)).toBe(ing);
      expect(await logins.heldBankCode(alice, otherBank)).toBe('12345678');
      expect(await logins.heldBankCode(admin, id)).toBeUndefined();
      expect(await logins.heldBankCode(await seedBareUser(sql, 'bob'), id)).toBeUndefined();
      expect(await logins.heldBankCode(alice, unheld?.id ?? '')).toBeUndefined();
      expect(await logins.heldBankCode(alice, missingId)).toBeUndefined();
      for (const bad of [...notUuids, id.toUpperCase()]) {
        expect(await logins.heldBankCode(alice, bad)).toBeUndefined();
        expect(await logins.heldBankCode(bad, id)).toBeUndefined();
        expect(await logins.state(alice, bad)).toBeUndefined();
        expect(await logins.rename(alice, bad, 'x')).toBe('notFound');
        expect(await logins.remove(alice, bad)).toBe('notFound');
      }
      expect(await logins.state(admin, id)).toBeUndefined();
      expect(await logins.state(alice, missingId)).toBeUndefined();
    });
  });

  test('rename only the holder login', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const id = await created(logins, alice, 'Before');
      expect(await logins.rename(bob, id, 'Stolen')).toBe('notFound');
      expect(await logins.rename(alice, missingId, 'Missing')).toBe('notFound');
      expect(await logins.rename(alice, id, 'After')).toBe('done');
      expect((await logins.state(alice, id))?.label).toBe('After');
    });
  });

  test('report tracked accounts and depots with their names, results and dates', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      const [second]: { id: string }[] = await sql`
        insert into accounts (account_key, bank_code, iban, currency, created_at, login_id, display_name, kind)
        values ('second-account', ${ing}, 'DE89370400440532013000', 'EUR', now() + interval '1 second', ${held.loginId}, 'Tagesgeld', 'savings')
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
      const state = await logins.state(alice, held.loginId);
      expect(state?.accounts).toEqual([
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
          id: second?.id ?? '',
          displayName: 'Tagesgeld',
          iban: 'DE89370400440532013000',
          kind: 'savings',
          through: null,
          lastResult: 'partial',
          lastReason: 'accountUnavailable',
        },
      ]);
      expect(state?.depots).toEqual([
        {
          id: held.depotId,
          displayName: 'Depot',
          depotNumber: '0000000045',
          through: '2026-03-31',
          lastResult: 'failed',
          lastReason: 'transportFailed',
        },
      ]);
      await sql`update depots set display_name = null where id = ${held.depotId}`;
      await sql`delete from depot_holdings`;
      await sql`delete from depot_statements`;
      expect((await logins.state(alice, held.loginId))?.depots[0]).toMatchObject({ displayName: 'depot-alice-login', through: null });
    });
  });

  test('report the last run, the approval need and an unreadable credential', async () => {
    await withLogins(async ({ db, sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const id = await created(logins, alice, 'Alice');
      const started = new Date('2026-03-01T10:00:00.000Z');
      const finished = new Date('2026-03-01T10:01:00.000Z');
      await sql`
        update bank_logins set last_run_kind = 'sync', last_run_started_at = ${started}, last_run_finished_at = ${finished},
          last_run_result = 'partial', last_run_reason = 'accountUnavailable', approval_needed_at = ${finished} where id = ${id}`;
      expect(await logins.state(alice, id)).toMatchObject({
        approvalNeededSince: finished,
        lastRun: { kind: 'sync', startedAt: started, finishedAt: finished, result: 'partial', reason: 'accountUnavailable' },
      });
      await sql`update bank_logins set last_run_kind = 'listing', last_run_finished_at = null, last_run_result = null, last_run_reason = null where id = ${id}`;
      expect((await logins.state(alice, id))?.lastRun).toEqual({
        kind: 'listing',
        startedAt: started,
        finishedAt: null,
        result: null,
        reason: null,
      });
      await sql`update bank_logins set last_run_started_at = null where id = ${id}`;
      expect((await logins.state(alice, id))?.lastRun).toBeNull();
      const rotated = new PostgresBankLogins(db, new PostgresBankCredentials(db, await newKey()));
      expect((await rotated.state(alice, id))?.credentials).toBe('unreadable');
    });
  });

  test('report the stored web sign-in confirmation', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const id = await created(logins, alice, 'Alice');
      const confirmed = new Date('2026-04-01T08:00:00.000Z');
      await sql`update bank_logins set web_sign_in_confirmed_at = ${confirmed} where id = ${id}`;
      expect((await logins.state(alice, id))?.webSignInConfirmedAt).toEqual(confirmed);
      await sql`update bank_logins set web_sign_in_confirmed_at = null where id = ${id}`;
      expect((await logins.state(alice, id))?.webSignInConfirmedAt).toBeNull();
    });
  });

  test('report interrupted for an open journal or an unfinished account run', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      expect((await logins.state(alice, held.loginId))?.interrupted).toBe(false);
      await sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
      expect((await logins.state(alice, held.loginId))?.interrupted).toBe(true);
      await sql`update bank_logins set run_started_at = null where id = ${held.loginId}`;
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${held.accountId}, now() - interval '1 hour', '2026-02-01', '2026-02-28')`;
      expect((await logins.state(alice, held.loginId))?.interrupted).toBe(true);
    });
  });

  test('remove the login with its credentials, accounts, depots, listing and history', async () => {
    await withLogins(async ({ sql, key, db, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const held = await seedHeldData(sql, alice, 'alice-login');
      const kept = await seedHeldData(sql, bob, 'bob-login');
      const credentials = new PostgresBankCredentials(db, key);
      expect(await credentials.save(held.loginId, login, createdAt)).toBe('saved');
      await seedListing(sql, held.loginId);
      await seedListing(sql, kept.loginId);
      expect(await logins.remove(bob, held.loginId)).toBe('notFound');
      expect(await rowCounts(sql)).toEqual(eachTable(2));
      expect(await logins.remove(alice, held.loginId)).toBe('done');
      expect(await rowCounts(sql)).toEqual(eachTable(1));
      expect(await listingCount(sql)).toBe(1);
      expect(await sql`select login_key from bank_logins`).toEqual([{ login_key: 'bob-login' }]);
      expect(await credentials.state(held.loginId)).toBe('missing');
      expect(await logins.remove(alice, held.loginId)).toBe('notFound');
      expect(await sql`select id from users order by username`).toEqual([{ id: alice }, { id: bob }]);
    });
  });

  test('remove the login and keep an account another user co-owns detached, deleting one only a viewer shares', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const joint = await seedHeldData(sql, alice, 'alice-login');
      const viewed = await seedHeldData(sql, alice, 'alice-second');
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob}, 'owner')`;
      await sql`insert into account_access (account_id, user_id, role) values (${viewed.accountId}, ${bob}, 'viewer')`;
      expect(await logins.remove(alice, joint.loginId)).toBe('done');
      expect(await logins.remove(alice, viewed.loginId)).toBe('done');
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select account_id, user_id, role from account_access`).toEqual([
        { account_id: joint.accountId, user_id: bob, role: 'owner' },
      ]);
      expect(await rowCounts(sql)).toEqual(
        eachTable(1, { bank_logins: 0, depots: 0, depot_access: 0, depot_statements: 0, depot_holdings: 0 }),
      );
    });
  });

  test('deleting logins refuses a repeatable read transaction with stateWriteFailed and deletes nothing', async () => {
    await withLogins(async ({ db, sql }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      const deletion = db.transaction((tx) => deleteLoginsWithData(tx, [held.loginId]), { isolationLevel: 'repeatable read' });
      await expect(deletion).rejects.toMatchObject({ reason: 'stateWriteFailed' });
      expect(await rowCounts(sql)).toEqual(eachTable(1));
    });
  });

  test('deleting a login without a holder detaches every account that has an owner', async () => {
    await withLogins(async ({ db, sql }) => {
      const alice = await seedBareUser(sql, 'alice');
      const owned = await seedHeldData(sql, alice, 'setup-login');
      const orphan = await seedHeldData(sql, alice, 'orphan-login');
      await sql`update accounts set login_id = ${owned.loginId} where id = ${orphan.accountId}`;
      await sql`delete from account_access where account_id = ${orphan.accountId}`;
      await sql`update bank_logins set user_id = null where id = ${owned.loginId}`;
      expect(await db.transaction((tx) => deleteLoginsWithData(tx, [owned.loginId]), { isolationLevel: 'read committed' })).toBe('done');
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: owned.accountId, login_id: null }]);
      expect(await sql`select account_id, user_id, role from account_access`).toEqual([
        { account_id: owned.accountId, user_id: alice, role: 'owner' },
      ]);
    });
  });

  test('refuse to remove while a run holds the login or an account', async () => {
    await withLogins(async ({ sql, logins }) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await seedListing(sql, held.loginId);
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await logins.remove(alice, held.loginId)).toBe('syncRunning');
      });
      await withHeldLock(sql, `finance-tracker:${held.accountKey}`, async () => {
        expect(await logins.remove(alice, held.loginId)).toBe('syncRunning');
      });
      expect(await rowCounts(sql)).toEqual(eachTable(1));
      expect(await listingCount(sql)).toBe(1);
      expect(await logins.remove(alice, held.loginId)).toBe('done');
    });
  });

  test('answer notFound when the login disappears before its lock is taken', async () => {
    await withLogins(async ({ db, sql, key }) => {
      const alice = await seedBareUser(sql, 'alice');
      const [row]: { id: string }[] = await sql`
        insert into bank_logins (login_key, bank_code, updated_at, user_id) values ('gone', ${ing}, now(), ${alice}) returning id`;
      const loginId = row?.id ?? '';
      let lockQueries = 0;
      let deletions = 0;
      const hooked = withStatementHook(db, async (statement) => {
        if (!isLoginLockFor(statement, loginId)) return;
        lockQueries += 1;
        const deleted = await sql`delete from bank_logins where id = ${loginId} returning id`;
        deletions += deleted.length;
      });
      const logins = new PostgresBankLogins(hooked, new PostgresBankCredentials(hooked, key));
      expect(await logins.remove(alice, loginId)).toBe('notFound');
      expect(lockQueries).toBe(1);
      expect(deletions).toBe(1);
      expect(await loginCount(sql)).toBe(0);
    });
  });
});
