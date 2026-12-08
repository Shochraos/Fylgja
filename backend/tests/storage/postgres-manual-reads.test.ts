import { describe, expect, test } from 'bun:test';
import { PostgresManualEntries } from '../../src/storage/postgres-manual-entries';
import { PostgresManualReads } from '../../src/storage/postgres-manual-reads';
import { at, createdAccount, createdBank, type ManualFixture, withManualData } from '../fixtures/manual-data';
import { manualEntry } from '../fixtures/manual-figures';
import { databaseAvailable } from '../fixtures/test-database';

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
            sharedBy: null,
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

  test("a viewer row reads as viewer with its sharer and no bank, while the owner's bank and other accounts stay out", async () => {
    await withManualData(async (fixture) => {
      const bobsBank = await createdBank(fixture, fixture.bob, 'Bob', 1);
      const bobs = await createdAccount(fixture, fixture.bob, { bankId: bobsBank, displayName: 'Bob', kind: 'cash', currency: 'EUR' }, 2);
      const hidden = await createdAccount(fixture, fixture.bob, { bankId: null, displayName: 'Hidden', kind: 'cash', currency: 'EUR' }, 3);
      const unnamed = await createdAccount(
        fixture,
        fixture.bob,
        { bankId: null, displayName: 'Unnamed', kind: 'cash', currency: 'EUR' },
        4,
      );
      const own = await createdAccount(fixture, fixture.alice, { bankId: null, displayName: 'Own', kind: 'cash', currency: 'EUR' }, 5);
      await put(fixture, fixture.bob, bobs, manualEntry('2026-01-10', 100n));
      await fixture.sql`
        insert into manual_account_access (account_id, user_id, role, granted_by) values (${bobs}, ${fixture.alice}, 'viewer', ${fixture.bob})`;
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${unnamed}, ${fixture.alice}, 'viewer')`;
      const holdings = await new PostgresManualReads(fixture.db).figures(fixture.alice, since);
      expect(holdings.banks).toEqual([]);
      expect(holdings.accounts.map(({ id, role, bankId, sharedBy, latest }) => ({ id, role, bankId, sharedBy, latest }))).toEqual([
        {
          id: bobs,
          role: 'viewer',
          bankId: null,
          sharedBy: { username: 'bob', displayName: 'bob' },
          latest: manualEntry('2026-01-10', 100n),
        },
        { id: unnamed, role: 'viewer', bankId: null, sharedBy: null, latest: null },
        { id: own, role: 'owner', bankId: null, sharedBy: null, latest: null },
      ]);
      expect(holdings.accounts.some((account) => account.id === hidden)).toBe(false);
      const bobsView = await new PostgresManualReads(fixture.db).figures(fixture.bob, since);
      expect(bobsView.accounts.map(({ id, role, bankId, sharedBy }) => ({ id, role, bankId, sharedBy }))).toEqual([
        { id: bobs, role: 'owner', bankId: bobsBank, sharedBy: null },
        { id: hidden, role: 'owner', bankId: null, sharedBy: null },
        { id: unnamed, role: 'owner', bankId: null, sharedBy: null },
      ]);
    });
  });
});
