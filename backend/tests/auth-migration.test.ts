import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../src/banking/state-values';
import { migrateFully, withDatabaseAtMigration } from './fixtures/migration-database';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const loginKey = '50010517';
const depotMigration = '0003_harsh_jetstream';

async function seedLogin(sql: SQL): Promise<{ loginId: string; accountId: string; depotId: string }> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at)
    values (${loginKey}, ${loginKey}, false, now()) returning id`;
  if (!login) throw new Error('no login');
  const [account]: { id: string }[] = await sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values ('migrated-account', ${loginKey}, 'DE02500105170000000000', 'EUR', now(), ${login.id}) returning id`;
  if (!account) throw new Error('no account');
  const [depot]: { id: string }[] = await sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values ('migrated-depot', ${loginKey}, '0000000045', now(), ${login.id}) returning id`;
  if (!depot) throw new Error('no depot');
  return { loginId: login.id, accountId: account.id, depotId: depot.id };
}

async function seedBooking(sql: SQL, accountId: string): Promise<void> {
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, added)
    values (${accountId}, now(), now(), '2026-01-01', '2026-01-31', 'complete', 1) returning id`;
  if (!run) throw new Error('no run');
  const matchKey = stateDigest(['booking', '2026-01-05']);
  await sql`
    insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
      occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
    values (${stateDigest(['booking-id', matchKey])}, ${accountId}, '2026-01-05', '2026-01-05', 9007199254740993, 'EUR', 'booked',
      'migrated booking', ${matchKey}, 1, ${stateDigest(['text'])}, null, ${run.id}, ${run.id}, now())`;
}

function kept(sql: SQL) {
  return Promise.all([
    sql`select id, login_key, bank_code, auth_halted, session_ciphertext, run_started_at, updated_at from bank_logins order by id`,
    sql`select id, account_key, bank_code, iban, currency, created_at, login_id from accounts order by id`,
    sql`select * from bookings order by id`,
    sql`select * from sync_runs order by id`,
    sql`select id, depot_key, bank_code, depot_number, created_at, login_id from depots order by id`,
  ]);
}

async function seedUser(sql: SQL): Promise<string> {
  const [user]: { id: string }[] = await sql`
    insert into users (username, display_name, password_hash, created_at, updated_at)
    values ('owner', 'Owner', null, now(), now()) returning id`;
  if (!user) throw new Error('no user');
  return user.id;
}

describe.skipIf(!databaseAvailable)('the auth migration', () => {
  test('migrates a database at migration 0003 with live-check data and keeps every row', async () => {
    await withDatabaseAtMigration(depotMigration, async (database) => {
      const before = await withClient(database, async (sql) => {
        const { accountId } = await seedLogin(sql);
        await seedBooking(sql, accountId);
        expect(await sql`select to_regclass('public.users') as name`).toEqual([{ name: null }]);
        return kept(sql);
      });
      await migrateFully(database);
      await withClient(database, async (sql) => {
        expect(await kept(sql)).toEqual(before);
        expect(await sql`select login_key, user_id from bank_logins`).toEqual([{ login_key: loginKey, user_id: null }]);
        expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([{ n: 7 }]);
      });
    });
  });

  test('seeds exactly one settings row with registration closed', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        expect(await sql`select id, registration_open from app_settings`).toEqual([{ id: 1, registration_open: false }]);
      });
    });
  });

  test('refuses a second settings row', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        await expect(sql`insert into app_settings (id, registration_open, updated_at) values (2, false, now())`).rejects.toThrow(
          /app_settings_id_check/,
        );
        expect(await sql`select count(*)::int as n from app_settings`).toEqual([{ n: 1 }]);
      });
    });
  });

  test('cascades a user delete to sessions, identities, flows and access rows', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const { accountId, depotId } = await seedLogin(sql);
        const userId = await seedUser(sql);
        await sql`insert into user_identities (user_id, issuer, subject, created_at) values (${userId}, 'https://idp.test', 'sub-1', now())`;
        await sql`
          insert into sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
          values (${Buffer.from('token-hash')}, ${userId}, now(), now(), now() + interval '1 day')`;
        await sql`
          insert into oidc_flows (state_hash, browser_binding_hash, nonce, code_verifier, purpose, user_id, expires_at)
          values (${Buffer.from('state-hash')}, ${Buffer.from('binding-hash')}, 'nonce', 'verifier', 'link', ${userId},
            now() + interval '10 minutes')`;
        await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${userId}, 'owner')`;
        await sql`insert into depot_access (depot_id, user_id, role) values (${depotId}, ${userId}, 'viewer')`;
        const counts = () => sql`
          select (select count(*)::int from sessions) as sessions, (select count(*)::int from user_identities) as identities,
            (select count(*)::int from oidc_flows) as flows, (select count(*)::int from account_access) as accounts,
            (select count(*)::int from depot_access) as depots`;
        expect(await counts()).toEqual([{ sessions: 1, identities: 1, flows: 1, accounts: 1, depots: 1 }]);
        await sql`delete from users where id = ${userId}`;
        expect(await counts()).toEqual([{ sessions: 0, identities: 0, flows: 0, accounts: 0, depots: 0 }]);
        expect(await sql`select id from accounts`).toEqual([{ id: accountId }]);
        expect(await sql`select id from depots`).toEqual([{ id: depotId }]);
      });
    });
  });

  test('refuses to delete a user who still holds a bank login until the login is gone', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const userId = await seedUser(sql);
        await sql`
          insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
          values (${loginKey}, ${loginKey}, false, now(), ${userId})`;
        await expect(sql`delete from users where id = ${userId}`).rejects.toThrow(/bank_logins_user_id_users_id_fk/);
        expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 1 }]);
        await sql`delete from bank_logins where user_id = ${userId}`;
        await sql`delete from users where id = ${userId}`;
        expect(await sql`select count(*)::int as n from users`).toEqual([{ n: 0 }]);
      });
    });
  });

  test('refuses an access role other than owner or viewer', async () => {
    await withTestDatabase(async (database) => {
      await withClient(database, async (sql) => {
        const { accountId, depotId } = await seedLogin(sql);
        const userId = await seedUser(sql);
        await expect(sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${userId}, 'admin')`).rejects.toThrow(
          /account_access_role_check/,
        );
        await expect(sql`insert into depot_access (depot_id, user_id, role) values (${depotId}, ${userId}, 'admin')`).rejects.toThrow(
          /depot_access_role_check/,
        );
      });
    });
  });
});
