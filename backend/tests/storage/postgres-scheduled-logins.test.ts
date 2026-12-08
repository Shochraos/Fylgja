import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresScheduledLogins } from '../../src/storage/postgres-scheduled-logins';
import { seedBareUser } from '../fixtures/held-data';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const otherBank = '12030000';
const credentials = new Uint8Array([4, 5, 6]);
const confirmed = new Date('2026-03-01T12:00:00.000Z');

interface SeededLogin {
  readonly loginKey: string;
  readonly createdAt: string;
  readonly userId?: string | null;
  readonly bankCode?: string;
  readonly stored?: boolean;
  readonly halted?: boolean;
  readonly runStartedAt?: Date | null;
  readonly approvalNeededAt?: Date | null;
  readonly confirmedAt?: Date | null;
  readonly account?: boolean;
  readonly depot?: boolean;
}

async function seedLogin(sql: SQL, input: SeededLogin): Promise<string> {
  const {
    loginKey,
    createdAt,
    userId = null,
    bankCode = ing,
    stored = true,
    halted = false,
    runStartedAt = null,
    approvalNeededAt = null,
    confirmedAt = null,
    account = false,
    depot = false,
  } = input;
  const [row]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, credentials_ciphertext, run_started_at, approval_needed_at,
      web_sign_in_confirmed_at, updated_at, created_at, user_id)
    values (${loginKey}, ${bankCode}, ${halted}, ${stored ? credentials : null}, ${runStartedAt}, ${approvalNeededAt},
      ${confirmedAt}, now(), ${createdAt}, ${userId}) returning id`;
  if (!row) throw new Error('no login');
  if (account) {
    await sql`
      insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
      values (${`account-${loginKey}`}, ${bankCode}, 'DE02500105170000000000', 'EUR', now(), ${row.id})`;
  }
  if (depot) {
    await sql`
      insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
      values (${`depot-${loginKey}`}, ${bankCode}, '0000000045', now(), ${row.id})`;
  }
  return row.id;
}

describe.skipIf(!databaseAvailable)('postgres scheduled logins', () => {
  test('list only held ING logins with credentials, no halt, no open journal, no approval need and something tracked', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const alice = await seedBareUser(sql, 'alice');
          const started = new Date('2026-03-02T06:00:00.000Z');
          const depotOnly = await seedLogin(sql, { loginKey: 'depot-only', createdAt: '2026-01-03T00:00:00Z', userId: alice, depot: true });
          const eligible = await seedLogin(sql, {
            loginKey: 'eligible',
            createdAt: '2026-01-01T00:00:00Z',
            userId: alice,
            confirmedAt: confirmed,
            account: true,
            depot: true,
          });
          await seedLogin(sql, {
            loginKey: 'other-bank',
            createdAt: '2026-01-02T00:00:00Z',
            userId: alice,
            bankCode: otherBank,
            account: true,
          });
          await seedLogin(sql, { loginKey: 'unheld', createdAt: '2026-01-04T00:00:00Z', account: true });
          await seedLogin(sql, {
            loginKey: 'no-credentials',
            createdAt: '2026-01-05T00:00:00Z',
            userId: alice,
            stored: false,
            account: true,
          });
          await seedLogin(sql, { loginKey: 'halted', createdAt: '2026-01-06T00:00:00Z', userId: alice, halted: true, account: true });
          await seedLogin(sql, {
            loginKey: 'journal-open',
            createdAt: '2026-01-07T00:00:00Z',
            userId: alice,
            runStartedAt: started,
            account: true,
          });
          await seedLogin(sql, {
            loginKey: 'approval-needed',
            createdAt: '2026-01-08T00:00:00Z',
            userId: alice,
            approvalNeededAt: started,
            account: true,
          });
          await seedLogin(sql, { loginKey: 'nothing-tracked', createdAt: '2026-01-09T00:00:00Z', userId: alice });
          expect(await new PostgresScheduledLogins(db).candidates()).toEqual([
            { id: eligible, bankCode: ing, webSignInConfirmedAt: confirmed },
            { id: depotOnly, bankCode: ing, webSignInConfirmedAt: null },
          ]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('leave out a login of another bank that is otherwise eligible', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const alice = await seedBareUser(sql, 'alice');
          const eligible = { createdAt: '2026-01-01T00:00:00Z', userId: alice, confirmedAt: confirmed, account: true, depot: true };
          await seedLogin(sql, { ...eligible, loginKey: 'other-bank', bankCode: otherBank });
          const logins = new PostgresScheduledLogins(db);
          expect(await logins.candidates()).toEqual([]);
          const ingLogin = await seedLogin(sql, { ...eligible, loginKey: 'ing' });
          expect(await logins.candidates()).toEqual([{ id: ingLogin, bankCode: ing, webSignInConfirmedAt: confirmed }]);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('leave out the login of a disabled user until the user is enabled again', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const bob = await seedBareUser(sql, 'bob');
          const loginId = await seedLogin(sql, {
            loginKey: 'held-by-bob',
            createdAt: '2026-01-01T00:00:00Z',
            userId: bob,
            confirmedAt: confirmed,
            account: true,
          });
          const logins = new PostgresScheduledLogins(db);
          const listed = [{ id: loginId, bankCode: ing, webSignInConfirmedAt: confirmed }];
          expect(await logins.candidates()).toEqual(listed);
          await sql`update users set disabled_at = now() where id = ${bob}`;
          expect(await logins.candidates()).toEqual([]);
          await sql`update users set disabled_at = null where id = ${bob}`;
          expect(await logins.candidates()).toEqual(listed);
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('order logins created at the same time by id and list none in an empty database', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const logins = new PostgresScheduledLogins(db);
          expect(await logins.candidates()).toEqual([]);
          const alice = await seedBareUser(sql, 'alice');
          const ids: string[] = [];
          for (const loginKey of ['a', 'b', 'c']) {
            ids.push(await seedLogin(sql, { loginKey, createdAt: '2026-01-01T00:00:00Z', userId: alice, account: true }));
          }
          expect((await logins.candidates()).map((login) => login.id)).toEqual([...ids].sort());
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
