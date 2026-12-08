import { describe, expect, test } from 'bun:test';
import { ValidationError } from '../../src/banking/fints/checks';
import type { Database } from '../../src/storage/database';
import { type NewManualAccount, PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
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

const giro: NewManualAccount = { bankId: null, displayName: 'Giro', kind: 'checking', currency: 'EUR' };

async function accountRows({ sql }: ManualFixture) {
  return sql`
    select a.id, a.bank_id, a.display_name, a.kind, a.currency, a.created_at, x.user_id, x.role
    from manual_accounts a left join manual_account_access x on x.account_id = a.id
    order by a.created_at, a.id`;
}

async function seedAccounts({ sql }: ManualFixture, userId: string, count: number): Promise<void> {
  await sql`
    with created as (
      insert into manual_accounts (display_name, kind, currency, created_at)
      select 'Seeded ' || g, 'cash', 'EUR', now() from generate_series(1, ${count}) as g returning id
    )
    insert into manual_account_access (account_id, user_id, role) select id, ${userId}, 'owner' from created`;
}

describe.skipIf(!databaseAvailable)('PostgresManualAccounts', () => {
  test('create stores the account under a bank or under none with its owner access row', async () => {
    await withManualData(async (fixture) => {
      const bankId = await createdBank(fixture, fixture.alice, 'Bank');
      const depot = await createdAccount(fixture, fixture.alice, { bankId, displayName: 'Depot', kind: 'securities', currency: 'USD' }, 3);
      const wallet = await createdAccount(fixture, fixture.alice, { ...giro, displayName: 'Wallet', kind: 'cash' }, 4);
      expect(await accountRows(fixture)).toEqual([
        {
          id: depot,
          bank_id: bankId,
          display_name: 'Depot',
          kind: 'securities',
          currency: 'USD',
          created_at: at(3),
          user_id: fixture.alice,
          role: 'owner',
        },
        {
          id: wallet,
          bank_id: null,
          display_name: 'Wallet',
          kind: 'cash',
          currency: 'EUR',
          created_at: at(4),
          user_id: fixture.alice,
          role: 'owner',
        },
      ]);
    });
  });

  test("create under another user's, an unknown or a non-UUID bank is notFound and writes nothing", async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      const bobs = await createdBank(fixture, fixture.bob, 'Bob bank');
      for (const bankId of [bobs, missing, 'not-a-uuid'])
        expect(await accounts.create(fixture.alice, { ...giro, bankId }, at(2))).toEqual({ reason: 'notFound' });
      expect(await rowCount(fixture.sql, 'manual_accounts')).toBe(0);
      expect(await rowCount(fixture.sql, 'manual_account_access')).toBe(0);
    });
  });

  test('create for a missing or non-UUID user fails with stateWriteFailed', async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      for (const userId of [missing, 'not-a-uuid']) {
        const refusal = await accounts.create(userId, giro, at(1)).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(ValidationError);
        expect((refusal as ValidationError).reason).toBe('stateWriteFailed');
      }
      expect(await rowCount(fixture.sql, 'manual_accounts')).toBe(0);
    });
  });

  test('the 51st owned account is refused', async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      await seedAccounts(fixture, fixture.alice, 50);
      expect(await accounts.create(fixture.alice, giro, at(2))).toEqual({ reason: 'manualLimitReached' });
      expect(await accounts.create(fixture.bob, giro, at(2))).toEqual({ id: expect.any(String) });
      expect(await rowCount(fixture.sql, 'manual_accounts')).toBe(51);
    });
  });

  test('two concurrent creates at 49 accounts store exactly one', async () => {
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

  test('change sets the name, the kind or both and an empty change is done', async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      const id = await createdAccount(fixture, fixture.alice, giro);
      expect(await accounts.change(fixture.alice, id, { displayName: 'Daily' })).toBe('done');
      expect(await accounts.change(fixture.alice, id, { kind: 'savings' })).toBe('done');
      expect(await accounts.change(fixture.alice, id, {})).toBe('done');
      expect(await fixture.sql`select display_name, kind from manual_accounts`).toEqual([{ display_name: 'Daily', kind: 'savings' }]);
      expect(await accounts.change(fixture.alice, id, { displayName: 'Card', kind: 'creditCard' })).toBe('done');
      expect(await fixture.sql`select display_name, kind from manual_accounts`).toEqual([{ display_name: 'Card', kind: 'creditCard' }]);
    });
  });

  test('remove deletes the account with its access rows and entries', async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      const id = await createdAccount(fixture, fixture.alice, giro);
      const kept = await createdAccount(fixture, fixture.alice, giro, 3);
      const entries = new PostgresManualEntries(fixture.db);
      for (const accountId of [id, kept])
        expect(await entries.put(fixture.alice, accountId, { day: '2026-11-30', amountMinor: 1n, paidInMinor: null }, at(4))).toBe('done');
      expect(await accounts.remove(fixture.alice, id)).toBe('done');
      expect(await accounts.remove(fixture.alice, id)).toBe('notFound');
      expect(await fixture.sql`select id from manual_accounts`).toEqual([{ id: kept }]);
      expect(await rowCount(fixture.sql, 'manual_account_access')).toBe(1);
      expect(await fixture.sql`select account_id from manual_entries`).toEqual([{ account_id: kept }]);
    });
  });

  test("another user's, a viewed, an unknown or a non-UUID account is notFound and nothing changes", async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      const bobs = await createdAccount(fixture, fixture.bob, giro);
      const viewed = await createdAccount(fixture, fixture.bob, giro, 3);
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${viewed}, ${fixture.alice}, 'viewer')`;
      const before = await accountRows(fixture);
      for (const id of [bobs, viewed, missing, 'not-a-uuid']) {
        expect(await accounts.change(fixture.alice, id, { displayName: 'Mine' })).toBe('notFound');
        expect(await accounts.remove(fixture.alice, id)).toBe('notFound');
      }
      for (const userId of [missing, 'not-a-uuid']) {
        expect(await accounts.change(userId, bobs, { displayName: 'Mine' })).toBe('notFound');
        expect(await accounts.remove(userId, bobs)).toBe('notFound');
      }
      expect(await accountRows(fixture)).toEqual(before);
    });
  });

  test("list returns only the caller's banks and every readable account in creation order with the greatest day as latest", async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      const entries = new PostgresManualEntries(fixture.db);
      const late = await createdBank(fixture, fixture.alice, 'Late', 9);
      const early = await createdBank(fixture, fixture.alice, 'Early', 1);
      const bobsBank = await createdBank(fixture, fixture.bob, 'Bob bank', 5);
      const depot = await createdAccount(
        fixture,
        fixture.alice,
        { bankId: late, displayName: 'Depot', kind: 'securities', currency: 'EUR' },
        8,
      );
      const wallet = await createdAccount(fixture, fixture.alice, { ...giro, displayName: 'Wallet', kind: 'cash' }, 2);
      const bobs = await createdAccount(fixture, fixture.bob, { ...giro, bankId: bobsBank }, 3);
      const unnamed = await createdAccount(fixture, fixture.bob, giro, 4);
      await createdAccount(fixture, fixture.bob, { ...giro, displayName: 'Hidden' }, 6);
      await fixture.sql`
        insert into manual_account_access (account_id, user_id, role, granted_by) values (${bobs}, ${fixture.alice}, 'viewer', ${fixture.bob})`;
      await fixture.sql`insert into manual_account_access (account_id, user_id, role) values (${unnamed}, ${fixture.alice}, 'viewer')`;
      expect(await entries.put(fixture.alice, depot, { day: '2026-11-30', amountMinor: 700n, paidInMinor: 500n }, at(10))).toBe('done');
      expect(await entries.put(fixture.alice, depot, { day: '2026-10-31', amountMinor: 600n, paidInMinor: null }, at(11))).toBe('done');
      expect(await entries.put(fixture.bob, bobs, { day: '2026-11-01', amountMinor: 50n, paidInMinor: null }, at(12))).toBe('done');
      const owned = { role: 'owner', sharedBy: null } as const;
      expect(await accounts.list(fixture.alice)).toEqual({
        banks: [
          { id: early, name: 'Early' },
          { id: late, name: 'Late' },
        ],
        accounts: [
          { id: wallet, ...owned, bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR', latest: null },
          {
            id: bobs,
            role: 'viewer',
            sharedBy: { username: 'bob', displayName: 'bob' },
            bankId: null,
            displayName: 'Giro',
            kind: 'checking',
            currency: 'EUR',
            latest: { day: '2026-11-01', amountMinor: 50n, paidInMinor: null },
          },
          {
            id: unnamed,
            role: 'viewer',
            sharedBy: null,
            bankId: null,
            displayName: 'Giro',
            kind: 'checking',
            currency: 'EUR',
            latest: null,
          },
          {
            id: depot,
            ...owned,
            bankId: late,
            displayName: 'Depot',
            kind: 'securities',
            currency: 'EUR',
            latest: { day: '2026-11-30', amountMinor: 700n, paidInMinor: 500n },
          },
        ],
      });
      expect((await accounts.list(fixture.bob)).accounts.find((account) => account.id === bobs)).toMatchObject({
        role: 'owner',
        sharedBy: null,
        bankId: bobsBank,
      });
    });
  });

  test('list for a missing or non-UUID user is empty', async () => {
    await withManualData(async (fixture) => {
      const accounts = new PostgresManualAccounts(fixture.db);
      await createdAccount(fixture, fixture.alice, giro);
      for (const userId of [missing, 'not-a-uuid']) expect(await accounts.list(userId)).toEqual({ banks: [], accounts: [] });
    });
  });

  test('every write refuses a repeatable read transaction', async () => {
    await withManualData(async (fixture) => {
      const id = await createdAccount(fixture, fixture.alice, giro);
      const before = await accountRows(fixture);
      const writes = [
        (db: Database) => new PostgresManualAccounts(db).create(fixture.alice, giro, at(3)),
        (db: Database) => new PostgresManualAccounts(db).change(fixture.alice, id, { displayName: 'Other' }),
        (db: Database) => new PostgresManualAccounts(db).remove(fixture.alice, id),
      ];
      for (const write of writes) expect(await refusalUnderRepeatableRead(fixture.db, write)).toBe('stateWriteFailed');
      expect(await accountRows(fixture)).toEqual(before);
    });
  });
});
