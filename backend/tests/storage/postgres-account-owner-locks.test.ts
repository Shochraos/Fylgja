import { describe, expect, test } from 'bun:test';
import { lockAccountOwners, lockAccountOwnership, lockAccountRows } from '../../src/storage/postgres-account-owner-locks';
import { insertAccess, withShares } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';

describe.skipIf(!databaseAvailable)('account owner locks', () => {
  test('lock account rows by id and return their logins, skipping missing ones', async () => {
    await withShares(async ({ db, sql, alice, bob, items }) => {
      await sql`update accounts set login_id = null where id = ${bob.held.accountId}`;
      const expected = [
        { id: items.account, loginId: alice.held.loginId },
        { id: bob.held.accountId, loginId: null },
      ].sort((left, right) => (left.id < right.id ? -1 : 1));
      await db.transaction(async (tx) => {
        expect(await lockAccountRows(tx, [bob.held.accountId, missing, items.account])).toEqual(expected);
        await expect(sql`select 1 from accounts where id = ${items.account} for update nowait`).rejects.toThrow();
      });
      expect(await db.transaction((tx) => lockAccountRows(tx, []))).toEqual([]);
    });
  });

  test('lock every access row of the accounts and return only owners per account', async () => {
    await withShares(async ({ db, sql, alice, bob, carol, items }) => {
      await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
      await insertAccess(sql, 'account', items.account, bob.userId, 'viewer', alice.userId);
      await db.transaction(async (tx) => {
        const owners = await lockAccountOwners(tx, [items.account, bob.held.accountId, missing]);
        expect(owners).toEqual(
          new Map([
            [items.account, [alice.userId, carol].sort()],
            [bob.held.accountId, [bob.userId]],
            [missing, []],
          ]),
        );
        await expect(
          sql`select 1 from account_access where account_id = ${items.account} and user_id = ${bob.userId} for update nowait`,
        ).rejects.toThrow();
      });
      expect(await db.transaction((tx) => lockAccountOwners(tx, []))).toEqual(new Map());
    });
  });

  test('lock the rows and access rows of every account once, however often an id is given', async () => {
    await withShares(async ({ db, sql, alice, bob, carol, items }) => {
      await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
      await db.transaction(async (tx) => {
        const ownership = await lockAccountOwnership(tx, [items.account, bob.held.accountId, items.account]);
        expect(ownership.accounts).toEqual(
          [
            { id: items.account, loginId: alice.held.loginId },
            { id: bob.held.accountId, loginId: bob.held.loginId },
          ].sort((left, right) => (left.id < right.id ? -1 : 1)),
        );
        expect(ownership.owners).toEqual(
          new Map([
            [items.account, [alice.userId, carol].sort()],
            [bob.held.accountId, [bob.userId]],
          ]),
        );
        await expect(sql`select 1 from accounts where id = ${bob.held.accountId} for update nowait`).rejects.toThrow();
        await expect(
          sql`select 1 from account_access where account_id = ${items.account} and user_id = ${carol} for update nowait`,
        ).rejects.toThrow();
      });
    });
  });
});
