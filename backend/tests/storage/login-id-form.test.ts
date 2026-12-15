import { describe, expect, test } from 'bun:test';
import { defaultAutomaticSync } from '../../src/banking/automatic-sync';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresWebSignIn } from '../../src/storage/postgres-web-sign-in';
import { otherCredentials as other } from '../fixtures/bank-login-api';
import { seedBareUser } from '../fixtures/held-data';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const ing = '50010517';
const login = { username: fakeIng.userId, pin: fakeIng.pin };
const savedAt = new Date('2026-03-01T09:00:00.000Z');

describe.skipIf(!databaseAvailable)('login id form', () => {
  test('the bank login stores accept a login id only in its stored lowercase form and change nothing for any other form', async () => {
    await withTestDatabase(async (database) => {
      const db = openDatabase(database);
      try {
        await withClient(database, async (sql) => {
          const credentials = new PostgresBankCredentials(db, await newKey());
          const logins = new PostgresBankLogins(db, credentials);
          const webSignIns = new PostgresWebSignIn(db);
          const alice = await seedBareUser(sql, 'alice');
          const created = await logins.create(
            alice,
            { bankCode: ing, label: 'Giro', credentials: login, sync: defaultAutomaticSync },
            savedAt,
          );
          if (created.kind !== 'created') throw new Error(created.kind);
          const loginId = created.id;
          await sql`update bank_logins set auth_halted = true where id = ${loginId}`;
          const before = await sql`select * from bank_logins`;
          for (const variant of [loginId.toUpperCase(), `{${loginId}}`, loginId.replaceAll('-', '')]) {
            expect(await credentials.save(variant, other, savedAt)).toBe('notFound');
            expect(await credentials.open(variant)).toEqual({ kind: 'missing' });
            expect(await credentials.state(variant)).toBe('missing');
            expect(await logins.heldBankCode(alice, variant)).toBeUndefined();
            expect(await logins.state(alice, variant)).toBeUndefined();
            expect(await logins.change(alice, variant, { label: 'Renamed' }, savedAt)).toBe('notFound');
            expect(await logins.remove(alice, variant)).toBe('notFound');
            expect(await webSignIns.confirm(variant, savedAt)).toBe('notFound');
          }
          expect(await sql`select * from bank_logins`).toEqual(before);
          expect(await credentials.open(loginId)).toEqual({ kind: 'opened', credentials: login });
          const [stored]: { id: string }[] = await sql`select id::text as id from bank_logins`;
          expect(stored?.id).toBe(loginId);
          expect(await logins.heldBankCode(alice, loginId)).toBe(ing);
          expect((await logins.state(alice, loginId))?.label).toBe('Giro');
        });
      } finally {
        await closeDatabase(db);
      }
    });
  });
});
