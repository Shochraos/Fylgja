import { beforeAll, describe, expect, test } from 'bun:test';
import type { NewGoal } from '../../src/goals/goal-input';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresGoals } from '../../src/storage/postgres-goals';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { waitsOn } from '../fixtures/lock-waits';
import { type Reader, seedBookings, seedReader } from '../fixtures/read-api-data';
import { categoryOf } from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-04T10:00:00.000Z');
const days = [
  { bookingDate: '2026-01-05', amountMinor: 100n },
  { bookingDate: '2026-01-06', amountMinor: 200n },
];

function onAccount(accountId: string): NewGoal {
  return { kind: 'account', accountId, name: 'Holiday', targetMinor: 50_000n, targetDay: null, startingMinor: 0n };
}

describe.skipIf(!databaseAvailable)('goal locks under a repeatable read default', () => {
  const shared = sharedServer();

  beforeAll(async () => {
    const server = shared();
    await server.sql.unsafe(`alter database ${server.app.settings.database.name} set default_transaction_isolation = 'repeatable read'`);
  });

  async function withRace(tag: string, run: (race: RaceDatabase, alice: Reader) => Promise<void>): Promise<void> {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, `${tag}-alice`);
    const db: Database = openDatabase(server.app.settings.database);
    try {
      await run({ database: server.app.settings.database, db, sql: server.sql }, alice);
    } finally {
      await closeDatabase(db);
    }
  }

  test('a goal created while its account is removed answers notFound', async () => {
    await withRace('remove', async (race, alice) => {
      const { accountId } = alice.held;
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from bookings where account_id = ${accountId} for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, accountId),
        (db) => new PostgresGoals(db).create(alice.userId, onAccount(accountId), now),
        'commit',
        waitsOn(race.sql, [
          'delete bookings (transactionid) behind the holder',
          'select accounts for key share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'notFound']);
    });
  });

  test('a goal created while its co-owner becomes a viewer answers notFound', async () => {
    await withRace('demote', async (race, alice) => {
      const { accountId } = alice.held;
      const server = shared();
      const bob = await seedReader(server.app, server.sql, 'demote-bob');
      await race.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'owner')`;
      const [booking = ''] = await seedBookings(race.sql, accountId, days);
      const categories = new PostgresCategories(race.db);
      expect(await categories.assign(bob.userId, [booking], await categoryOf(categories, bob.userId))).toBe('done');
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from booking_categories where booking_id = ${booking} for update`,
        (db) => new PostgresShares(db).change('account', alice.userId, accountId, bob.userId, 'viewer'),
        (db) => new PostgresGoals(db).create(bob.userId, onAccount(accountId), now),
        'commit',
        waitsOn(race.sql, [
          'select booking_categories for update (transactionid) behind the holder',
          'select account_access for share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'notFound']);
    });
  });

  test('deleting a goal while its account is removed waits for the account and does not deadlock', async () => {
    await withRace('delete', async (race, alice) => {
      const { sql, db } = race;
      const { accountId } = alice.held;
      const [booking = ''] = await seedBookings(sql, accountId, days);
      const goal = await new PostgresGoals(db).create(alice.userId, onAccount(accountId), now);
      if (typeof goal === 'string') throw new Error(goal);
      await sql`insert into goal_bookings (user_id, booking_id, goal_id, source) values (${alice.userId}, ${booking}, ${goal.id}, 'user')`;
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from goal_bookings where booking_id = ${booking} for update`,
        (left) => new PostgresTrackedItemEdits(left).removeAccount(alice.userId, accountId),
        (right) => new PostgresGoals(right).remove(alice.userId, goal.id),
        'commit',
        waitsOn(sql, [
          'delete bookings (transactionid) behind the holder',
          'select accounts for key share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await sql`select id from savings_goals where user_id = ${alice.userId}`).toEqual([]);
    });
  });
});
