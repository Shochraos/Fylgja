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
import { eachTable, rowCounts, seedBareUser, seedHeldData } from '../fixtures/held-data';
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

async function userIds(sql: SQL): Promise<string[]> {
  return (await sql`select id from users order by username`).map((row: { id: string }) => row.id);
}

describe.skipIf(!databaseAvailable)('user deletion locks', () => {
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

describe.skipIf(!databaseAvailable)('user deletion racing an assignment across joint accounts', () => {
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
          (other) => new PostgresUserAdminStore(other).deleteUser(deleted.userId, new Date()),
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

describe.skipIf(!databaseAvailable)('user deletion racing manual data writes', () => {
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
