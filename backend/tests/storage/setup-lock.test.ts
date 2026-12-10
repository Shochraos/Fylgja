import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { runSetup } from '../../src/auth/setup';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresSetupStore } from '../../src/storage/postgres-setup';
import { advisoryWaiters } from '../fixtures/held-transaction-race';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const setupLock = "select pg_advisory_xact_lock(hashtextextended('finance-tracker-setup', 0))";

async function withSetup(run: (first: Database, second: Database, sql: SQL) => Promise<void>, isolation = 'read committed'): Promise<void> {
  await withTestDatabase(async (database) => {
    await withClient(database, (sql) => sql.unsafe(`alter database ${database.name} set default_transaction_isolation = '${isolation}'`));
    const first = openDatabase(database);
    const second = openDatabase(database);
    try {
      await withClient(database, (sql) => run(first, second, sql));
    } finally {
      await closeDatabase(second);
      await closeDatabase(first);
    }
  });
}

describe.skipIf(!databaseAvailable)('setup lock', () => {
  test('two first admins at once on two connections end with exactly one admin', async () => {
    await withSetup(async (first, second, sql) => {
      const results = await Promise.all([
        new PostgresSetupStore(first).createFirstAdmin({ username: 'first', displayName: 'First', passwordHash: '$argon2id$x' }, now),
        new PostgresSetupStore(second).createFirstAdmin({ username: 'second', displayName: 'Second', passwordHash: '$argon2id$x' }, now),
      ]);
      expect(results.filter((result) => result === 'setupClosed')).toHaveLength(1);
      expect(results.filter((result) => typeof result !== 'string')).toHaveLength(1);
      expect(await sql`select count(*)::int as n from users where is_admin`).toEqual([{ n: 1 }]);
    });
  });

  test.each(['read committed', 'repeatable read'])(
    'under a %s default a setup waits for the setup lock, then sees the user created under it, answers setupClosed and adopts nothing',
    async (isolation) => {
      await withSetup(async (db, _, sql) => {
        const [login]: { id: string }[] = await sql`
        insert into bank_logins (login_key, bank_code, updated_at, user_id) values ('late-login', '50010517', now(), null) returning id`;
        await sql`
        insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
        values ('late-account', '50010517', 'DE02500105170000000000', 'EUR', now(), ${login?.id ?? null})`;
        await sql`
        insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
        values ('late-depot', '50010517', '0000000045', now(), ${login?.id ?? null})`;
        const release = Promise.withResolvers<void>();
        const locked = Promise.withResolvers<void>();
        const holder = sql.begin(async (tx) => {
          await tx.unsafe(setupLock);
          locked.resolve();
          await release.promise;
          await tx`insert into users (username, display_name, is_admin, created_at, updated_at) values ('holder', 'Holder', true, now(), now())`;
        });
        await locked.promise;
        let settled = false;
        const waiting = runSetup({ setup: new PostgresSetupStore(db), now }, { username: 'admin', password: 'correct horse battery' });
        waiting.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        try {
          for (let attempt = 0; attempt < 400 && (await advisoryWaiters(sql)) === 0 && !settled; attempt += 1) await Bun.sleep(25);
          expect(await advisoryWaiters(sql)).toBe(1);
          expect(settled).toBe(false);
        } finally {
          release.resolve();
        }
        await holder;
        expect(await waiting).toBe('setupClosed');
        expect(await sql`select username from users`).toEqual([{ username: 'holder' }]);
        expect(await sql`select count(*)::int as n from account_access`).toEqual([{ n: 0 }]);
        expect(await sql`select count(*)::int as n from depot_access`).toEqual([{ n: 0 }]);
        expect(await sql`select login_key, user_id from bank_logins`).toEqual([{ login_key: 'late-login', user_id: null }]);
      }, isolation);
    },
  );
});
