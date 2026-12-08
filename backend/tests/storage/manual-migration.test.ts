import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { migrateFully, withDatabaseAtMigration } from '../fixtures/migration-database';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const categoriesMigration = '0009_fair_black_crow';
const manualTables = ['manual_account_access', 'manual_accounts', 'manual_banks', 'manual_entries'];

async function seedCategoriesVersion(sql: SQL): Promise<void> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, created_at, updated_at)
    values ('alice', 'Alice', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z') returning id`;
  if (!user) throw new Error('no user');
  await sql`insert into categories (user_id, name, colour, built_in) values (${user.id}, 'Food', 3, null)`;
  await sql`insert into categories (user_id, name, colour, built_in) values (${user.id}, 'Transfer', 10, 'transfer')`;
}

function kept(sql: SQL) {
  return Promise.all([sql`select * from users order by id`, sql`select * from categories order by id`]);
}

async function presentTables(sql: SQL): Promise<string[]> {
  const rows: { table_name: string }[] = await sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_name like 'manual_%' order by table_name`;
  return rows.map((row) => row.table_name);
}

describe.skipIf(!databaseAvailable)('the manual accounts migration', () => {
  test('keeps users and categories unchanged and adds the four empty manual tables with their constraints', async () => {
    await withDatabaseAtMigration(categoriesMigration, async (database) => {
      const before = await withClient(database, async (sql) => {
        await seedCategoriesVersion(sql);
        expect(await presentTables(sql)).toEqual([]);
        return kept(sql);
      });
      await migrateFully(database);
      await withClient(database, async (sql) => {
        const [users, categories] = await kept(sql);
        expect(users).toEqual(before[0].map((row: object) => ({ ...row, password_changed_at: null })));
        expect(categories).toEqual(before[1]);
        expect(await presentTables(sql)).toEqual(manualTables);
        for (const table of manualTables) expect(await sql`select count(*)::int as n from ${sql(table)}`).toEqual([{ n: 0 }]);
        expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 13 }]);
        expect(
          await sql`
            select conname from pg_constraint
            where conrelid in ('public.manual_banks'::regclass, 'public.manual_accounts'::regclass,
              'public.manual_account_access'::regclass, 'public.manual_entries'::regclass) and contype <> 'n'
            order by conname`,
        ).toEqual([
          { conname: 'manual_account_access_account_id_manual_accounts_id_fk' },
          { conname: 'manual_account_access_account_id_user_id_pk' },
          { conname: 'manual_account_access_granted_by_users_id_fk' },
          { conname: 'manual_account_access_role_check' },
          { conname: 'manual_account_access_user_id_users_id_fk' },
          { conname: 'manual_accounts_bank_id_manual_banks_id_fk' },
          { conname: 'manual_accounts_currency_check' },
          { conname: 'manual_accounts_kind_check' },
          { conname: 'manual_accounts_pkey' },
          { conname: 'manual_banks_pkey' },
          { conname: 'manual_banks_user_id_users_id_fk' },
          { conname: 'manual_entries_account_id_day_pk' },
          { conname: 'manual_entries_account_id_manual_accounts_id_fk' },
          { conname: 'manual_entries_amount_check' },
          { conname: 'manual_entries_paid_in_check' },
        ]);
        expect(
          await sql`select indexname from pg_indexes where tablename like 'manual_%' and indexname like '%_idx' order by indexname`,
        ).toEqual([
          { indexname: 'manual_account_access_user_id_idx' },
          { indexname: 'manual_accounts_bank_id_idx' },
          { indexname: 'manual_banks_user_id_idx' },
        ]);
      });
    });
  });

  test('the checks refuse a kind, a currency, a role, an amount and a paid-in outside their ranges', async () => {
    await withDatabaseAtMigration(categoriesMigration, async (database) => {
      await migrateFully(database);
      await withClient(database, async (sql) => {
        const [user]: { id: string }[] = await sql`
          insert into users (username, display_name, created_at, updated_at) values ('bob', 'Bob', now(), now()) returning id`;
        const account = (kind: string, currency: string) =>
          sql`insert into manual_accounts (display_name, kind, currency, created_at) values ('A', ${kind}, ${currency}, now()) returning id`;
        await expect(account('loan', 'EUR')).rejects.toThrow(/manual_accounts_kind_check/);
        await expect(account('cash', 'eur')).rejects.toThrow(/manual_accounts_currency_check/);
        const [row]: { id: string }[] = await account('securities', 'EUR');
        await expect(
          sql`insert into manual_account_access (account_id, user_id, role) values (${row?.id}, ${user?.id}, 'editor')`,
        ).rejects.toThrow(/manual_account_access_role_check/);
        const entry = (day: string, amount: string, paidIn: string | null) =>
          sql`insert into manual_entries (account_id, day, amount_minor, paid_in_minor, entered_at)
            values (${row?.id}, ${day}, ${amount}::bigint, ${paidIn}::bigint, now())`;
        await expect(entry('2026-11-01', '1000000000000001', null)).rejects.toThrow(/manual_entries_amount_check/);
        await expect(entry('2026-11-02', '-1000000000000001', null)).rejects.toThrow(/manual_entries_amount_check/);
        await expect(entry('2026-11-03', '1', '-1')).rejects.toThrow(/manual_entries_paid_in_check/);
        await expect(entry('2026-11-04', '1', '1000000000000001')).rejects.toThrow(/manual_entries_paid_in_check/);
        await entry('2026-11-05', '-1000000000000000', '1000000000000000');
        await entry('2026-11-06', '1000000000000000', '0');
        expect(await sql`select count(*)::int as n from manual_entries`).toEqual([{ n: 2 }]);
      });
    });
  });
});
