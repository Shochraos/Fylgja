import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { OidcFlowRecord } from '../../src/auth/auth-store';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresOidcFlowStore } from '../../src/storage/postgres-oidc-flows';
import { PostgresUserStore } from '../../src/storage/postgres-users';
import { withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const later = new Date('2026-12-04T10:10:00.000Z');

function bytes(fill: number): Uint8Array {
  return new Uint8Array(32).fill(fill);
}

function flow(state: number, overrides: Partial<OidcFlowRecord> = {}): OidcFlowRecord {
  return {
    stateHash: bytes(state),
    bindingHash: bytes(100 + state),
    nonce: `nonce-${state}`,
    codeVerifier: `verifier-${state}`,
    purpose: 'signIn',
    userId: null,
    expiresAt: later,
    ...overrides,
  };
}

async function withFlows(run: (store: PostgresOidcFlowStore, sql: SQL, users: PostgresUserStore) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, (sql) => run(new PostgresOidcFlowStore(db), sql, new PostgresUserStore(db)));
    } finally {
      await closeDatabase(db);
    }
  });
}

async function flowCount(sql: SQL): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from oidc_flows`;
  return row?.n ?? -1;
}

describe.skipIf(!databaseAvailable)('PostgresOidcFlowStore', () => {
  test('consumes a flow once when both hashes match', async () => {
    await withFlows(async (store, sql, users) => {
      const user = await users.create({ username: 'alice', displayName: 'A', passwordHash: null, isAdmin: false }, now);
      if (user === 'usernameTaken') throw new Error('taken');
      const stored = flow(1, { purpose: 'link', userId: user.id });
      await store.create(stored, now);
      expect(await store.consume(bytes(1), bytes(101), now)).toEqual(stored);
      expect(await store.consume(bytes(1), bytes(101), now)).toBeUndefined();
      expect(await flowCount(sql)).toBe(0);
    });
  });

  test('a wrong binding or state consumes nothing', async () => {
    await withFlows(async (store, sql) => {
      await store.create(flow(1), now);
      expect(await store.consume(bytes(1), bytes(102), now)).toBeUndefined();
      expect(await store.consume(bytes(2), bytes(101), now)).toBeUndefined();
      expect(await flowCount(sql)).toBe(1);
      expect(await store.consume(bytes(1), bytes(101), now)).toBeDefined();
    });
  });

  test('an expired flow is not returned', async () => {
    await withFlows(async (store) => {
      await store.create(flow(1), now);
      expect(await store.consume(bytes(1), bytes(101), later)).toBeUndefined();
    });
  });

  test('creating a flow removes expired ones', async () => {
    await withFlows(async (store, sql) => {
      await store.create(flow(1, { expiresAt: now }), now);
      await store.create(flow(2), now);
      expect(await flowCount(sql)).toBe(1);
      await store.create(flow(3, { expiresAt: new Date('2026-12-04T10:20:00.000Z') }), later);
      const rows: { nonce: string }[] = await sql`select nonce from oidc_flows`;
      expect(rows).toEqual([{ nonce: 'nonce-3' }]);
    });
  });
});
