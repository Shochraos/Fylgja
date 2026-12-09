import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { manualAccountKinds } from '../../src/manual-accounts/manual-account-kind';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../../src/preferences/preference-values';
import { viewPages } from '../../src/preferences/view-pages';
import { photoMaximumBytes } from '../../src/profile/photo-data';
import { photoContentTypes } from '../../src/profile/photo-format';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const roles = ['owner', 'viewer'] as const;
const userTables = [
  'sessions',
  'user_identities',
  'oidc_flows',
  'account_access',
  'depot_access',
  'manual_account_access',
  'user_preferences',
  'user_view_options',
  'user_photos',
] as const;

interface Items {
  readonly loginId: string;
  readonly accountId: string;
  readonly depotId: string;
  readonly manualId: string;
}

function accessTables(items: Items) {
  return [
    { table: 'account_access', item: 'account_id', id: items.accountId },
    { table: 'depot_access', item: 'depot_id', id: items.depotId },
    { table: 'manual_account_access', item: 'account_id', id: items.manualId },
  ] as const;
}

async function insertUser(sql: SQL, username: string): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, password_hash, created_at, updated_at)
    values (${username}, ${username}, null, now(), now()) returning id`;
  if (!user) throw new Error('no user');
  return user.id;
}

async function seedItems(sql: SQL, holder: string | null): Promise<Items> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
    values ('50010517', '50010517', false, now(), ${holder}) returning id`;
  if (!login) throw new Error('no login');
  const [account]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values ('checking', '50010517', 'DE02500105170000000000', 'EUR', now(), ${login.id}) returning id`;
  const [depot]: { id: string }[] = await sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values ('depot', '50010517', '0000000045', now(), ${login.id}) returning id`;
  const [manual]: { id: string }[] = await sql`
    insert into manual_accounts (display_name, kind, currency, created_at) values ('Cash', 'cash', 'EUR', now()) returning id`;
  if (!account || !depot || !manual) throw new Error('no item');
  return { loginId: login.id, accountId: account.id, depotId: depot.id, manualId: manual.id };
}

type PreferenceColumn = 'locale' | 'week_start' | 'theme' | 'colour_scheme' | 'start_page';

const preferenceColumns: readonly { column: PreferenceColumn; allowed: readonly string[]; refused: string }[] = [
  { column: 'locale', allowed: locales, refused: 'de_DE' },
  { column: 'week_start', allowed: weekStarts, refused: 'saturday' },
  { column: 'theme', allowed: themes, refused: 'sepia' },
  { column: 'colour_scheme', allowed: colourSchemes, refused: 'rose_pine' },
  { column: 'start_page', allowed: startPages, refused: 'forcast' },
];

function insertPreferences(sql: SQL, userId: string, change: Partial<Record<PreferenceColumn, string>> = {}) {
  const row = { locale: 'en-DE', week_start: 'monday', theme: 'system', colour_scheme: 'mono', start_page: 'dashboard', ...change };
  return sql`
    insert into user_preferences
      (user_id, locale, week_start, theme, colour_scheme, start_page, hide_amounts, compact_tables, updated_at)
    values (${userId}, ${row.locale}, ${row.week_start}, ${row.theme}, ${row.colour_scheme}, ${row.start_page}, false, false, now())`;
}

function insertViewOptions(sql: SQL, userId: string, page: string) {
  return sql`
    insert into user_view_options (user_id, page, options, updated_at)
    values (${userId}, ${page}, ${JSON.stringify({ panelOpen: true })}::jsonb, now())`;
}

function insertPhoto(sql: SQL, userId: string, contentType: string, size: number) {
  return sql`
    insert into user_photos (user_id, content_type, bytes, updated_at)
    values (${userId}, ${contentType}, ${Buffer.alloc(size, 1)}, now())`;
}

async function rowsOf(sql: SQL, userId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of userTables) {
    const [row]: { n: number }[] = await sql`select count(*)::int as n from ${sql(table)} where user_id = ${userId}`;
    counts[table] = row?.n ?? -1;
  }
  return counts;
}

describe.skipIf(!databaseAvailable)('PostgreSQL user schema', () => {
  test('every access table accepts owner and viewer, stamps granted_at and refuses another role', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const items = await seedItems(sql, null);
        const users = [await insertUser(sql, 'alice'), await insertUser(sql, 'bob'), await insertUser(sql, 'carol')];
        for (const { table, item, id } of accessTables(items)) {
          for (const [index, role] of roles.entries())
            await sql`insert into ${sql(table)} (${sql(item)}, user_id, role) values (${id}, ${users[index]}, ${role})`;
          await expect(sql`insert into ${sql(table)} (${sql(item)}, user_id, role) values (${id}, ${users[2]}, 'admin')`).rejects.toThrow(
            new RegExp(`"${table}_role_check"`),
          );
          expect(await sql`select role, granted_at is not null as stamped, granted_by from ${sql(table)} order by role`).toEqual([
            { role: 'owner', stamped: true, granted_by: null },
            { role: 'viewer', stamped: true, granted_by: null },
          ]);
        }
        expect(
          await sql`
            select table_name, is_nullable, data_type, column_default from information_schema.columns
            where table_schema = 'public' and column_name = 'granted_at' and table_name in ${sql(accessTables(items).map(({ table }) => table))}
            order by table_name`,
        ).toEqual(
          accessTables(items).map(({ table }) => ({
            table_name: table,
            is_nullable: 'NO',
            data_type: 'timestamp with time zone',
            column_default: 'now()',
          })),
        );
      });
    });
  });

  test("deleting a user cascades to its sessions, identities, sign-in flows, access rows and settings, keeps the items and the other user's rows, and clears granted_by on the rows it granted", async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const alice = await insertUser(sql, 'alice');
        const bob = await insertUser(sql, 'bob');
        const items = await seedItems(sql, bob);
        for (const userId of [alice, bob]) {
          await sql`insert into user_identities (user_id, issuer, subject, created_at) values (${userId}, 'https://idp.test', ${userId}, now())`;
          await sql`
            insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
            values (${Buffer.from(`token-${userId}`)}, ${userId}, now(), now(), now() + interval '1 day')`;
          await sql`
            insert into oidc_flows (state_hash, browser_binding_hash, nonce, code_verifier, purpose, user_id, expires_at)
            values (${Buffer.from(`state-${userId}`)}, ${Buffer.from('binding-hash')}, 'nonce', 'verifier', 'link', ${userId},
              now() + interval '10 minutes')`;
          await insertPreferences(sql, userId, { theme: 'light' });
          await insertViewOptions(sql, userId, 'dashboard');
          await insertPhoto(sql, userId, 'image/jpeg', 3);
        }
        for (const { table, item, id } of accessTables(items)) {
          await sql`insert into ${sql(table)} (${sql(item)}, user_id, role) values (${id}, ${alice}, 'owner')`;
          await sql`insert into ${sql(table)} (${sql(item)}, user_id, role, granted_by) values (${id}, ${bob}, 'viewer', ${alice})`;
        }
        const everyTable = (n: number) => Object.fromEntries(userTables.map((table) => [table, n]));
        expect(await rowsOf(sql, alice)).toEqual(everyTable(1));
        expect(await rowsOf(sql, bob)).toEqual(everyTable(1));
        await sql`delete from users where id = ${alice}`;
        expect(await rowsOf(sql, alice)).toEqual(everyTable(0));
        expect(await rowsOf(sql, bob)).toEqual(everyTable(1));
        for (const { table } of accessTables(items))
          expect(await sql`select user_id, role, granted_by from ${sql(table)}`).toEqual([
            { user_id: bob, role: 'viewer', granted_by: null },
          ]);
        expect(
          await sql`select (select count(*)::int from bank_logins) as logins, (select count(*)::int from accounts) as accounts,
            (select count(*)::int from depots) as depots, (select count(*)::int from manual_accounts) as manual`,
        ).toEqual([{ logins: 1, accounts: 1, depots: 1, manual: 1 }]);
      });
    });
  });

  test('refuses to delete a user who still holds a bank login until the login is gone', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const userId = await insertUser(sql, 'owner');
        await sql`
          insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
          values ('50010517', '50010517', false, now(), ${userId})`;
        await expect(sql`delete from users where id = ${userId}`).rejects.toThrow(/bank_logins_user_id_users_id_fk/);
        expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 1 }]);
        await sql`delete from bank_logins where user_id = ${userId}`;
        await sql`delete from users where id = ${userId}`;
        expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 0 }]);
      });
    });
  });

  test('manual accounts accept every kind and an upper-case currency, refuse another kind and currency, and keep amounts and paid-in within range', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const account = (kind: string, currency: string) =>
          sql`insert into manual_accounts (display_name, kind, currency, created_at) values ('A', ${kind}, ${currency}, now()) returning id`;
        for (const kind of manualAccountKinds) await account(kind, 'EUR');
        await account('cash', 'USD');
        await expect(account('loan', 'EUR')).rejects.toThrow(/manual_accounts_kind_check/);
        await expect(account('cash', 'eur')).rejects.toThrow(/manual_accounts_currency_check/);
        expect(await sql`select count(*)::int as n from manual_accounts`).toEqual([{ n: manualAccountKinds.length + 1 }]);
        const [row]: { id: string }[] = await account('securities', 'EUR');
        const entry = (day: string, amount: string, paidIn: string | null) =>
          sql`insert into manual_entries (account_id, day, amount_minor, paid_in_minor, entered_at)
            values (${row?.id}, ${day}, ${amount}::bigint, ${paidIn}::bigint, now())`;
        await expect(entry('2026-11-01', '1000000000000001', null)).rejects.toThrow(/manual_entries_amount_check/);
        await expect(entry('2026-11-02', '-1000000000000001', null)).rejects.toThrow(/manual_entries_amount_check/);
        await expect(entry('2026-11-03', '1', '-1')).rejects.toThrow(/manual_entries_paid_in_check/);
        await expect(entry('2026-11-04', '1', '1000000000000001')).rejects.toThrow(/manual_entries_paid_in_check/);
        await entry('2026-11-05', '-1000000000000000', '1000000000000000');
        await entry('2026-11-06', '1000000000000000', '0');
        await entry('2026-11-07', '0', null);
        expect(await sql`select count(*)::int as n from manual_entries`).toEqual([{ n: 3 }]);
      });
    });
  });

  test('preferences, view pages and photos accept every allowed value and refuse one outside each check', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const userId = await insertUser(sql, 'alice');
        for (const { column, allowed, refused } of preferenceColumns) {
          for (const value of allowed) {
            await insertPreferences(sql, userId, { [column]: value });
            await sql`delete from user_preferences where user_id = ${userId}`;
          }
          await expect(insertPreferences(sql, userId, { [column]: refused })).rejects.toThrow(
            new RegExp(`user_preferences_${column}_check`),
          );
        }
        for (const page of viewPages) await insertViewOptions(sql, userId, page);
        expect(await sql`select count(*)::int as n from user_view_options`).toEqual([{ n: viewPages.length }]);
        await expect(insertViewOptions(sql, userId, 'forecast')).rejects.toThrow(/user_view_options_page_check/);
        for (const contentType of photoContentTypes) {
          for (const size of [1, photoMaximumBytes]) {
            await insertPhoto(sql, userId, contentType, size);
            await sql`delete from user_photos where user_id = ${userId}`;
          }
        }
        await expect(insertPhoto(sql, userId, 'image/gif', 8)).rejects.toThrow(/user_photos_content_type_check/);
        await expect(insertPhoto(sql, userId, 'image/jpeg', photoMaximumBytes + 1)).rejects.toThrow(/user_photos_bytes_check/);
        await expect(insertPhoto(sql, userId, 'image/jpeg', 0)).rejects.toThrow(/user_photos_bytes_check/);
      });
    });
  });
});
