import { describe, expect, test } from 'bun:test';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { recoverLoginRun } from '../../src/sync-jobs/login-recovery';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const bankCode = '50010517';

describe.skipIf(!databaseAvailable)('recoverLoginRun', () => {
  test('recovers an interrupted run of a UUID login, halts it and answers notNeeded afterwards', async () => {
    const key = await newKey();
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const loginId = crypto.randomUUID();
          await sql`insert into bank_logins (id, login_key, bank_code, updated_at, run_started_at) values (${loginId}, ${loginId}, ${bankCode}, now(), now())`;
          await sql`insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
            values (${fakeIng.accountKey}, ${bankCode}, ${fakeIng.iban}, 'EUR', ${loginId}, now())`;
          expect(await recoverLoginRun(db, key, loginId)).toEqual({ kind: 'recovered' });
          expect(await sql`select run_started_at is null as closed, auth_halted from bank_logins where id = ${loginId}`).toEqual([
            { closed: true, auth_halted: true },
          ]);
          expect(await recoverLoginRun(db, key, loginId)).toEqual({ kind: 'notNeeded' });
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });

  test('an unknown or malformed login id answers stateUnreadable', async () => {
    const key = await newKey();
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        for (const loginId of [crypto.randomUUID(), 'not-a-uuid', crypto.randomUUID().toUpperCase()]) {
          expect(await recoverLoginRun(db, key, loginId)).toEqual({ kind: 'failed', reason: 'stateUnreadable' });
        }
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
