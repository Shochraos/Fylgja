import { describe, expect, test } from 'bun:test';
import { ValidationError } from '../../src/banking/fints/checks';
import type { Database } from '../../src/storage/database';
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
  withManualData,
} from '../fixtures/manual-data';
import { databaseAvailable } from '../fixtures/test-database';
import { raceWhileUserHeld } from '../fixtures/user-lock-race';

function depotUnder(bankId: string | null) {
  return { bankId, displayName: 'Depot', kind: 'securities', currency: 'EUR' } as const;
}

async function bankRows({ sql }: ManualFixture) {
  return sql`select id, user_id, name, created_at from manual_banks order by created_at, id`;
}

async function manualCounts({ sql }: ManualFixture) {
  return {
    banks: await rowCount(sql, 'manual_banks'),
    accounts: await rowCount(sql, 'manual_accounts'),
    access: await rowCount(sql, 'manual_account_access'),
    entries: await rowCount(sql, 'manual_entries'),
  };
}

describe.skipIf(!databaseAvailable)('PostgresManualBanks', () => {
  test('create stores the bank with the given time and rename changes its name', async () => {
    await withManualData(async (fixture) => {
      const banks = new PostgresManualBanks(fixture.db);
      const id = await createdBank(fixture, fixture.alice, 'Trade Republic', 5);
      expect(await banks.rename(fixture.alice, id, 'Scalable')).toBe('done');
      expect(await bankRows(fixture)).toEqual([{ id, user_id: fixture.alice, name: 'Scalable', created_at: at(5) }]);
    });
  });

  test('two banks may share a name', async () => {
    await withManualData(async (fixture) => {
      await createdBank(fixture, fixture.alice, 'Trade Republic');
      await createdBank(fixture, fixture.alice, 'Trade Republic', 2);
      expect(await rowCount(fixture.sql, 'manual_banks')).toBe(2);
    });
  });

  test('remove deletes the bank with its accounts, access rows and entries and keeps other banks', async () => {
    await withManualData(async (fixture) => {
      const banks = new PostgresManualBanks(fixture.db);
      const entries = new PostgresManualEntries(fixture.db);
      const gone = await createdBank(fixture, fixture.alice, 'Gone');
      const kept = await createdBank(fixture, fixture.alice, 'Kept', 2);
      const goneAccount = await createdAccount(fixture, fixture.alice, depotUnder(gone));
      const keptAccount = await createdAccount(fixture, fixture.alice, depotUnder(kept));
      for (const accountId of [goneAccount, keptAccount])
        expect(await entries.put(fixture.alice, accountId, { day: '2026-11-30', amountMinor: 5n, paidInMinor: null }, at(3))).toBe('done');
      expect(await banks.remove(fixture.alice, gone)).toBe('done');
      expect(await banks.remove(fixture.alice, gone)).toBe('notFound');
      expect(await manualCounts(fixture)).toEqual({ banks: 1, accounts: 1, access: 1, entries: 1 });
      expect(await fixture.sql`select id from manual_accounts`).toEqual([{ id: keptAccount }]);
    });
  });

  test("another user's, an unknown or a non-UUID bank is notFound and nothing changes", async () => {
    await withManualData(async (fixture) => {
      const banks = new PostgresManualBanks(fixture.db);
      const bobs = await createdBank(fixture, fixture.bob, 'Bob bank');
      const before = await bankRows(fixture);
      for (const id of [bobs, missing, 'not-a-uuid']) {
        expect(await banks.rename(fixture.alice, id, 'Mine')).toBe('notFound');
        expect(await banks.remove(fixture.alice, id)).toBe('notFound');
      }
      expect(await banks.rename('not-a-uuid', bobs, 'Mine')).toBe('notFound');
      expect(await banks.remove('not-a-uuid', bobs)).toBe('notFound');
      expect(await banks.rename(missing, bobs, 'Mine')).toBe('notFound');
      expect(await banks.remove(missing, bobs)).toBe('notFound');
      expect(await bankRows(fixture)).toEqual(before);
    });
  });

  test('create for a missing or non-UUID user fails with stateWriteFailed', async () => {
    await withManualData(async (fixture) => {
      const banks = new PostgresManualBanks(fixture.db);
      for (const userId of [missing, 'not-a-uuid']) {
        const refusal = await banks.create(userId, 'Bank', at(1)).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(ValidationError);
        expect((refusal as ValidationError).reason).toBe('stateWriteFailed');
      }
      expect(await rowCount(fixture.sql, 'manual_banks')).toBe(0);
    });
  });

  test('the 21st bank is refused', async () => {
    await withManualData(async (fixture) => {
      const banks = new PostgresManualBanks(fixture.db);
      for (let index = 0; index < 20; index += 1) await createdBank(fixture, fixture.alice, `Bank ${index}`);
      expect(await banks.create(fixture.alice, 'One more', at(1))).toEqual({ reason: 'manualLimitReached' });
      expect(await banks.create(fixture.bob, 'Bob bank', at(1))).toEqual({ id: expect.any(String) });
      expect(await rowCount(fixture.sql, 'manual_banks')).toBe(21);
    });
  });

  test('two concurrent creates at 19 banks store exactly one', async () => {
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

  test('every write refuses a repeatable read transaction', async () => {
    await withManualData(async (fixture) => {
      const id = await createdBank(fixture, fixture.alice, 'Bank');
      const before = await bankRows(fixture);
      const writes = [
        (db: Database) => new PostgresManualBanks(db).create(fixture.alice, 'Other', at(2)),
        (db: Database) => new PostgresManualBanks(db).rename(fixture.alice, id, 'Other'),
        (db: Database) => new PostgresManualBanks(db).remove(fixture.alice, id),
      ];
      for (const write of writes) expect(await refusalUnderRepeatableRead(fixture.db, write)).toBe('stateWriteFailed');
      expect(await bankRows(fixture)).toEqual(before);
    });
  });
});
