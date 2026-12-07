import { describe, expect, test } from 'bun:test';
import { PostgresManualEntries } from '../src/storage/postgres-manual-entries';
import { PostgresManualReads } from '../src/storage/postgres-manual-reads';
import { at, createdAccount, createdBank, type ManualFixture, withManualData } from './fixtures/manual-data';
import { manualEntry } from './fixtures/manual-figures';
import { databaseAvailable } from './fixtures/test-database';

const since = '2026-01-31';

async function put(
  fixture: ManualFixture,
  userId: string,
  accountId: string,
  entry: ReturnType<typeof manualEntry>,
  enteredAt = at(9),
): Promise<void> {
  expect(await new PostgresManualEntries(fixture.db).put(userId, accountId, entry, enteredAt)).toBe('done');
}

describe.skipIf(!databaseAvailable)('PostgresManualReads', () => {
  test('collapses entries on or before the day to the newest, keeps later entries ascending and the newest overall as latest', async () => {
    await withManualData(async (fixture) => {
      const bankId = await createdBank(fixture, fixture.alice, 'A', 1);
      const depot = await createdAccount(fixture, fixture.alice, { bankId, displayName: 'Depot', kind: 'securities', currency: 'EUR' }, 2);
      for (const entry of [
        manualEntry('2026-02-20', 400n, 300n),
        manualEntry('2026-01-10', 100n),
        manualEntry('2026-01-31', 200n, 150n),
        manualEntry('2026-02-01', 300n),
      ])
        await put(fixture, fixture.alice, depot, entry);
      await put(fixture, fixture.alice, depot, manualEntry('2025-12-31', 50n), at(10));
      expect(await new PostgresManualReads(fixture.db).figures(fixture.alice, since)).toEqual({
        banks: [{ id: bankId, name: 'A' }],
        accounts: [
          {
            id: depot,
            role: 'owner',
            bankId,
            displayName: 'Depot',
            accountKind: 'securities',
            currency: 'EUR',
            entries: [manualEntry('2026-01-31', 200n, 150n), manualEntry('2026-02-01', 300n), manualEntry('2026-02-20', 400n, 300n)],
            latest: manualEntry('2026-02-20', 400n, 300n),
          },
        ],
      });
    });
  });

  test('an account with entries only after the day or none at all keeps those entries and its latest', async () => {
    await withManualData(async (fixture) => {
      const fresh = await createdAccount(fixture, fixture.alice, { bankId: null, displayName: 'Fresh', kind: 'cash', currency: 'EUR' }, 2);
      const empty = await createdAccount(
        fixture,
        fixture.alice,
        { bankId: null, displayName: 'Empty', kind: 'savings', currency: 'USD' },
        3,
      );
      await put(fixture, fixture.alice, fresh, manualEntry('2026-02-03', 10n));
      const { accounts } = await new PostgresManualReads(fixture.db).figures(fixture.alice, since);
      expect(accounts.map(({ id, bankId, entries, latest }) => ({ id, bankId, entries, latest }))).toEqual([
        { id: fresh, bankId: null, entries: [manualEntry('2026-02-03', 10n)], latest: manualEntry('2026-02-03', 10n) },
        { id: empty, bankId: null, entries: [], latest: null },
      ]);
    });
  });

  test('lists banks and accounts in creation order, banks without accounts included', async () => {
    await withManualData(async (fixture) => {
      const second = await createdBank(fixture, fixture.alice, 'Second', 5);
      const first = await createdBank(fixture, fixture.alice, 'First', 1);
      const later = await createdAccount(fixture, fixture.alice, { bankId: first, displayName: 'Later', kind: 'cash', currency: 'EUR' }, 7);
      const earlier = await createdAccount(
        fixture,
        fixture.alice,
        { bankId: null, displayName: 'Earlier', kind: 'cash', currency: 'EUR' },
        6,
      );
      const holdings = await new PostgresManualReads(fixture.db).figures(fixture.alice, since);
      expect(holdings.banks).toEqual([
        { id: first, name: 'First' },
        { id: second, name: 'Second' },
      ]);
      expect(holdings.accounts.map((account) => account.id)).toEqual([earlier, later]);
    });
  });

  test("another user's manual data and a viewer access row stay out", async () => {
    await withManualData(async (fixture) => {
      const bobsBank = await createdBank(fixture, fixture.bob, 'Bob', 1);
      const bobs = await createdAccount(fixture, fixture.bob, { bankId: bobsBank, displayName: 'Bob', kind: 'cash', currency: 'EUR' }, 2);
      await put(fixture, fixture.bob, bobs, manualEntry('2026-01-10', 100n));
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${bobs}, ${fixture.alice}, 'viewer')`;
      expect(await new PostgresManualReads(fixture.db).figures(fixture.alice, since)).toEqual({ banks: [], accounts: [] });
      const bobsView = await new PostgresManualReads(fixture.db).figures(fixture.bob, since);
      expect(bobsView.accounts.map((account) => account.id)).toEqual([bobs]);
    });
  });
});
