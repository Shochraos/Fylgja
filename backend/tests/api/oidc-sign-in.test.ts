import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { OidcFlowRecord, OidcFlowStore, UserRecord } from '../../src/auth/auth-store';
import { beginOidcFlow, candidateUsername, linkMayProceed, oidcFlowLifetimeMs, signInWithOidc } from '../../src/auth/oidc-sign-in';
import { hashSessionToken } from '../../src/auth/session-token';
import { ConfigSettingsStore } from '../../src/config/config-settings-store';
import type { ConfigStore } from '../../src/config/config-store';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresIdentityStore } from '../../src/storage/postgres-identities';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { newConfigStore } from '../fixtures/config-store';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const issuer = 'https://id.example.test';

interface Stores {
  readonly identities: PostgresIdentityStore;
  readonly settings: ConfigSettingsStore;
  readonly config: ConfigStore;
  readonly users: PostgresUserStore;
  readonly sql: SQL;
}

async function withStores(run: (stores: Stores) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    const config = await newConfigStore();
    try {
      await withClient(database, (sql) =>
        run({
          identities: new PostgresIdentityStore(db),
          settings: new ConfigSettingsStore(config),
          config,
          users: new PostgresUserStore(db),
          sql,
        }),
      );
    } finally {
      await closeDatabase(db);
    }
  });
}

function claims(subject: string, preferredUsername: unknown, name: unknown = undefined) {
  return { issuer, subject, preferredUsername, name };
}

function asUser(result: unknown): UserRecord {
  if (typeof result === 'string' || result === undefined) throw new Error(`no user: ${String(result)}`);
  return result as UserRecord;
}

test('beginOidcFlow stores hashes, a nonce, a verifier and a ten-minute expiry', async () => {
  const created: OidcFlowRecord[] = [];
  const flows: OidcFlowStore = {
    create: async (flow) => {
      created.push(flow);
    },
    consume: async () => undefined,
  };
  const started = await beginOidcFlow(flows, 'link', 'user-1', now);
  for (const value of Object.values(started)) expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(new Set(Object.values(started)).size).toBe(4);
  expect(created).toEqual([
    {
      stateHash: hashSessionToken(started.state) ?? new Uint8Array(),
      bindingHash: hashSessionToken(started.binding) ?? new Uint8Array(),
      nonce: started.nonce,
      codeVerifier: started.codeVerifier,
      purpose: 'link',
      userId: 'user-1',
      expiresAt: new Date(now.getTime() + oidcFlowLifetimeMs),
    },
  ]);
  expect(oidcFlowLifetimeMs).toBe(600_000);
});

test('candidateUsername appends numeric suffixes within 64 characters', () => {
  expect(candidateUsername('alice', 1)).toBe('alice');
  expect(candidateUsername('alice', 2)).toBe('alice-2');
  expect(candidateUsername('alice', 13)).toBe('alice-13');
  const long = 'a'.repeat(64);
  expect(candidateUsername(long, 2)).toBe(`${'a'.repeat(62)}-2`);
  expect(candidateUsername(long, 100)).toHaveLength(64);
});

test('linkMayProceed needs the session user to be the flow user', () => {
  expect(linkMayProceed('u1', 'u1')).toBe(true);
  expect(linkMayProceed('u1', 'u2')).toBe(false);
  expect(linkMayProceed('u1', undefined)).toBe(false);
  expect(linkMayProceed(null, 'u1')).toBe(false);
});

describe.skipIf(!databaseAvailable)('signInWithOidc', () => {
  test('refuses an unknown identity while registration is closed', async () => {
    await withStores(async ({ identities, settings, sql }) => {
      expect(await signInWithOidc({ identities, settings, now }, claims('s1', 'alice'))).toBe('registrationClosed');
      const [row]: { n: number }[] = await sql`select count(*)::int as n from users`;
      expect(row?.n).toBe(0);
    });
  });

  test('creates a user without a password and links the identity', async () => {
    await withStores(async ({ identities, settings, config, sql }) => {
      await config.update((current) => ({ ...current, registrationOpen: true }));
      const user = asUser(await signInWithOidc({ identities, settings, now }, claims('s1', 'Alice', '  Alice A.  ')));
      expect(user).toMatchObject({ username: 'alice', displayName: 'Alice A.', passwordHash: null, isAdmin: false, disabled: false });
      const rows: { user_id: string; issuer: string; subject: string }[] = await sql`select user_id, issuer, subject from user_identities`;
      expect(rows).toEqual([{ user_id: user.id, issuer, subject: 's1' }]);
    });
  });

  test('falls back to the user name and username when claims are missing or unusable', async () => {
    await withStores(async ({ identities, settings, config }) => {
      await config.update((current) => ({ ...current, registrationOpen: true }));
      expect(asUser(await signInWithOidc({ identities, settings, now }, claims('s1', undefined, 7)))).toMatchObject({
        username: 'user',
        displayName: 'user',
      });
      expect(asUser(await signInWithOidc({ identities, settings, now }, claims('s2', '!!', '   ')))).toMatchObject({
        username: 'user-2',
        displayName: 'user-2',
      });
    });
  });

  test('two concurrent first sign-ins of one identity end as the same single user', async () => {
    await withStores(async ({ identities, settings, config, sql }) => {
      await config.update((current) => ({ ...current, registrationOpen: true }));
      const results = await Promise.all([
        signInWithOidc({ identities, settings, now }, claims('s1', 'alice')),
        signInWithOidc({ identities, settings, now }, claims('s1', 'alice')),
      ]);
      const [first, second] = results.map(asUser);
      expect(second?.id).toBe(first?.id ?? '');
      const [row]: { n: number }[] = await sql`select count(*)::int as n from users`;
      expect(row?.n).toBe(1);
    });
  });

  test('suffixes a taken username', async () => {
    await withStores(async ({ identities, settings, config, users }) => {
      await config.update((current) => ({ ...current, registrationOpen: true }));
      await users.create({ username: 'alice', displayName: 'A', passwordHash: null, isAdmin: false }, now);
      expect(asUser(await signInWithOidc({ identities, settings, now }, claims('s1', 'alice'))).username).toBe('alice-2');
      expect(asUser(await signInWithOidc({ identities, settings, now }, claims('s2', 'alice'))).username).toBe('alice-3');
    });
  });

  test('signs a known identity in even when registration is closed, and refuses a disabled user', async () => {
    await withStores(async ({ identities, settings, config, sql }) => {
      await config.update((current) => ({ ...current, registrationOpen: true }));
      const user = asUser(await signInWithOidc({ identities, settings, now }, claims('s1', 'bob')));
      await config.update((current) => ({ ...current, registrationOpen: false }));
      expect(asUser(await signInWithOidc({ identities, settings, now }, claims('s1', 'other'))).id).toBe(user.id);
      await sql`update users set disabled_at = now()`;
      expect(await signInWithOidc({ identities, settings, now }, claims('s1', 'bob'))).toBe('accountDisabled');
    });
  });
});
