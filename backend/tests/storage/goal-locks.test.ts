import { beforeAll, describe, expect, test } from 'bun:test';
import type { NewGoal } from '../../src/goals/goal-input';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresGoalRule } from '../../src/storage/postgres-goal-rule';
import { PostgresGoalTaggingWrites } from '../../src/storage/postgres-goal-tagging-writes';
import { PostgresGoalTags } from '../../src/storage/postgres-goal-tags';
import { PostgresGoals } from '../../src/storage/postgres-goals';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { type Holder, outcomes, raceWhileHeld, waitingForLocks } from '../fixtures/held-transaction-race';
import { waitsOn } from '../fixtures/lock-waits';
import { type Reader, seedBookings, seedReader } from '../fixtures/read-api-data';
import { beforeSelect } from '../fixtures/select-hook';
import { categoryOf } from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const now = new Date('2026-12-04T10:00:00.000Z');
const days = [
  { bookingDate: '2026-01-05', amountMinor: 100n },
  { bookingDate: '2026-01-06', amountMinor: 200n },
];

const payments = ['2026-01-05', '2026-02-05', '2026-03-05'].map((bookingDate) => ({ bookingDate, amountMinor: -10_000n }));

function onAccount(accountId: string): NewGoal {
  return { kind: 'account', accountId, name: 'Holiday', targetMinor: 50_000n, targetDay: null, startingMinor: 0n };
}

const fund: NewGoal = {
  kind: 'elsewhere',
  currency: 'EUR',
  name: 'Fund',
  targetMinor: 50_000n,
  targetDay: null,
  startingMinor: 0n,
};

async function seedGoal({ db }: RaceDatabase, userId: string, input: NewGoal): Promise<string> {
  const goal = await new PostgresGoals(db).create(userId, input, now);
  if (typeof goal === 'string') throw new Error(goal);
  return goal.id;
}

function tagsOf({ sql }: RaceDatabase, userId: string): Promise<{ booking_id: string; goal_id: string }[]> {
  return sql`select booking_id, goal_id from goal_bookings where user_id = ${userId} order by booking_id`;
}

function holdTag(bookingId: string) {
  return (holder: Holder) => holder`select 1 from goal_bookings where booking_id = ${bookingId} for update`;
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

  test('tagging a booking while its account is removed answers notFound', async () => {
    await withRace('tag-remove', async (race, alice) => {
      const { accountId } = alice.held;
      const [booking = ''] = await seedBookings(race.sql, accountId, days);
      const goal = await seedGoal(race, alice.userId, onAccount(accountId));
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from bookings where id = ${booking} for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, accountId),
        (db) => new PostgresGoalTags(db).tag(alice.userId, [booking], goal),
        'commit',
        waitsOn(race.sql, [
          'delete bookings (transactionid) behind the holder',
          'select accounts for key share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'notFound']);
    });
  });

  test('tagging a booking while the co-owner becomes a viewer answers notFound and leaves no tag', async () => {
    await withRace('tag-demote', async (race, alice) => {
      const { accountId } = alice.held;
      const bob = await seedReader(shared().app, race.sql, 'tag-demote-bob');
      await race.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'owner')`;
      const [tagged = '', fresh = ''] = await seedBookings(race.sql, accountId, days);
      const goal = await seedGoal(race, bob.userId, fund);
      expect(await new PostgresGoalTags(race.db).tag(bob.userId, [tagged], goal)).toBe('done');
      const results = await raceWhileHeld(
        race,
        holdTag(tagged),
        (db) => new PostgresShares(db).change('account', alice.userId, accountId, bob.userId, 'viewer'),
        (db) => new PostgresGoalTags(db).tag(bob.userId, [fresh], goal),
        'commit',
        waitsOn(race.sql, [
          'select goal_bookings for update (transactionid) behind the holder',
          'select account_access for share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'notFound']);
      expect(await tagsOf(race, bob.userId)).toEqual([]);
    });
  });

  test('tagging a booking while the goal is deleted answers notFound', async () => {
    await withRace('tag-goal', async (race, alice) => {
      const [tagged = '', fresh = ''] = await seedBookings(race.sql, alice.held.accountId, days);
      const goal = await seedGoal(race, alice.userId, fund);
      expect(await new PostgresGoalTags(race.db).tag(alice.userId, [tagged], goal)).toBe('done');
      const results = await raceWhileHeld(
        race,
        holdTag(tagged),
        (db) => new PostgresGoals(db).remove(alice.userId, goal),
        (db) => new PostgresGoalTags(db).tag(alice.userId, [fresh], goal),
        'commit',
        waitsOn(race.sql, [
          'select goal_bookings for update (transactionid) behind the holder',
          'select users for no key update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'notFound']);
    });
  });

  test('moving a tag away from a goal that is being deleted does not deadlock', async () => {
    await withRace('move-goal', async (race, alice) => {
      const [first = '', second = ''] = [...(await seedBookings(race.sql, alice.held.accountId, days))].sort();
      const left = await seedGoal(race, alice.userId, fund);
      const next = await seedGoal(race, alice.userId, { ...fund, name: 'Next' });
      expect(await new PostgresGoalTags(race.db).tag(alice.userId, [first, second], left)).toBe('done');
      const results = await raceWhileHeld(
        race,
        holdTag(second),
        (db) => new PostgresGoalTags(db).tag(alice.userId, [first, second], next),
        (db) => new PostgresGoals(db).remove(alice.userId, left),
        'commit',
        waitsOn(race.sql, [
          'select goal_bookings for update (transactionid) behind the holder',
          'select users for no key update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await tagsOf(race, alice.userId)).toEqual([first, second].map((booking_id) => ({ booking_id, goal_id: next })));
    });
  });

  test("of two tag writes of one user the later moves the earlier's tag and rejects its goal", async () => {
    await withRace('tag-twice', async (race, alice) => {
      const [booking = ''] = await seedBookings(race.sql, alice.held.accountId, days);
      const earlier = await seedGoal(race, alice.userId, fund);
      const later = await seedGoal(race, alice.userId, { ...fund, name: 'Later' });
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from bookings where id = ${booking} for update`,
        (db) => new PostgresGoalTags(db).tag(alice.userId, [booking], earlier),
        (db) => new PostgresGoalTags(db).tag(alice.userId, [booking], later),
        'commit',
        waitsOn(race.sql, [
          'select bookings for key share (transactionid) behind the holder',
          'select users for no key update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await tagsOf(race, alice.userId)).toEqual([{ booking_id: booking, goal_id: later }]);
      expect(await race.sql`select goal_id from goal_rejections where user_id = ${alice.userId}`).toEqual([{ goal_id: earlier }]);
    });
  });

  test('of two changes of one goal the later waits before it locks the account', async () => {
    await withRace('change-twice', async (race, alice) => {
      const { accountId } = alice.held;
      const goal = await seedGoal(race, alice.userId, onAccount(accountId));
      const change = (name: string) => (db: Database) => new PostgresGoals(db).change(alice.userId, goal, { accountId, name }, now);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from savings_goals where id = ${goal} for update`,
        change('Earlier'),
        change('Later'),
        'commit',
        waitsOn(race.sql, [
          'select savings_goals for no key update (transactionid) behind the holder',
          'select users for no key update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await race.sql`select name from savings_goals where id = ${goal}`).toEqual([{ name: 'Later' }]);
    });
  });

  test.each(['goal_bookings', 'goal_rejections'] as const)('deleting a user locks their %s rows before it deletes them', async (table) => {
    await withRace(`user-${table}`, async (race, alice) => {
      const { accountId } = alice.held;
      const bob = await seedReader(shared().app, race.sql, `user-${table}-bob`);
      await race.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'owner')`;
      const ids = await seedBookings(race.sql, accountId, days);
      const goal = await seedGoal(race, bob.userId, fund);
      const tags = new PostgresGoalTags(race.db);
      expect(await tags.tag(bob.userId, ids, goal)).toBe('done');
      if (table === 'goal_rejections') expect(await tags.tag(bob.userId, ids, null)).toBe('done');
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from ${holder(table)} where booking_id = ${ids[1] ?? ''} for update`,
        (db) => db.transaction((tx) => deleteUserWithData(tx, bob.userId), { isolationLevel: 'read committed' }),
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, accountId),
        'commit',
        waitsOn(race.sql, [
          `select ${table} for update (transactionid) behind the holder`,
          'select accounts for update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
    });
  });

  test('a hand-made tag that waits for a rule run moves the tag the run set and rejects its goal', async () => {
    await withRace('rule-hand', async (race, alice) => {
      const [first = '', second = '', next = ''] = await seedBookings(race.sql, alice.held.accountId, payments);
      const known = await seedGoal(race, alice.userId, fund);
      const chosen = await seedGoal(race, alice.userId, { ...fund, name: 'Chosen' });
      expect(await new PostgresGoalTags(race.db).tag(alice.userId, [first, second], known)).toBe('done');
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from bookings where id = ${next} for update`,
        (db) => new PostgresGoalRule(db).match(alice.userId, null),
        (db) => new PostgresGoalTags(db).tag(alice.userId, [next], chosen),
        'commit',
        waitsOn(race.sql, [
          'insert goal_bookings (transactionid) behind the holder',
          'select users for no key update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual([{ tagged: 1 }, 'done']);
      expect((await tagsOf(race, alice.userId)).find(({ booking_id }) => booking_id === next)?.goal_id).toBe(chosen);
      expect(await race.sql`select goal_id, booking_id from goal_rejections where user_id = ${alice.userId}`).toEqual([
        { goal_id: known, booking_id: next },
      ]);
    });
  });

  test('a booking taken off its goal while the rule runs is not tagged again', async () => {
    await withRace('rule-reject', async (race, alice) => {
      const [first = '', second = '', next = ''] = await seedBookings(race.sql, alice.held.accountId, payments);
      const goal = await seedGoal(race, alice.userId, fund);
      const tags = new PostgresGoalTags(race.db);
      expect(await tags.tag(alice.userId, [first, second], goal)).toBe('done');
      expect(await new PostgresGoalRule(race.db).match(alice.userId, null)).toEqual({ tagged: 1 });
      const other = openDatabase(race.database);
      let removal: Promise<unknown> | undefined;
      try {
        const hooked = beforeSelect(other, async (statement) => {
          if (!statement.includes('left join "goal_bookings"')) return;
          expect(removal).toBeUndefined();
          removal = tags.tag(alice.userId, [next], null);
          await Promise.race([removal, waitingForLocks(race.sql, 1)]);
        });
        expect(await new PostgresGoalRule(hooked).match(alice.userId, null)).toEqual({ tagged: 0 });
        expect(await removal).toBe('done');
      } finally {
        await closeDatabase(other);
      }
      expect((await tagsOf(race, alice.userId)).map(({ booking_id }) => booking_id)).toEqual([first, second].sort());
    });
  });

  test('a rule run while the co-owner becomes a viewer tags nothing', async () => {
    await withRace('rule-demote', async (race, alice) => {
      const { accountId } = alice.held;
      const bob = await seedReader(shared().app, race.sql, 'rule-demote-bob');
      await race.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'owner')`;
      const [first = '', second = ''] = await seedBookings(race.sql, accountId, payments);
      const goal = await seedGoal(race, bob.userId, fund);
      expect(await new PostgresGoalTags(race.db).tag(bob.userId, [first, second], goal)).toBe('done');
      const results = await raceWhileHeld(
        race,
        holdTag(first),
        (db) => new PostgresShares(db).change('account', alice.userId, accountId, bob.userId, 'viewer'),
        (db) => new PostgresGoalRule(db).match(bob.userId, null),
        'commit',
        waitsOn(race.sql, [
          'select goal_bookings for update (transactionid) behind the holder',
          'select account_access for share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', { tagged: 0 }]);
      expect(await tagsOf(race, bob.userId)).toEqual([]);
    });
  });

  test("storing the model's tags while their account is removed stores none", async () => {
    await withRace('model-remove', async (race, alice) => {
      const { accountId } = alice.held;
      const [bookingId = ''] = await seedBookings(race.sql, accountId, days);
      const goalId = await seedGoal(race, alice.userId, fund);
      const results = await raceWhileHeld(
        race,
        (holder) => holder`select 1 from bookings where id = ${bookingId} for update`,
        (db) => new PostgresTrackedItemEdits(db).removeAccount(alice.userId, accountId),
        (db) => new PostgresGoalTaggingWrites(db).store(alice.userId, [{ bookingId, goalId }]),
        'commit',
        waitsOn(race.sql, [
          'delete bookings (transactionid) behind the holder',
          'select accounts for key share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', []]);
    });
  });

  test("storing the model's tags while the co-owner becomes a viewer stores none", async () => {
    await withRace('model-demote', async (race, alice) => {
      const { accountId } = alice.held;
      const bob = await seedReader(shared().app, race.sql, 'model-demote-bob');
      await race.sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.userId}, 'owner')`;
      const [tagged = '', bookingId = ''] = await seedBookings(race.sql, accountId, days);
      const goalId = await seedGoal(race, bob.userId, fund);
      expect(await new PostgresGoalTags(race.db).tag(bob.userId, [tagged], goalId)).toBe('done');
      const results = await raceWhileHeld(
        race,
        holdTag(tagged),
        (db) => new PostgresShares(db).change('account', alice.userId, accountId, bob.userId, 'viewer'),
        (db) => new PostgresGoalTaggingWrites(db).store(bob.userId, [{ bookingId, goalId }]),
        'commit',
        waitsOn(race.sql, [
          'select goal_bookings for update (transactionid) behind the holder',
          'select account_access for share (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', []]);
      expect(await tagsOf(race, bob.userId)).toEqual([]);
    });
  });

  test("storing the model's tags while their goal is deleted stores none", async () => {
    await withRace('model-goal', async (race, alice) => {
      const [tagged = '', bookingId = ''] = await seedBookings(race.sql, alice.held.accountId, days);
      const goalId = await seedGoal(race, alice.userId, fund);
      expect(await new PostgresGoalTags(race.db).tag(alice.userId, [tagged], goalId)).toBe('done');
      const results = await raceWhileHeld(
        race,
        holdTag(tagged),
        (db) => new PostgresGoals(db).remove(alice.userId, goalId),
        (db) => new PostgresGoalTaggingWrites(db).store(alice.userId.toUpperCase(), [{ bookingId, goalId }]),
        'commit',
        waitsOn(race.sql, [
          'select goal_bookings for update (transactionid) behind the holder',
          'select users for no key update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', []]);
    });
  });
});
