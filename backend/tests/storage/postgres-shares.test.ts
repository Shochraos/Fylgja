import { describe, expect, test } from 'bun:test';
import type { AccessRole } from '../../src/access/item-access';
import type { Database } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresShares, type ShareRecord } from '../../src/storage/postgres-shares';
import { seedBareUser } from '../fixtures/held-data';
import { refusalUnderRepeatableRead } from '../fixtures/manual-data';
import { seedAccount, seedBookings } from '../fixtures/read-api-data';
import {
  accessRows,
  assignedBookings,
  categoryOf,
  granted,
  grantedAt,
  insertAccess,
  ownedAt,
  rowVersion,
  seedUsers,
  shareKinds,
  withShares,
} from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const days = [
  { bookingDate: '2026-01-05', amountMinor: -100n },
  { bookingDate: '2026-01-06', amountMinor: -200n },
];

function person(username: string) {
  return { username, displayName: username };
}

describe.skipIf(!databaseAvailable)('PostgresShares', () => {
  test('an owner lists every row with the holder flag and who shared it', async () => {
    await withShares(async ({ shares, alice, bob, carol, items }) => {
      for (const kind of shareKinds) {
        const role: AccessRole = kind === 'account' ? 'owner' : 'viewer';
        await granted(shares, kind, alice.userId, items[kind], { username: 'carol', role });
        await granted(shares, kind, alice.userId, items[kind], { username: 'bob', role: 'viewer' });
        const expected: ShareRecord[] = [
          { userId: alice.userId, ...person('alice'), role: 'owner', holder: kind === 'account', sharedBy: null, grantedAt: ownedAt },
          { userId: bob.userId, ...person('bob'), role: 'viewer', holder: false, sharedBy: person('alice'), grantedAt },
          { userId: carol, ...person('carol'), role, holder: false, sharedBy: person('alice'), grantedAt },
        ];
        expect(await shares.list(kind, alice.userId, items[kind])).toEqual(expected);
        if (kind === 'account') expect(await shares.list(kind, carol, items[kind])).toEqual(expected);
      }
    });
  });

  test('a viewer, a stranger, an unknown item or a non-UUID gets notFound and changes nothing', async () => {
    await withShares(async ({ sql, shares, alice, bob, carol, items }) => {
      for (const kind of shareKinds) {
        await insertAccess(sql, kind, items[kind], bob.userId, 'viewer');
        const before = await accessRows(sql, kind, items[kind]);
        const calls: readonly [string, string][] = [
          [bob.userId, items[kind]],
          [carol, items[kind]],
          [alice.userId, missing],
          [alice.userId, 'not-a-uuid'],
          ['not-a-uuid', items[kind]],
        ];
        for (const [caller, item] of calls) {
          expect(await shares.list(kind, caller, item)).toBe('notFound');
          expect(await shares.grant(kind, caller, item, { username: 'carol', role: 'viewer' }, grantedAt)).toEqual({ kind: 'notFound' });
          expect(await shares.grant(kind, caller, item, { username: 'nobody', role: 'owner' }, grantedAt)).toEqual({ kind: 'notFound' });
          expect(await shares.change(kind, caller, item, alice.userId, 'viewer')).toBe('notFound');
          expect(await shares.revoke(kind, caller, item, alice.userId)).toBe('notFound');
        }
        expect(await accessRows(sql, kind, items[kind])).toEqual(before);
      }
    });
  });

  test('granting a viewer stores who granted it and when', async () => {
    await withShares(async ({ sql, shares, alice, bob, items }) => {
      for (const kind of shareKinds) {
        const result = await shares.grant(kind, alice.userId, items[kind], { username: 'Bob', role: 'viewer' }, grantedAt);
        expect(result).toEqual({
          kind: 'granted',
          share: { userId: bob.userId, ...person('bob'), role: 'viewer', holder: false, sharedBy: person('alice'), grantedAt },
        });
        expect(await accessRows(sql, kind, items[kind])).toEqual([
          { user_id: alice.userId, role: 'owner', granted_by: null, granted_at: ownedAt },
          { user_id: bob.userId, role: 'viewer', granted_by: alice.userId, granted_at: grantedAt },
        ]);
      }
    });
  });

  test('refuses an owner grant on depots and manual accounts, unknown or disabled users, oneself and an existing row', async () => {
    await withShares(async ({ sql, shares, alice, bob, items }) => {
      await sql`update users set disabled_at = now() where id = ${bob.userId}`;
      for (const kind of shareKinds) {
        const grant = (username: string, role: 'owner' | 'viewer' = 'viewer') =>
          shares.grant(kind, alice.userId, items[kind], { username, role }, grantedAt);
        if (kind !== 'account') expect(await grant('carol', 'owner')).toEqual({ kind: 'invalidRequest' });
        for (const username of ['nobody', 'bob', 'caro', '']) expect(await grant(username)).toEqual({ kind: 'userNotFound' });
        expect(await grant('ALICE')).toEqual({ kind: 'selfAction' });
        expect((await grant('carol')).kind).toBe('granted');
        expect(await grant('Carol')).toEqual({ kind: 'alreadyShared' });
        if (kind === 'account') expect(await grant('carol', 'owner')).toEqual({ kind: 'alreadyShared' });
        expect((await accessRows(sql, kind, items[kind])).map((row) => row.role)).toEqual(['owner', 'viewer']);
      }
    });
  });

  test('the 21st row of an item is shareLimitReached', async () => {
    await withShares(async ({ sql, shares, alice, items }) => {
      const viewers = await seedUsers(sql, 18);
      for (const kind of shareKinds) {
        for (const viewer of viewers) await insertAccess(sql, kind, items[kind], viewer, 'viewer');
        expect((await shares.grant(kind, alice.userId, items[kind], { username: 'carol', role: 'viewer' }, grantedAt)).kind).toBe(
          'granted',
        );
        expect(await shares.grant(kind, alice.userId, items[kind], { username: 'bob', role: 'viewer' }, grantedAt)).toEqual({
          kind: 'shareLimitReached',
        });
        expect(await accessRows(sql, kind, items[kind])).toHaveLength(20);
      }
    });
  });

  test('co-ownership is ibanTracked when the recipient owns that IBAN, while a viewer share is not', async () => {
    await withShares(async ({ sql, shares, alice, bob, carol, items }) => {
      const account = items.account;
      expect(await shares.grant('account', alice.userId, account, { username: 'bob', role: 'owner' }, grantedAt)).toEqual({
        kind: 'ibanTracked',
      });
      expect((await granted(shares, 'account', alice.userId, account, { username: 'bob', role: 'viewer' })).role).toBe('viewer');
      expect(await shares.change('account', alice.userId, account, bob.userId, 'owner')).toBe('ibanTracked');
      await insertAccess(sql, 'account', bob.held.accountId, carol, 'viewer');
      expect((await granted(shares, 'account', alice.userId, account, { username: 'carol', role: 'owner' })).role).toBe('owner');
      const roles = new Map((await accessRows(sql, 'account', account)).map(({ user_id, role }) => [user_id, role]));
      expect(roles).toEqual(
        new Map([
          [alice.userId, 'owner'],
          [bob.userId, 'viewer'],
          [carol, 'owner'],
        ]),
      );
    });
  });

  test('the holder row cannot be changed or revoked, and a co-owner manages another co-owner', async () => {
    await withShares(async ({ sql, shares, alice, carol, items }) => {
      const dave = await seedBareUser(sql, 'dave');
      for (const username of ['carol', 'dave']) await granted(shares, 'account', alice.userId, items.account, { username, role: 'owner' });
      expect(await shares.change('account', carol, items.account, alice.userId, 'viewer')).toBe('holderAccess');
      expect(await shares.revoke('account', carol, items.account, alice.userId)).toBe('holderAccess');
      expect(await shares.change('account', carol, items.account, dave, 'viewer')).toBe('done');
      expect(await shares.change('account', carol, items.account, dave, 'owner')).toBe('done');
      expect(await shares.revoke('account', carol, items.account, dave)).toBe('done');
      expect(await shares.revoke('account', carol, items.account, dave)).toBe('notFound');
      expect((await accessRows(sql, 'account', items.account)).map((row) => row.user_id)).toEqual([alice.userId, carol]);
    });
  });

  test('change and revoke refuse oneself, a user without a row and a role the kind does not take; the same role writes nothing', async () => {
    await withShares(async ({ sql, shares, alice, bob, carol, items }) => {
      for (const kind of shareKinds) {
        await granted(shares, kind, alice.userId, items[kind], { username: 'carol', role: 'viewer' });
        expect(await shares.change(kind, alice.userId, items[kind], alice.userId, 'viewer')).toBe('selfAction');
        expect(await shares.revoke(kind, alice.userId, items[kind], alice.userId)).toBe('selfAction');
        for (const target of [bob.userId, missing, 'not-a-uuid']) {
          expect(await shares.change(kind, alice.userId, items[kind], target, 'viewer')).toBe('notFound');
          expect(await shares.revoke(kind, alice.userId, items[kind], target)).toBe('notFound');
        }
        if (kind !== 'account') expect(await shares.change(kind, alice.userId, items[kind], carol, 'owner')).toBe('invalidRequest');
        const version = await rowVersion(sql, kind, items[kind], carol);
        expect(await shares.change(kind, alice.userId, items[kind], carol, 'viewer')).toBe('done');
        expect(await rowVersion(sql, kind, items[kind], carol)).toBe(version);
        expect(await shares.revoke(kind, alice.userId, items[kind], carol)).toBe('done');
        expect((await accessRows(sql, kind, items[kind])).map((row) => row.user_id)).toEqual([alice.userId]);
      }
    });
  });

  test('demoting or revoking a co-owner deletes exactly their assignments on that account', async () => {
    await withShares(async ({ sql, db, shares, alice, carol, items }) => {
      const categories = new PostgresCategories(db);
      const second = await seedAccount(sql, alice, 'alice-second');
      const here = await seedBookings(sql, items.account, days);
      const there = await seedBookings(sql, second, days);
      for (const account of [items.account, second]) await insertAccess(sql, 'account', account, carol, 'owner', alice.userId);
      const carolsFood = await categoryOf(categories, carol);
      const alicesFood = await categoryOf(categories, alice.userId);
      const assignAll = async () => {
        expect(await categories.assign(carol, [...here, ...there], carolsFood)).toBe('done');
        expect(await categories.assign(alice.userId, here, alicesFood)).toBe('done');
      };
      const unchanged = async () => {
        expect(await assignedBookings(sql, carol, second)).toHaveLength(2);
        expect(await assignedBookings(sql, alice.userId, items.account)).toHaveLength(2);
      };
      await assignAll();
      expect(await shares.change('account', alice.userId, items.account, carol, 'viewer')).toBe('done');
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
      await unchanged();
      expect(await shares.change('account', alice.userId, items.account, carol, 'owner')).toBe('done');
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
      await assignAll();
      expect(await shares.revoke('account', alice.userId, items.account, carol)).toBe('done');
      expect(await assignedBookings(sql, carol, items.account)).toEqual([]);
      await unchanged();
    });
  });

  test('uppercase IDs and usernames work', async () => {
    await withShares(async ({ shares, alice, carol, items }) => {
      for (const kind of shareKinds) {
        const [caller, item, target] = [alice.userId, items[kind], carol].map((id) => id.toUpperCase()) as [string, string, string];
        const result = await shares.grant(kind, caller, item, { username: 'CAROL', role: 'viewer' }, grantedAt);
        expect(result.kind === 'granted' && result.share.userId).toBe(carol);
        expect(await shares.list(kind, caller, item)).toHaveLength(2);
        expect(await shares.change(kind, caller, item, target, 'viewer')).toBe('done');
        expect(await shares.revoke(kind, caller, item, target)).toBe('done');
      }
    });
  });

  test('every share write refuses a repeatable read transaction', async () => {
    await withShares(async ({ sql, db, alice, bob, items }) => {
      await insertAccess(sql, 'account', items.account, bob.userId, 'viewer');
      const writes = [
        (inner: Database) =>
          new PostgresShares(inner).grant('account', alice.userId, items.account, { username: 'carol', role: 'viewer' }, grantedAt),
        (inner: Database) => new PostgresShares(inner).change('account', alice.userId, items.account, bob.userId, 'viewer'),
        (inner: Database) => new PostgresShares(inner).revoke('account', alice.userId, items.account, bob.userId),
      ];
      for (const write of writes) expect(await refusalUnderRepeatableRead(db, write)).toBe('stateWriteFailed');
      expect(await accessRows(sql, 'account', items.account)).toHaveLength(2);
    });
  });

  test('neighbouring refusals keep their order', async () => {
    await withShares(async ({ sql, shares, alice, bob, carol, items }) => {
      expect(await shares.grant('depot', alice.userId, items.depot, { username: 'nobody', role: 'owner' }, grantedAt)).toEqual({
        kind: 'invalidRequest',
      });
      expect(await shares.change('depot', alice.userId, items.depot, carol, 'owner')).toBe('notFound');
      await insertAccess(sql, 'account', bob.held.accountId, carol, 'owner');
      await insertAccess(sql, 'account', items.account, bob.userId, 'viewer');
      for (const viewer of await seedUsers(sql, 18)) await insertAccess(sql, 'account', items.account, viewer, 'viewer');
      expect(await shares.grant('account', alice.userId, items.account, { username: 'bob', role: 'viewer' }, grantedAt)).toEqual({
        kind: 'alreadyShared',
      });
      expect(await shares.grant('account', alice.userId, items.account, { username: 'carol', role: 'owner' }, grantedAt)).toEqual({
        kind: 'shareLimitReached',
      });
    });
  });

  test('an uppercase target ID is still the holder or the caller', async () => {
    await withShares(async ({ shares, alice, carol, items }) => {
      await granted(shares, 'account', alice.userId, items.account, { username: 'carol', role: 'owner' });
      const holder = alice.userId.toUpperCase();
      expect(await shares.revoke('account', carol, items.account, holder)).toBe('holderAccess');
      expect(await shares.change('account', carol, items.account, holder, 'viewer')).toBe('holderAccess');
      expect(await shares.change('account', alice.userId, items.account, holder, 'viewer')).toBe('selfAction');
      expect(await shares.revoke('account', alice.userId, items.account, holder)).toBe('selfAction');
    });
  });

  test('a co-owner grant records the co-owner as the granter', async () => {
    await withShares(async ({ sql, shares, alice, bob, carol, items }) => {
      await granted(shares, 'account', alice.userId, items.account, { username: 'carol', role: 'owner' });
      const share = await granted(shares, 'account', carol, items.account, { username: 'bob', role: 'viewer' });
      expect(share.sharedBy).toEqual(person('carol'));
      expect((await accessRows(sql, 'account', items.account)).find((row) => row.user_id === bob.userId)?.granted_by).toBe(carol);
      const listed = await shares.list('account', alice.userId, items.account);
      expect(listed !== 'notFound' && listed.find((row) => row.userId === bob.userId)?.sharedBy).toEqual(person('carol'));
    });
  });
});
