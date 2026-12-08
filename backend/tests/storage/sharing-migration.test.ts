import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { migrateFully, withDatabaseAtMigration } from '../fixtures/migration-database';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable } from '../fixtures/test-database';

const manualMigration = '0010_clumsy_hannibal_king';
const accessTables = ['account_access', 'depot_access', 'manual_account_access'] as const;

type Seeded = { userId: string; loginId: string; accountId: string; depotId: string; manualId: string };

async function insertUser(sql: SQL, username: string): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, created_at, updated_at)
    values (${username}, ${username}, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z') returning id`;
  if (!user) throw new Error('no user');
  return user.id;
}

async function seedManualVersion(sql: SQL): Promise<Seeded> {
  const userId = await insertUser(sql, 'alice');
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
    values ('50010517', '50010517', false, now(), ${userId}) returning id`;
  const [account]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values ('alice-checking', '50010517', 'DE02500105170000000000', 'EUR', now(), ${login?.id}) returning id`;
  const [depot]: { id: string }[] = await sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values ('alice-depot', '50010517', '0000000045', now(), ${login?.id}) returning id`;
  const [manual]: { id: string }[] = await sql`
    insert into manual_accounts (display_name, kind, currency, created_at) values ('Cash', 'cash', 'EUR', now()) returning id`;
  if (!login || !account || !depot || !manual) throw new Error('no seed');
  await sql`insert into account_access (account_id, user_id, role) values (${account.id}, ${userId}, 'owner')`;
  await sql`insert into depot_access (depot_id, user_id, role) values (${depot.id}, ${userId}, 'owner')`;
  await sql`insert into manual_account_access (account_id, user_id, role) values (${manual.id}, ${userId}, 'owner')`;
  return { userId, loginId: login.id, accountId: account.id, depotId: depot.id, manualId: manual.id };
}

async function accessSummary(sql: SQL, table: string) {
  return sql`
    select count(*)::int as n, count(*) filter (where granted_by is null)::int as ungranted,
      count(*) filter (where granted_at is not null)::int as dated
    from ${sql(table)}`;
}

async function grantedAtShapes(sql: SQL) {
  return sql`
    select table_name, is_nullable, data_type, column_default from information_schema.columns
    where table_schema = 'public' and column_name = 'granted_at' and table_name in ${sql([...accessTables])}
    order by table_name`;
}

async function withSharingVersion(run: (sql: SQL, seeded: Seeded) => Promise<void>): Promise<void> {
  await withDatabaseAtMigration(manualMigration, async (database) => {
    const seeded = await withClient(database, seedManualVersion);
    await migrateFully(database);
    await withClient(database, (sql) => run(sql, seeded));
  });
}

describe.skipIf(!databaseAvailable)('the sharing migration', () => {
  test('keeps every access row with granted_by null and a granted_at', async () => {
    await withSharingVersion(async (sql) => {
      for (const table of accessTables) expect(await accessSummary(sql, table)).toEqual([{ n: 1, ungranted: 1, dated: 1 }]);
      expect(await grantedAtShapes(sql)).toEqual(
        accessTables.map((table) => ({
          table_name: table,
          is_nullable: 'NO',
          data_type: 'timestamp with time zone',
          column_default: 'now()',
        })),
      );
      expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 13 }]);
    });
  });

  test('an account may have no login', async () => {
    await withSharingVersion(async (sql, seeded) => {
      await sql`update accounts set login_id = null where id = ${seeded.accountId}`;
      expect(await sql`select login_id from accounts`).toEqual([{ login_id: null }]);
      await expect(sql`update depots set login_id = null where id = ${seeded.depotId}`).rejects.toThrow(/not-null constraint/);
    });
  });

  test('deleting the granting user keeps the row and clears granted_by', async () => {
    await withSharingVersion(async (sql, seeded) => {
      const viewer = await insertUser(sql, 'bob');
      await sql`
        insert into account_access (account_id, user_id, role, granted_by) values (${seeded.accountId}, ${viewer}, 'viewer', ${seeded.userId})`;
      await sql`
        insert into depot_access (depot_id, user_id, role, granted_by) values (${seeded.depotId}, ${viewer}, 'viewer', ${seeded.userId})`;
      await sql`
        insert into manual_account_access (account_id, user_id, role, granted_by)
        values (${seeded.manualId}, ${viewer}, 'viewer', ${seeded.userId})`;
      await sql`update bank_logins set user_id = null where id = ${seeded.loginId}`;
      await sql`delete from users where id = ${seeded.userId}`;
      for (const table of accessTables)
        expect(await sql`select user_id, granted_by from ${sql(table)}`).toEqual([{ user_id: viewer, granted_by: null }]);
    });
  });
});
