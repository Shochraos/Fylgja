import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { removeUserAssignmentsOnAccount } from '../../src/storage/postgres-account-assignments';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { accounts } from '../../src/storage/schema';
import { seedAccount, seedBookings } from '../fixtures/read-api-data';
import { assignedBookings, categoryOf, insertAccess, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const days = [
  { bookingDate: '2026-01-05', amountMinor: -100n },
  { bookingDate: '2026-01-06', amountMinor: -200n },
];

describe.skipIf(!databaseAvailable)('removeUserAssignmentsOnAccount', () => {
  test("deletes only that user's rows on that account", async () => {
    await withShares(async ({ sql, db, alice, carol, items }) => {
      const categories = new PostgresCategories(db);
      const second = await seedAccount(sql, alice, 'alice-second');
      const accountIds = [items.account, second];
      const booked = [...(await seedBookings(sql, items.account, days)), ...(await seedBookings(sql, second, days))];
      for (const accountId of accountIds) await insertAccess(sql, 'account', accountId, carol, 'owner', alice.userId);
      for (const userId of [alice.userId, carol])
        expect(await categories.assign(userId, booked, await categoryOf(categories, userId))).toBe('done');
      await db.transaction(async (tx) => {
        await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, items.account)).for('no key update');
        await removeUserAssignmentsOnAccount(tx, carol, items.account);
      });
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
      expect(await assignedBookings(sql, carol, second)).toHaveLength(2);
      for (const accountId of accountIds) expect(await assignedBookings(sql, alice.userId, accountId)).toHaveLength(2);
    });
  });
});
