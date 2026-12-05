import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { PostgresAppSettingsStore } from '../src/storage/postgres-app-settings';
import { withClient } from './fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T11:00:00.000Z');

async function withSettings(run: (store: PostgresAppSettingsStore, sql: SQL) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(new PostgresAppSettingsStore(db), sql));
    } finally {
      await closeDatabase(db);
    }
  });
}

describe.skipIf(!databaseAvailable)('PostgresAppSettingsStore', () => {
  test('registration closed by default and no OIDC', async () => {
    await withSettings(async (store) => {
      expect(await store.read()).toEqual({ registrationOpen: false, oidc: null });
    });
  });

  test('opens and closes registration and stamps the update time', async () => {
    await withSettings(async (store, sql) => {
      await store.setRegistrationOpen(true, now);
      expect(await store.read()).toEqual({ registrationOpen: true, oidc: null });
      const [row]: { updated_at: Date }[] = await sql`select updated_at from app_settings where id = 1`;
      expect(row?.updated_at).toEqual(now);
      await store.setRegistrationOpen(false, now);
      expect((await store.read()).registrationOpen).toBe(false);
    });
  });

  test('reads a complete OIDC configuration', async () => {
    await withSettings(async (store, sql) => {
      const secret = new Uint8Array([1, 2, 3]);
      await sql`update app_settings set oidc_issuer = 'https://id.example', oidc_client_id = 'client', oidc_client_secret_ciphertext = ${secret}, oidc_label = 'Company login' where id = 1`;
      expect(await store.read()).toEqual({
        registrationOpen: false,
        oidc: { issuer: 'https://id.example', clientId: 'client', clientSecretCiphertext: secret, label: 'Company login' },
      });
    });
  });

  test('treats an incomplete OIDC configuration as absent', async () => {
    await withSettings(async (store, sql) => {
      await sql`update app_settings set oidc_issuer = 'https://id.example', oidc_client_id = 'client' where id = 1`;
      expect((await store.read()).oidc).toBeNull();
    });
  });

  test('writes and clears the OIDC configuration', async () => {
    await withSettings(async (store, sql) => {
      const oidc = {
        issuer: 'https://id.example/',
        clientId: 'client',
        clientSecretCiphertext: new Uint8Array([9, 8, 7]),
        label: 'Company',
      };
      await store.setRegistrationOpen(true, now);
      await store.setOidc(oidc, later);
      expect(await store.read()).toEqual({ registrationOpen: true, oidc });
      const [row]: { updated_at: Date }[] = await sql`select updated_at from app_settings where id = 1`;
      expect(row?.updated_at).toEqual(later);
      await store.setOidc(null, later);
      expect(await store.read()).toEqual({ registrationOpen: true, oidc: null });
      const [cleared]: Record<string, unknown>[] =
        await sql`select oidc_issuer, oidc_client_id, oidc_client_secret_ciphertext, oidc_label from app_settings where id = 1`;
      expect(cleared).toEqual({ oidc_issuer: null, oidc_client_id: null, oidc_client_secret_ciphertext: null, oidc_label: null });
    });
  });
});
