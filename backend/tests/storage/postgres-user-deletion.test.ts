import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { ValidationError } from '../../src/banking/fints/checks';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { PostgresManualBanks } from '../../src/storage/postgres-manual-banks';
import { PostgresManualEntries } from '../../src/storage/postgres-manual-entries';
import { PostgresUserAdminStore } from '../../src/storage/postgres-user-admin';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { eachTable, heldTables, rowCounts, seedBareUser, seedHeldData, withHeldLock } from '../fixtures/held-data';
import { outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { at, createdAccount, createdBank, type ManualFixture, rowCount, seedEntries, withManualData } from '../fixtures/manual-data';
import { withClient } from '../fixtures/postgres-store';
import { seedBookings } from '../fixtures/read-api-data';
import { beforeSelect } from '../fixtures/select-hook';
import { categoryOf, insertAccess, withShares } from '../fixtures/share-data';
import { isLoginLockFor, withStatementHook } from '../fixtures/statement-hook';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';
import { deletionWhileWriteOpen, writeWhileDeletionOpen } from '../fixtures/user-lock-race';

const perLogin = eachTable(1);

async function withDeletion(run: (db: Database, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(db, sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

const readCommitted = { isolationLevel: 'read committed' } as const;

function remove(db: Database, userId: string): Promise<'done' | 'syncRunning'> {
  return db.transaction((tx) => deleteUserWithData(tx, userId), readCommitted);
}

async function everyRow(sql: SQL): Promise<Record<string, unknown[]>> {
  const rows: Record<string, unknown[]> = {};
  for (const table of [...heldTables, 'users', 'booking_categories', 'bank_login_listing'])
    rows[table] = await sql.unsafe(`select to_jsonb(t)::text as row from ${table} t order by 1`);
  return rows;
}

function ownerlessAccounts(sql: SQL): Promise<{ id: string }[]> {
  return sql`
    select id from accounts a
    where not exists (select 1 from account_access x where x.account_id = a.id and x.role = 'owner')`;
}

async function userIds(sql: SQL): Promise<string[]> {
  return (await sql`select id from users order by username`).map((row: { id: string }) => row.id);
}

describe.skipIf(!databaseAvailable)('deleteUserWithData', () => {
  test('deletes the user, their login and everything on it and keeps the other user data', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      await seedHeldData(sql, alice, 'alice-login');
      const kept = await seedHeldData(sql, bob, 'bob-login');
      await sql`insert into account_access (account_id, user_id, role) values (${kept.accountId}, ${alice}, 'viewer')`;
      await sql`
        insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
        values (${Buffer.from('alice-token')}, ${alice}, now(), now(), now() + interval '1 day')`;
      expect(await rowCounts(sql)).toEqual(eachTable(2, { account_access: 3 }));
      expect(await remove(db, alice)).toBe('done');
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await userIds(sql)).toEqual([bob]);
      expect(await sql`select login_key, user_id from bank_logins`).toEqual([{ login_key: 'bob-login', user_id: bob }]);
      expect(await sql`select account_id, user_id from account_access`).toEqual([{ account_id: kept.accountId, user_id: bob }]);
      expect(await sql`select count(*)::int as n from sessions`).toEqual([{ n: 0 }]);
    });
  });

  test('deleting the holder keeps a joint account for its co-owner, detached', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const joint = await seedHeldData(sql, alice, 'alice-login');
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob}, 'owner')`;
      expect(await remove(db, alice)).toBe('done');
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select user_id from account_access`).toEqual([{ user_id: bob }]);
      expect(await rowCounts(sql)).toEqual(
        eachTable(1, { bank_logins: 0, depots: 0, depot_access: 0, depot_statements: 0, depot_holdings: 0 }),
      );
    });
  });

  test('deletes a detached account the user alone owned and keeps one another user co-owns', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const carol = await seedBareUser(sql, 'carol');
      const sole = await seedHeldData(sql, bob, 'bob-login');
      const joint = await seedHeldData(sql, carol, 'carol-login');
      await sql`insert into account_access (account_id, user_id, role) values (${sole.accountId}, ${alice}, 'owner')`;
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${alice}, 'owner')`;
      await sql`delete from account_access where user_id in (${bob}, ${carol})`;
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob}, 'owner')`;
      await sql`insert into account_access (account_id, user_id, role) values (${sole.accountId}, ${carol}, 'viewer')`;
      await sql`update accounts set login_id = null`;
      expect(await remove(db, alice)).toBe('done');
      expect(await sql`select id, login_id from accounts`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select account_id, user_id from account_access`).toEqual([{ account_id: joint.accountId, user_id: bob }]);
      expect(await sql`select count(*)::int as n from bookings where account_id = ${sole.accountId}`).toEqual([{ n: 0 }]);
      expect(await sql`select count(*)::int as n from bookings where account_id = ${joint.accountId}`).toEqual([{ n: 1 }]);
    });
  });

  test.each(['helper', 'admin store'] as const)(
    'the %s deletes a detached account the user alone owned when given the user id in uppercase',
    async (caller) => {
      await withDeletion(async (db, sql) => {
        const alice = await seedBareUser(sql, 'alice');
        const bob = await seedBareUser(sql, 'bob');
        const sole = await seedHeldData(sql, bob, 'bob-login');
        await sql`update account_access set user_id = ${alice} where account_id = ${sole.accountId}`;
        await sql`update accounts set login_id = null`;
        const upper = alice.toUpperCase();
        const result = caller === 'helper' ? await remove(db, upper) : await new PostgresUserAdminStore(db).deleteUser(upper);
        expect(result).toBe('done');
        expect(await userIds(sql)).toEqual([bob]);
        expect(await sql`select id from accounts`).toEqual([]);
        expect(await ownerlessAccounts(sql)).toEqual([]);
      });
    },
  );

  test('refuses with syncRunning and deletes nothing while a detached account it would delete is locked', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const sole = await seedHeldData(sql, bob, 'bob-login');
      await sql`update account_access set user_id = ${alice} where account_id = ${sole.accountId}`;
      await sql`update accounts set login_id = null`;
      await seedHeldData(sql, alice, 'alice-login');
      const before = await everyRow(sql);
      await withHeldLock(sql, `finance-tracker:${sole.accountKey}`, async () => {
        expect(await remove(db, alice)).toBe('syncRunning');
      });
      expect(await everyRow(sql)).toEqual(before);
      expect(await rowCounts(sql)).toEqual(eachTable(2));
      expect(await userIds(sql)).toEqual([alice, bob]);
      expect(await remove(db, alice)).toBe('done');
      expect(await rowCounts(sql)).toEqual(
        eachTable(1, {
          accounts: 0,
          sync_runs: 0,
          bookings: 0,
          pending_bookings: 0,
          balance_snapshots: 0,
          closing_balances: 0,
          sync_state: 0,
          account_access: 0,
        }),
      );
    });
  });

  test('locks the account rows and the access rows once and the logins in id order', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const bob = await seedBareUser(sql, 'bob');
      const joint = await seedHeldData(sql, alice, 'alice-login');
      await seedHeldData(sql, alice, 'alice-second');
      await sql`insert into account_access (account_id, user_id, role) values (${joint.accountId}, ${bob}, 'owner')`;
      const sole = await seedHeldData(sql, bob, 'bob-login');
      await sql`update account_access set user_id = ${alice} where account_id = ${sole.accountId}`;
      await sql`update accounts set login_id = null where id = ${sole.accountId}`;
      const statements: string[] = [];
      const hooked = beforeSelect(db, async (statement) => {
        statements.push(statement);
      });
      expect(await hooked.transaction((tx) => deleteUserWithData(tx, alice), readCommitted)).toBe('done');
      const locking = (table: string) =>
        statements.filter((statement) => statement.includes(`from "${table}"`) && statement.endsWith(' for update'));
      expect(locking('account_access')).toHaveLength(1);
      expect(locking('accounts').filter((statement) => statement.includes('"login_id" from "accounts"'))).toHaveLength(1);
      expect(locking('bank_logins').map((statement) => statement.includes('order by'))).toEqual([true]);
      expect(await sql`select id, login_id from accounts order by id`).toEqual([{ id: joint.accountId, login_id: null }]);
      expect(await sql`select user_id from account_access`).toEqual([{ user_id: bob }]);
    });
  });

  test('refuses a repeatable read transaction with stateWriteFailed and deletes nothing', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      await seedHeldData(sql, alice, 'alice-login');
      const deletion = db.transaction((tx) => deleteUserWithData(tx, alice), { isolationLevel: 'repeatable read' });
      await expect(deletion).rejects.toMatchObject({ reason: 'stateWriteFailed' });
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await userIds(sql)).toEqual([alice]);
    });
  });

  test('deletes a user who holds no login', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      expect(await remove(db, alice)).toBe('done');
      expect(await userIds(sql)).toEqual([]);
    });
  });

  test('refuses with syncRunning and deletes nothing while the login lock is held', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await remove(db, alice)).toBe('syncRunning');
      });
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await userIds(sql)).toEqual([alice]);
    });
  });

  test('refuses with syncRunning and deletes nothing while an account lock is held', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await withHeldLock(sql, `finance-tracker:${held.accountKey}`, async () => {
        expect(await remove(db, alice)).toBe('syncRunning');
      });
      expect(await rowCounts(sql)).toEqual(perLogin);
      expect(await remove(db, alice)).toBe('done');
    });
  });

  test('deletes despite an interrupted journal when no lock is held', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      const held = await seedHeldData(sql, alice, 'alice-login');
      await sql`update bank_logins set run_started_at = now() where id = ${held.loginId}`;
      await sql`
        insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${held.accountId}, now(), '2026-02-01', '2026-02-28')`;
      expect(await remove(db, alice)).toBe('done');
      expect(await rowCounts(sql)).toEqual(eachTable(0));
    });
  });

  test('treats a login that vanished before its lock as already deleted', async () => {
    await withDeletion(async (db, sql) => {
      const alice = await seedBareUser(sql, 'alice');
      await seedHeldData(sql, alice, 'alice-login');
      const [bare]: { id: string }[] = await sql`
        insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
        values ('alice-bare', '50010517', false, now(), ${alice}) returning id`;
      const bareId = bare?.id ?? '';
      let lockQueries = 0;
      let deletions = 0;
      const hooked = withStatementHook(db, async (statement) => {
        if (!isLoginLockFor(statement, bareId)) return;
        lockQueries += 1;
        const deleted = await sql`delete from bank_logins where id = ${bareId} returning id`;
        deletions += deleted.length;
      });
      expect(await hooked.transaction((tx) => deleteUserWithData(tx, alice), readCommitted)).toBe('done');
      expect(lockQueries).toBe(1);
      expect(deletions).toBe(1);
      expect(await rowCounts(sql)).toEqual(eachTable(0));
      expect(await userIds(sql)).toEqual([]);
    });
  });
});

describe.skipIf(!databaseAvailable)('deleteUserWithData racing an assignment across joint accounts', () => {
  test.each(['larger', 'smaller'] as const)(
    'deleting the holder of the %s account id while a co-owner assigns across both accounts does not deadlock',
    async (order) => {
      await withShares(async ({ sql, db, race, alice, bob, carol }) => {
        await sql`update users set is_admin = true where id = ${carol}`;
        const aliceLarger = alice.held.accountId > bob.held.accountId;
        const [deleted, kept] = aliceLarger === (order === 'larger') ? [alice, bob] : [bob, alice];
        await insertAccess(sql, 'account', deleted.held.accountId, kept.userId, 'owner', deleted.userId);
        await insertAccess(sql, 'account', kept.held.accountId, deleted.userId, 'owner', kept.userId);
        const [onDeleted] = await seedBookings(sql, deleted.held.accountId, [{ bookingDate: '2026-01-05', amountMinor: -100n }]);
        const [onKept] = await seedBookings(sql, kept.held.accountId, [{ bookingDate: '2026-01-05', amountMinor: -100n }]);
        const categories = new PostgresCategories(db);
        const deletedFood = await categoryOf(categories, deleted.userId);
        const keptFood = await categoryOf(categories, kept.userId);
        expect(await categories.assign(deleted.userId, [onDeleted ?? ''], deletedFood)).toBe('done');
        const results = await raceWhileHeld(
          race,
          (holder) =>
            holder`select 1 from booking_categories where user_id = ${deleted.userId} and booking_id = ${onDeleted ?? ''} for update`,
          (other) => new PostgresUserAdminStore(other).deleteUser(deleted.userId),
          (other) => new PostgresCategories(other).assign(kept.userId, [onKept ?? '', onDeleted ?? ''], keptFood),
        );
        expect(outcomes(results)).toEqual(['done', 'done']);
        expect(await sql`select id, login_id from accounts where id = ${deleted.held.accountId}`).toEqual([
          { id: deleted.held.accountId, login_id: null },
        ]);
        expect(await sql`select count(*)::int as n from booking_categories where user_id = ${kept.userId}`).toEqual([{ n: 2 }]);
      });
    },
  );
});

const manualTables = ['manual_banks', 'manual_accounts', 'manual_account_access', 'manual_entries'] as const;

const entry = { day: '2026-11-30', amountMinor: 5n, paidInMinor: null } as const;

function account(bankId: string | null, kind: 'checking' | 'securities' | 'cash' = 'checking') {
  return { bankId, displayName: 'Account', kind, currency: 'EUR' } as const;
}

async function manualCounts(sql: SQL): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of manualTables) counts[table] = await rowCount(sql, table);
  return counts;
}

async function manualRowsOf(sql: SQL, userId: string): Promise<Record<string, number>> {
  const [row]: Record<string, number>[] = await sql`
    select
      (select count(*)::int from manual_banks where user_id = ${userId}) as manual_banks,
      (select count(*)::int from manual_account_access where user_id = ${userId}) as manual_account_access,
      (select count(*)::int from manual_accounts a join manual_account_access x on x.account_id = a.id
        where x.user_id = ${userId} and x.role = 'owner') as manual_accounts,
      (select count(*)::int from manual_entries e join manual_account_access x on x.account_id = e.account_id
        where x.user_id = ${userId} and x.role = 'owner') as manual_entries`;
  if (row === undefined) throw new Error('no manual row counts');
  return row;
}

const noManualRows = { manual_banks: 0, manual_accounts: 0, manual_account_access: 0, manual_entries: 0 };

async function seedManualOf(fixture: ManualFixture, userId: string): Promise<{ bankId: string; accountId: string }> {
  const first = await createdBank(fixture, userId, 'First');
  const second = await createdBank(fixture, userId, 'Second', 2);
  const accountId = await createdAccount(fixture, userId, account(first));
  await createdAccount(fixture, userId, account(second, 'securities'), 3);
  await createdAccount(fixture, userId, account(null, 'cash'), 4);
  await seedEntries(fixture.sql, accountId, 3);
  return { bankId: first, accountId };
}

function removeManualUser({ db }: ManualFixture, userId: string): Promise<'done' | 'syncRunning'> {
  return db.transaction((tx) => deleteUserWithData(tx, userId), readCommitted);
}

describe.skipIf(!databaseAvailable)('deleteUserWithData with manual data', () => {
  test('deletes the manual banks, accounts, access rows and entries of the user and keeps other users rows', async () => {
    await withManualData(async (fixture) => {
      const { sql, alice, bob } = fixture;
      await seedManualOf(fixture, alice);
      const kept = await seedManualOf(fixture, bob);
      await sql`insert into manual_account_access (account_id, user_id, role) values (${kept.accountId}, ${alice}, 'viewer')`;
      const bobRows = await manualRowsOf(sql, bob);
      expect(await manualCounts(sql)).toEqual({ manual_banks: 4, manual_accounts: 6, manual_account_access: 7, manual_entries: 6 });
      expect(await removeManualUser(fixture, alice)).toBe('done');
      expect(await manualRowsOf(sql, alice)).toEqual(noManualRows);
      expect(await manualRowsOf(sql, bob)).toEqual(bobRows);
      expect(await manualCounts(sql)).toEqual({ manual_banks: 2, manual_accounts: 3, manual_account_access: 3, manual_entries: 3 });
    });
  });

  test('keeps every manual row of the user while a sync runs', async () => {
    await withManualData(async (fixture) => {
      const { sql, alice } = fixture;
      await seedManualOf(fixture, alice);
      const held = await seedHeldData(sql, alice, 'alice-login');
      const before = await manualCounts(sql);
      await withHeldLock(sql, `finance-tracker-login:${held.loginKey}`, async () => {
        expect(await removeManualUser(fixture, alice)).toBe('syncRunning');
      });
      expect(await manualCounts(sql)).toEqual(before);
      expect(await manualRowsOf(sql, alice)).toEqual({ manual_banks: 2, manual_accounts: 3, manual_account_access: 3, manual_entries: 3 });
    });
  });

  test('a bank create waiting for the deleted user fails with stateWriteFailed', async () => {
    await withManualData(async (fixture) => {
      const { sql, alice } = fixture;
      await seedManualOf(fixture, alice);
      const [deletion, created] = await writeWhileDeletionOpen(fixture, alice, (other) =>
        new PostgresManualBanks(other).create(alice, 'Late', at(9)),
      );
      expect(deletion).toBe('done');
      expect(created.status).toBe('rejected');
      const refusal = created.status === 'rejected' ? created.reason : undefined;
      if (!(refusal instanceof ValidationError)) throw new Error('create was not refused with a ValidationError');
      expect(refusal.reason).toBe('stateWriteFailed');
      expect(await manualCounts(sql)).toEqual(noManualRows);
    });
  });

  test('an entry put after the user deletion committed answers notFound', async () => {
    await withManualData(async (fixture) => {
      const { sql, alice } = fixture;
      const { accountId } = await seedManualOf(fixture, alice);
      const [deletion, put] = await writeWhileDeletionOpen(fixture, alice, (other) =>
        new PostgresManualEntries(other).put(alice, accountId, entry, at(9)),
      );
      expect(deletion).toBe('done');
      expect(put).toEqual({ status: 'fulfilled', value: 'notFound' });
      expect(await manualCounts(sql)).toEqual(noManualRows);
    });
  });

  test('a deletion after an entry put committed deletes the entry it wrote', async () => {
    await withManualData(async (fixture) => {
      const { sql, alice } = fixture;
      const { accountId } = await seedManualOf(fixture, alice);
      const [put, deletion] = await deletionWhileWriteOpen(fixture, alice, { table: 'manual_accounts', id: accountId }, (other) =>
        new PostgresManualEntries(other).put(alice, accountId, entry, at(9)),
      );
      expect(put).toBe('done');
      expect(deletion).toBe('done');
      expect(await manualCounts(sql)).toEqual(noManualRows);
    });
  });

  test('a deletion waiting for an open account create deletes the account it wrote', async () => {
    await withManualData(async (fixture) => {
      const { sql, alice } = fixture;
      const { bankId } = await seedManualOf(fixture, alice);
      const [created, deletion] = await deletionWhileWriteOpen(fixture, alice, { table: 'manual_banks', id: bankId }, (other) =>
        new PostgresManualAccounts(other).create(alice, account(bankId), at(9)),
      );
      expect(created).toEqual({ id: expect.any(String) });
      expect(deletion).toBe('done');
      expect(await manualCounts(sql)).toEqual(noManualRows);
    });
  });
});
