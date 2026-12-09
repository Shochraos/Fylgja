import { describe, expect, test } from 'bun:test';
import type { Database } from '../../src/storage/database';
import { PostgresManualReads } from '../../src/storage/postgres-manual-reads';
import { PostgresNetWorthReads } from '../../src/storage/postgres-net-worth-reads';
import { withServer } from '../fixtures/api-server';
import { seedReader } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

function recording(db: Database, configs: unknown[]): Database {
  return new Proxy(db, {
    get(target, property) {
      if (property !== 'transaction') {
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (run: Parameters<Database['transaction']>[0], config?: Parameters<Database['transaction']>[1]) => {
        configs.push(config);
        return target.transaction(run, config);
      };
    },
  });
}

describe.skipIf(!databaseAvailable)('net worth read snapshot', () => {
  test('the account, depot and manual figures of a net worth response each load in one read-only repeatable-read transaction', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const configs: unknown[] = [];
      const db = recording(app.db, configs);
      const figures = new PostgresNetWorthReads(db);
      expect((await figures.accounts(alice.userId, '2026-01-01')).map(({ id }) => id)).toEqual([alice.held.accountId]);
      expect((await figures.depots(alice.userId, '2026-01-01')).map(({ id }) => id)).toEqual([alice.held.depotId]);
      expect(await new PostgresManualReads(db).figures(alice.userId, '2026-01-01')).toEqual({ banks: [], accounts: [] });
      const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' };
      expect(configs).toEqual([snapshotRead, snapshotRead, snapshotRead]);
    });
  });
});
