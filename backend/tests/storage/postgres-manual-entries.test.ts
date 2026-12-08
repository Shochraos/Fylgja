import { describe, expect, test } from 'bun:test';
import type { Database } from '../../src/storage/database';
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

const day = '2026-11-30';

interface Seeded {
  readonly entries: PostgresManualEntries;
  readonly bankId: string;
  readonly giro: string;
  readonly depot: string;
  readonly elsewhere: string;
  readonly bobs: string;
}

async function seeded(fixture: ManualFixture): Promise<Seeded> {
  const bankId = await createdBank(fixture, fixture.alice);
  const bobsBank = await createdBank(fixture, fixture.bob);
  return {
    entries: new PostgresManualEntries(fixture.db),
    bankId,
    giro: await createdAccount(fixture, fixture.alice, { bankId, displayName: 'Giro', kind: 'checking', currency: 'EUR' }),
    depot: await createdAccount(fixture, fixture.alice, { bankId, displayName: 'Depot', kind: 'securities', currency: 'EUR' }),
    elsewhere: await createdAccount(fixture, fixture.alice, { bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR' }),
    bobs: await createdAccount(fixture, fixture.bob, { bankId: bobsBank, displayName: 'Bob giro', kind: 'checking', currency: 'EUR' }),
  };
}

async function entryRows({ sql }: ManualFixture) {
  return sql`
    select account_id, day::text as day, amount_minor::text as amount, paid_in_minor::text as paid_in, entered_at
    from manual_entries order by account_id, day`;
}

describe.skipIf(!databaseAvailable)('PostgresManualEntries', () => {
  test('put twice on one day keeps one row with the second amount', async () => {
    await withManualData(async (fixture) => {
      const { entries, giro } = await seeded(fixture);
      expect(await entries.put(fixture.alice, giro, { day, amountMinor: 100n, paidInMinor: null }, at(3))).toBe('done');
      expect(await entries.put(fixture.alice, giro, { day, amountMinor: -250n, paidInMinor: null }, at(4))).toBe('done');
      expect(await entryRows(fixture)).toEqual([{ account_id: giro, day, amount: '-250', paid_in: null, entered_at: at(4) }]);
    });
  });

  test('paid-in is refused on a cash account and stored on a securities account', async () => {
    await withManualData(async (fixture) => {
      const { entries, elsewhere, depot } = await seeded(fixture);
      expect(await entries.put(fixture.alice, elsewhere, { day, amountMinor: 100n, paidInMinor: 50n }, at(3))).toBe('amountInvalid');
      expect(await entries.put(fixture.alice, depot, { day, amountMinor: 1000000000000000n, paidInMinor: 900n }, at(3))).toBe('done');
      expect(await entryRows(fixture)).toEqual([{ account_id: depot, day, amount: '1000000000000000', paid_in: '900', entered_at: at(3) }]);
    });
  });

  test('a new day beyond 2000 entries is refused and replacing an existing day at 2000 is done', async () => {
    await withManualData(async (fixture) => {
      const { entries, giro } = await seeded(fixture);
      await seedEntries(fixture.sql, giro, 2000);
      expect(await entries.put(fixture.alice, giro, { day, amountMinor: 1n, paidInMinor: null }, at(3))).toBe('manualLimitReached');
      expect(await entries.put(fixture.alice, giro, { day: '2000-01-01', amountMinor: 7n, paidInMinor: null }, at(3))).toBe('done');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(2000);
      expect(await fixture.sql`select amount_minor::text as amount from manual_entries where day = '2000-01-01'`).toEqual([
        { amount: '7' },
      ]);
    });
  });

  test('two concurrent puts of new days at 1999 entries store exactly one', async () => {
    await withManualData(async (fixture) => {
      const { giro } = await seeded(fixture);
      await seedEntries(fixture.sql, giro, 1999);
      const results = await raceWhileUserHeld(
        fixture,
        fixture.alice,
        (db) => new PostgresManualEntries(db).put(fixture.alice, giro, { day, amountMinor: 1n, paidInMinor: null }, at(3)),
        (db) => new PostgresManualEntries(db).put(fixture.alice, giro, { day: '2026-11-29', amountMinor: 2n, paidInMinor: null }, at(3)),
      );
      expect([...results].sort()).toEqual(['done', 'manualLimitReached']);
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(2000);
    });
  });

  test('put and putBatch with a malformed day are notFound and write nothing', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro } = await seeded(fixture);
      expect(await entries.put(fixture.alice, giro, { day: '2026-02-30', amountMinor: 1n, paidInMinor: null }, at(3))).toBe('notFound');
      expect(
        await entries.putBatch(fixture.alice, bankId, 'not-a-day', [{ accountId: giro, amountMinor: 1n, paidInMinor: null }], at(3)),
      ).toBe('notFound');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test('put, putBatch and remove with a day before 1900 are notFound and write nothing', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro } = await seeded(fixture);
      await fixture.sql`insert into manual_entries (account_id, day, amount_minor, entered_at) values (${giro}, '1899-12-31', 1, now())`;
      const before = await entryRows(fixture);
      for (const early of ['0000-01-01', '1899-12-31']) {
        expect(await entries.put(fixture.alice, giro, { day: early, amountMinor: 2n, paidInMinor: null }, at(3))).toBe('notFound');
        expect(await entries.putBatch(fixture.alice, bankId, early, [{ accountId: giro, amountMinor: 2n, paidInMinor: null }], at(3))).toBe(
          'notFound',
        );
        expect(await entries.remove(fixture.alice, giro, early)).toBe('notFound');
      }
      expect(await entryRows(fixture)).toEqual(before);
    });
  });

  test("put on another user's, a viewed, an unknown or a non-UUID account is notFound", async () => {
    await withManualData(async (fixture) => {
      const { entries, bobs } = await seeded(fixture);
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${bobs}, ${fixture.alice}, 'viewer')`;
      const figures = { day, amountMinor: 1n, paidInMinor: null };
      for (const accountId of [bobs, missing, 'not-a-uuid'])
        expect(await entries.put(fixture.alice, accountId, figures, at(3))).toBe('notFound');
      for (const userId of [missing, 'not-a-uuid']) expect(await entries.put(userId, bobs, figures, at(3))).toBe('notFound');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test('putBatch writes every entry and replaces an existing day', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, depot } = await seeded(fixture);
      expect(await entries.put(fixture.alice, giro, { day, amountMinor: 1n, paidInMinor: null }, at(3))).toBe('done');
      const batch = [
        { accountId: giro, amountMinor: 10n, paidInMinor: null },
        { accountId: depot, amountMinor: 20n, paidInMinor: 15n },
      ];
      expect(await entries.putBatch(fixture.alice, bankId, day, batch, at(4))).toBe('done');
      expect(await entryRows(fixture)).toEqual(
        [
          { account_id: giro, day, amount: '10', paid_in: null, entered_at: at(4) },
          { account_id: depot, day, amount: '20', paid_in: '15', entered_at: at(4) },
        ].sort((a, b) => (a.account_id < b.account_id ? -1 : 1)),
      );
    });
  });

  test('a batch with a foreign, viewed, other-bank, unknown or non-UUID account writes nothing and is notFound', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, elsewhere, bobs } = await seeded(fixture);
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${bobs}, ${fixture.alice}, 'viewer')`;
      for (const other of [bobs, elsewhere, missing, 'not-a-uuid']) {
        const batch = [
          { accountId: giro, amountMinor: 10n, paidInMinor: null },
          { accountId: other, amountMinor: 20n, paidInMinor: null },
        ];
        expect(await entries.putBatch(fixture.alice, bankId, day, batch, at(4))).toBe('notFound');
      }
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test("a batch for another user's, an unknown or a non-UUID bank, or by a missing user, is notFound", async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, bobs } = await seeded(fixture);
      const [bobsBank]: { bank_id: string }[] = await fixture.sql`select bank_id from manual_accounts where id = ${bobs}`;
      const batch = [{ accountId: giro, amountMinor: 10n, paidInMinor: null }];
      for (const other of [bobsBank?.bank_id ?? '', missing, 'not-a-uuid'])
        expect(await entries.putBatch(fixture.alice, other, day, batch, at(4))).toBe('notFound');
      for (const userId of [missing, 'not-a-uuid']) expect(await entries.putBatch(userId, bankId, day, batch, at(4))).toBe('notFound');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test('a batch with one uppercase and one lowercase account ID writes both', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, depot } = await seeded(fixture);
      const batch = [
        { accountId: giro.toUpperCase(), amountMinor: 10n, paidInMinor: null },
        { accountId: depot, amountMinor: 20n, paidInMinor: null },
      ];
      expect(await entries.putBatch(fixture.alice, bankId.toUpperCase(), day, batch, at(4))).toBe('done');
      expect(await fixture.sql`select account_id from manual_entries order by account_id`).toEqual(
        [giro, depot].sort().map((id) => ({ account_id: id })),
      );
    });
  });

  test('a batch naming one account in both letter cases writes nothing and is notFound', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro } = await seeded(fixture);
      const batch = [
        { accountId: giro, amountMinor: 10n, paidInMinor: null },
        { accountId: giro.toUpperCase(), amountMinor: 20n, paidInMinor: null },
      ];
      expect(await entries.putBatch(fixture.alice, bankId, day, batch, at(4))).toBe('notFound');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test("a batch with another user's account in uppercase writes nothing and is notFound", async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, bobs } = await seeded(fixture);
      const batch = [
        { accountId: bobs.toUpperCase(), amountMinor: 10n, paidInMinor: null },
        { accountId: giro, amountMinor: 20n, paidInMinor: null },
      ];
      expect(await entries.putBatch(fixture.alice, bankId, day, batch, at(4))).toBe('notFound');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test('put and remove accept an uppercase account ID', async () => {
    await withManualData(async (fixture) => {
      const { entries, giro } = await seeded(fixture);
      expect(await entries.put(fixture.alice, giro.toUpperCase(), { day, amountMinor: 3n, paidInMinor: null }, at(3))).toBe('done');
      expect(await fixture.sql`select account_id from manual_entries`).toEqual([{ account_id: giro }]);
      expect(await entries.remove(fixture.alice, giro.toUpperCase(), day)).toBe('done');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test('a batch with paid-in on a non-securities account writes nothing and is amountInvalid', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, depot } = await seeded(fixture);
      const batch = [
        { accountId: depot, amountMinor: 20n, paidInMinor: 15n },
        { accountId: giro, amountMinor: 10n, paidInMinor: 5n },
      ];
      expect(await entries.putBatch(fixture.alice, bankId, day, batch, at(4))).toBe('amountInvalid');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(0);
    });
  });

  test('a batch with a new day on an account at 2000 entries writes nothing and is manualLimitReached', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro, depot } = await seeded(fixture);
      await seedEntries(fixture.sql, giro, 2000);
      const batch = [
        { accountId: depot, amountMinor: 20n, paidInMinor: null },
        { accountId: giro, amountMinor: 10n, paidInMinor: null },
      ];
      expect(await entries.putBatch(fixture.alice, bankId, day, batch, at(4))).toBe('manualLimitReached');
      expect(await entries.putBatch(fixture.alice, bankId, '2000-01-01', batch, at(4))).toBe('done');
      expect(await rowCount(fixture.sql, 'manual_entries')).toBe(2001);
    });
  });

  test('remove deletes one day and a missing day or foreign account is notFound', async () => {
    await withManualData(async (fixture) => {
      const { entries, giro, bobs } = await seeded(fixture);
      expect(await entries.put(fixture.alice, giro, { day, amountMinor: 1n, paidInMinor: null }, at(3))).toBe('done');
      expect(await entries.put(fixture.bob, bobs, { day, amountMinor: 1n, paidInMinor: null }, at(3))).toBe('done');
      expect(await entries.remove(fixture.alice, giro, '2026-11-29')).toBe('notFound');
      expect(await entries.remove(fixture.alice, giro, 'not-a-day')).toBe('notFound');
      for (const accountId of [bobs, missing, 'not-a-uuid']) expect(await entries.remove(fixture.alice, accountId, day)).toBe('notFound');
      expect(await entries.remove('not-a-uuid', bobs, day)).toBe('notFound');
      expect(await entries.remove(fixture.alice, giro, day)).toBe('done');
      expect(await fixture.sql`select account_id from manual_entries`).toEqual([{ account_id: bobs }]);
    });
  });

  test('list returns the entries newest first for any role and notFound otherwise', async () => {
    await withManualData(async (fixture) => {
      const { entries, giro, depot, bobs } = await seeded(fixture);
      expect(await entries.put(fixture.alice, depot, { day: '2026-10-31', amountMinor: 5n, paidInMinor: 3n }, at(3))).toBe('done');
      expect(await entries.put(fixture.alice, depot, { day, amountMinor: 6n, paidInMinor: null }, at(2))).toBe('done');
      expect(await entries.put(fixture.alice, depot, { day: '2026-09-30', amountMinor: -4n, paidInMinor: null }, at(4))).toBe('done');
      expect(await entries.list(fixture.alice, depot)).toEqual({
        kind: 'securities',
        entries: [
          { day, amountMinor: 6n, paidInMinor: null },
          { day: '2026-10-31', amountMinor: 5n, paidInMinor: 3n },
          { day: '2026-09-30', amountMinor: -4n, paidInMinor: null },
        ],
      });
      expect(await entries.list(fixture.alice, giro)).toEqual({ kind: 'checking', entries: [] });
      expect(await entries.list(fixture.alice, bobs)).toBe('notFound');
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${bobs}, ${fixture.alice}, 'viewer')`;
      expect(await entries.list(fixture.alice, bobs)).toEqual({ kind: 'checking', entries: [] });
      for (const accountId of [missing, 'not-a-uuid']) expect(await entries.list(fixture.alice, accountId)).toBe('notFound');
      expect(await entries.list('not-a-uuid', depot)).toBe('notFound');
    });
  });

  test('every write refuses a repeatable read transaction', async () => {
    await withManualData(async (fixture) => {
      const { entries, bankId, giro } = await seeded(fixture);
      expect(await entries.put(fixture.alice, giro, { day, amountMinor: 1n, paidInMinor: null }, at(3))).toBe('done');
      const before = await entryRows(fixture);
      const writes = [
        (db: Database) => new PostgresManualEntries(db).put(fixture.alice, giro, { day, amountMinor: 2n, paidInMinor: null }, at(4)),
        (db: Database) =>
          new PostgresManualEntries(db).putBatch(
            fixture.alice,
            bankId,
            day,
            [{ accountId: giro, amountMinor: 2n, paidInMinor: null }],
            at(4),
          ),
        (db: Database) => new PostgresManualEntries(db).remove(fixture.alice, giro, day),
      ];
      for (const write of writes) expect(await refusalUnderRepeatableRead(fixture.db, write)).toBe('stateWriteFailed');
      expect(await entryRows(fixture)).toEqual(before);
    });
  });
});
