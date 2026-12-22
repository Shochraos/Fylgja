import { describe, expect, test } from 'bun:test';
import type { NewGoal } from '../../src/goals/goal-input';
import type { Database } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresGoalTags } from '../../src/storage/postgres-goal-tags';
import { PostgresGoals } from '../../src/storage/postgres-goals';
import { seedBookings, seedReader } from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const now = new Date('2026-12-04T10:00:00.000Z');
const missingGoal = '00000000-0000-4000-8000-00000000000a';

function onAccount(accountId: string): NewGoal {
  return { kind: 'account', accountId, name: 'Holiday', targetMinor: 50_000n, targetDay: null, startingMinor: 0n };
}

type Write = (db: Database, userId: string, accountId: string, bookingId: string) => Promise<unknown>;

const writes: readonly (readonly [string, Write])[] = [
  ['goal creation', (db, userId, accountId) => new PostgresGoals(db).create(userId, onAccount(accountId), now)],
  ['goal change', (db, userId, accountId) => new PostgresGoals(db).change(userId, missingGoal, { accountId }, now)],
  ['goal tag', (db, userId, _, bookingId) => new PostgresGoalTags(db).tag(userId, [bookingId], null)],
  ['category assignment', (db, userId, _, bookingId) => new PostgresCategories(db).assign(userId, [bookingId], null)],
];

/** Runs `inspect` when a transaction of the database is about to commit. */
function beforeCommit(db: Database, inspect: () => Promise<void>): Database {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property !== 'transaction') return typeof value === 'function' ? value.bind(target) : value;
      return (run: Parameters<Database['transaction']>[0], config?: Parameters<Database['transaction']>[1]) =>
        target.transaction(async (tx) => {
          const result = await run(tx);
          await inspect();
          return result;
        }, config);
    },
  });
}

describe.skipIf(!databaseAvailable)('locks of writes on an account', () => {
  const shared = sharedServer();

  test.each(writes)('a %s holds the account for its owner and leaves it free when a viewer is refused', async (name, write) => {
    const { app, sql } = shared();
    const alice = await seedReader(app, sql, `${name}-alice`);
    const bob = await seedReader(app, sql, `${name}-bob`);
    const { accountId } = alice.held;
    await insertAccess(sql, 'account', accountId, bob.userId, 'viewer');
    const [bookingId = ''] = await seedBookings(sql, accountId, [{ bookingDate: '2026-01-05', amountMinor: 100n }]);
    const accountDuring = async (userId: string): Promise<string> => {
      let state = 'not reached';
      const db = beforeCommit(app.db, async () => {
        state = await sql`select 1 from accounts where id = ${accountId} for update nowait`.then(
          () => 'free',
          (error: { errno?: string }) => (error.errno === '55P03' ? 'held' : String(error)),
        );
      });
      await write(db, userId, accountId, bookingId);
      return state;
    };
    expect({ owner: await accountDuring(alice.userId), viewer: await accountDuring(bob.userId) }).toEqual({
      owner: 'held',
      viewer: 'free',
    });
  });
});
