import { describe, expect, test } from 'bun:test';
import { ValidationError } from '../../src/banking/fints/checks';
import type { Database } from '../../src/storage/database';
import { type NewManualAccount, PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { PostgresManualBanks } from '../../src/storage/postgres-manual-banks';
import { PostgresManualEntries } from '../../src/storage/postgres-manual-entries';
import {
  at,
  createdAccount,
  createdBank,
  type ManualFixture,
  missing,
  refusalUnderRepeatableRead,
  rowCount,
  seedEntries,
  withManualData,
} from '../fixtures/manual-data';
import { databaseAvailable } from '../fixtures/test-database';
import { raceWhileUserHeld } from '../fixtures/user-lock-race';

const giro: NewManualAccount = { bankId: null, displayName: 'Giro', kind: 'checking', currency: 'EUR' };
const day = '2026-11-30';

async function manualRows({ sql }: ManualFixture) {
  return {
    banks: await sql`select id, user_id, name, created_at from manual_banks order by id`,
    accounts: await sql`select id, bank_id, display_name, kind, currency, created_at from manual_accounts order by id`,
    access: await sql`select account_id, user_id, role from manual_account_access order by account_id, user_id`,
    entries:
      await sql`select account_id, day::text as day, amount_minor::text as amount, entered_at from manual_entries order by account_id, day`,
  };
}

async function seedAccounts({ sql }: ManualFixture, userId: string, count: number): Promise<void> {
  await sql`
    with created as (
      insert into manual_accounts (display_name, kind, currency, created_at)
      select 'Seeded ' || g, 'cash', 'EUR', now() from generate_series(1, ${count}) as g returning id
    )
    insert into manual_account_access (account_id, user_id, role) select id, ${userId}, 'owner' from created`;
}

describe.skipIf(!databaseAvailable)('manual write locks', () => {
  test('two concurrent bank creates at 19 banks, both waiting on the user row, store exactly one', async () => {
    await withManualData(async (fixture) => {
      for (let index = 0; index < 19; index += 1) await createdBank(fixture, fixture.alice, `Bank ${index}`);
      const results = await raceWhileUserHeld(
        fixture,
        fixture.alice,
        (db) => new PostgresManualBanks(db).create(fixture.alice, 'Left', at(2)),
        (db) => new PostgresManualBanks(db).create(fixture.alice, 'Right', at(3)),
      );
      expect(results.filter((result) => 'reason' in result)).toEqual([{ reason: 'manualLimitReached' }]);
      expect(results.filter((result) => 'id' in result)).toHaveLength(1);
      expect(await rowCount(fixture.sql, 'manual_banks')).toBe(20);
    });
  });

  test('two concurrent account creates at 49 accounts, both waiting on the user row, store exactly one', async () => {
    await withManualData(async (fixture) => {
      await seedAccounts(fixture, fixture.alice, 49);
      const results = await raceWhileUserHeld(
        fixture,
        fixture.alice,
        (db) => new PostgresManualAccounts(db).create(fixture.alice, giro, at(2)),
        (db) => new PostgresManualAccounts(db).create(fixture.alice, giro, at(3)),
      );
      expect(results.filter((result) => 'reason' in result)).toEqual([{ reason: 'manualLimitReached' }]);
      expect(results.filter((result) => 'id' in result)).toHaveLength(1);
      expect(await rowCount(fixture.sql, 'manual_accounts')).toBe(50);
    });
  });

  test('two concurrent puts of new days at 1999 entries, both waiting on the user row, store exactly one', async () => {
    await withManualData(async (fixture) => {
      const account = await createdAccount(fixture, fixture.alice, giro);
      await seedEntries(fixture.sql, account, 1999);
      const results = await raceWhileUserHeld(
        fixture,
        fixture.alice,
        (db) => new PostgresManualEntries(db).put(fixture.alice, account, { day, amountMinor: 1n, paidInMinor: null }, at(3)),
        (db) => new PostgresManualEntries(db).put(fixture.alice, account, { day: '2026-11-29', amountMinor: 2n, paidInMinor: null }, at(3)),
      );
      expect([...results].sort()).toEqual(['done', 'manualLimitReached']);
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(2000);
    });
  });

  test('every manual write refuses a repeatable read transaction and changes nothing', async () => {
    await withManualData(async (fixture) => {
      const bankId = await createdBank(fixture, fixture.alice, 'Bank');
      const account = await createdAccount(fixture, fixture.alice, { ...giro, bankId });
      expect(
        await new PostgresManualEntries(fixture.db).put(fixture.alice, account, { day, amountMinor: 1n, paidInMinor: null }, at(3)),
      ).toBe('done');
      const before = await manualRows(fixture);
      const figures = { day, amountMinor: 2n, paidInMinor: null };
      const writes = [
        (db: Database) => new PostgresManualBanks(db).create(fixture.alice, 'Other', at(4)),
        (db: Database) => new PostgresManualBanks(db).rename(fixture.alice, bankId, 'Other'),
        (db: Database) => new PostgresManualBanks(db).remove(fixture.alice, bankId),
        (db: Database) => new PostgresManualAccounts(db).create(fixture.alice, giro, at(4)),
        (db: Database) => new PostgresManualAccounts(db).change(fixture.alice, account, { displayName: 'Other' }),
        (db: Database) => new PostgresManualAccounts(db).remove(fixture.alice, account),
        (db: Database) => new PostgresManualEntries(db).put(fixture.alice, account, figures, at(4)),
        (db: Database) => new PostgresManualEntries(db).putBatch(fixture.alice, bankId, day, [{ accountId: account, ...figures }], at(4)),
        (db: Database) => new PostgresManualEntries(db).remove(fixture.alice, account, day),
      ];
      for (const write of writes) expect(await refusalUnderRepeatableRead(fixture.db, write)).toBe('stateWriteFailed');
      expect(await manualRows(fixture)).toEqual(before);
    });
  });

  test('a bank or account create for a user that no longer exists fails with stateWriteFailed and writes nothing', async () => {
    await withManualData(async (fixture) => {
      const creates = [
        (userId: string) => new PostgresManualBanks(fixture.db).create(userId, 'Bank', at(1)),
        (userId: string) => new PostgresManualAccounts(fixture.db).create(userId, giro, at(1)),
      ];
      for (const create of creates)
        for (const userId of [missing, 'not-a-uuid']) {
          const refusal = await create(userId).catch((error: unknown) => error);
          expect(refusal).toBeInstanceOf(ValidationError);
          expect((refusal as ValidationError).reason).toBe('stateWriteFailed');
        }
      expect([await rowCount(fixture.sql, 'manual_banks'), await rowCount(fixture.sql, 'manual_accounts')]).toEqual([0, 0]);
    });
  });
});
