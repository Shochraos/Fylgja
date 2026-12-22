import { beforeAll, describe, expect, test } from 'bun:test';
import type { SortingDecisions } from '../../src/categories/sorting-decisions';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresShares } from '../../src/storage/postgres-shares';
import type { SortingScope } from '../../src/storage/postgres-sorting-reads';
import { PostgresSortingWrites } from '../../src/storage/postgres-sorting-writes';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { type Holder, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { waitsOn } from '../fixtures/lock-waits';
import { type Reader, seedAccount, seedReader, seedRun } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { assignmentsOf, refusalsOf, seedCategory, seedNamed, seedRefusal, seedSuggestion, suggestionsOf } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

const ranAt = new Date('2026-12-04T10:00:00.000Z');

type Write = (db: Database) => Promise<string>;

/** Bob sorts his own account, one he co-owns on Alice's login and one of his own login that Alice co-owns. */
interface Fixture {
  readonly race: RaceDatabase;
  readonly alice: Reader;
  readonly bob: Reader;
  readonly accounts: { readonly own: string; readonly joint: string; readonly lent: string };
  readonly food: string;
  readonly rent: string;
  readonly id: (name: string) => string;
}

function holdSuggestion(bookingId: string) {
  return (holder: Holder) => holder`select 1 from category_suggestions where booking_id = ${bookingId} for update`;
}

function holdBooking(bookingId: string) {
  return (holder: Holder) => holder`select 1 from bookings where id = ${bookingId} for update`;
}

function deletionOf(userId: string): Write {
  return (db) => db.transaction((tx) => deleteUserWithData(tx, userId), { isolationLevel: 'read committed' });
}

function switchedOff(userId: string): Write {
  return (db) => new PostgresSortingWrites(db).setEnabled(userId, false);
}

function removed(userId: string, accountId: string): Write {
  return (db) => new PostgresTrackedItemEdits(db).removeAccount(userId, accountId);
}

const sortedNames = ['own-set', 'joint-set', 'lent-set'];
const askedNames = ['own-ask', 'joint-ask', 'lent-ask'];
const refusedNames = ['own-no', 'joint-no', 'lent-no'];

/** A run that sets one booking of each account and suggests the category of another one. */
function run({ bob, food, id }: Fixture): Write {
  const scope: SortingScope = { kind: 'sync', loginId: bob.held.loginId, afterRun: 0 };
  const decisions: SortingDecisions = {
    set: sortedNames.map((name) => ({ bookingId: id(name), categoryId: food, source: 'payee' })),
    suggested: askedNames.map((name) => ({ bookingId: id(name), categoryId: food })),
  };
  return (db) => new PostgresSortingWrites(db).store(bob.userId, scope, decisions, 'notEnough', ranAt);
}

/** Every row that Bob keeps on a booking, such as `own-set food payee`, `own-ask suggested food` or `own-set refused`. */
async function rowsOf({ race: { sql }, bob, food, rent, id }: Fixture): Promise<string[]> {
  const bookingNames = new Map([...sortedNames, ...askedNames, ...refusedNames].map((name) => [id(name), name]));
  const categoryNames = new Map([
    [food, 'food'],
    [rent, 'rent'],
  ]);
  const assigned = (await assignmentsOf(sql, bob.userId)).map((row) => ({
    ...row,
    text: `${categoryNames.get(row.category_id)} ${row.source}`,
  }));
  const suggested = (await suggestionsOf(sql, bob.userId)).map((row) => ({
    ...row,
    text: `suggested ${categoryNames.get(row.category_id)}`,
  }));
  const refused = (await refusalsOf(sql, bob.userId)).map((row) => ({ ...row, text: 'refused' }));
  return [...assigned, ...suggested, ...refused].map((row) => `${bookingNames.get(row.booking_id)} ${row.text}`).sort();
}

function stored(...accounts: readonly string[]): string[] {
  return accounts.flatMap((account) => [`${account}-ask suggested food`, `${account}-no refused`, `${account}-set food payee`]).sort();
}

interface Rival {
  readonly write: (fixture: Fixture) => Write;
  /** What another transaction holds until the rival waits for it, and the statement that waits. */
  readonly hold: (fixture: Fixture) => (holder: Holder) => Promise<unknown>;
  readonly waits: string;
  /** Where the run waits for the rival, and the rival for the run. */
  readonly runWaits: string;
  readonly rivalWaits: string;
  readonly rivalFirst: { readonly run: string; readonly rows: readonly string[] };
  readonly runFirst: { readonly rows: readonly string[] };
}

const picks = ['own-ask rent user', 'own-no refused', 'own-set rent user'];
const refusals = refusedNames.map((name) => `${name} refused`).sort();
const everything = stored('own', 'joint', 'lent');
const userWait = 'select users for no key update (transactionid) behind a waiter';
const accountWait = 'select accounts for key share (transactionid) behind a waiter';
const suggestionLock = 'select category_suggestions for update (transactionid) behind the holder';

const heldSuggestion =
  (name: string) =>
  ({ id }: Fixture) =>
    holdSuggestion(id(name));

const heldBooking =
  (name: string) =>
  ({ id }: Fixture) =>
    holdBooking(id(name));

const shareChange = {
  hold: heldSuggestion('joint-ask'),
  waits: suggestionLock,
  runWaits: 'select account_access for share (transactionid) behind a waiter',
  rivalWaits: 'select account_access for update (transactionid) behind a waiter',
  rivalFirst: { run: 'done', rows: stored('own', 'lent') },
  runFirst: { rows: stored('own', 'lent') },
};

const rivals: Record<string, Rival> = {
  'a pick by hand': {
    write:
      ({ bob, rent, id }) =>
      (db) =>
        new PostgresCategories(db).assign(bob.userId, [id('own-set'), id('own-ask')], rent),
    hold: heldBooking('own-set'),
    waits: 'select bookings for key share (transactionid) behind the holder',
    runWaits: userWait,
    rivalWaits: userWait,
    rivalFirst: { run: 'done', rows: [...picks, ...stored('joint', 'lent')].sort() },
    runFirst: { rows: [...picks, 'own-set refused', 'own-ask suggested food', ...stored('joint', 'lent')].sort() },
  },
  'the deletion of the category': {
    write:
      ({ bob, food }) =>
      (db) =>
        new PostgresCategories(db).remove(bob.userId, food),
    hold: heldSuggestion('own-ask'),
    waits: suggestionLock,
    runWaits: 'select categories for key share (transactionid) behind a waiter',
    rivalWaits: 'select categories for update (transactionid) behind a waiter',
    rivalFirst: { run: 'done', rows: refusals },
    runFirst: { rows: refusals },
  },
  'the removal of an account': {
    write: ({ bob, accounts }) => removed(bob.userId, accounts.own),
    hold: heldBooking('own-set'),
    waits: 'delete bookings (transactionid) behind the holder',
    runWaits: accountWait,
    rivalWaits: 'select accounts for update (transactionid) behind a waiter',
    rivalFirst: { run: 'done', rows: stored('joint', 'lent') },
    runFirst: { rows: stored('joint', 'lent') },
  },
  "the holder's detach of a joint account": {
    write: ({ bob, accounts }) => removed(bob.userId, accounts.lent),
    hold: heldSuggestion('lent-ask'),
    waits: suggestionLock,
    runWaits: accountWait,
    rivalWaits: 'select accounts for update (transactionid) behind a waiter',
    rivalFirst: { run: 'done', rows: stored('own', 'joint') },
    runFirst: { rows: stored('own', 'joint') },
  },
  'a revoke': {
    write:
      ({ alice, bob, accounts }) =>
      (db) =>
        new PostgresShares(db).revoke('account', alice.userId, accounts.joint, bob.userId),
    ...shareChange,
  },
  'a demotion to viewer': {
    write:
      ({ alice, bob, accounts }) =>
      (db) =>
        new PostgresShares(db).change('account', alice.userId, accounts.joint, bob.userId, 'viewer'),
    ...shareChange,
  },
  'the deletion of the user': {
    write: ({ bob }) => deletionOf(bob.userId),
    hold: heldBooking('own-set'),
    waits: 'delete bookings (transactionid) behind the holder',
    runWaits: userWait,
    rivalWaits: 'select users for update (transactionid) behind a waiter',
    rivalFirst: { run: 'userMissing', rows: [] },
    runFirst: { rows: [] },
  },
  'switching sorting off': {
    write: ({ bob }) => switchedOff(bob.userId),
    hold: heldSuggestion('own-ask'),
    waits: 'delete category_suggestions (transactionid) behind the holder',
    runWaits: userWait,
    rivalWaits: userWait,
    rivalFirst: { run: 'off', rows: refusals },
    runFirst: { rows: [...refusals, ...sortedNames.map((name) => `${name} food payee`)].sort() },
  },
  'a second run': {
    write: run,
    hold: heldSuggestion('own-ask'),
    waits: 'delete category_suggestions (transactionid) behind the holder',
    runWaits: userWait,
    rivalWaits: userWait,
    rivalFirst: { run: 'done', rows: everything },
    runFirst: { rows: everything },
  },
};

describe.skipIf(!databaseAvailable)('sorting locks under a repeatable read default', () => {
  const shared = sharedServer();
  let tests = 0;

  beforeAll(async () => {
    const server = shared();
    await server.sql.unsafe(`alter database ${server.app.settings.database.name} set default_transaction_isolation = 'repeatable read'`);
  });

  async function withFixture(test: (fixture: Fixture) => Promise<void>): Promise<void> {
    const { app, sql } = shared();
    tests += 1;
    const tag = `sorting-${tests}`;
    const [alice, bob] = [await seedReader(app, sql, `${tag}-alice`), await seedReader(app, sql, `${tag}-bob`)];
    const accounts = { own: bob.held.accountId, joint: alice.held.accountId, lent: await seedAccount(sql, bob, `${tag}-lent`) };
    await sql`
      insert into account_access (account_id, user_id, role)
      values (${accounts.joint}, ${bob.userId}, 'owner'), (${accounts.lent}, ${alice.userId}, 'owner')`;
    const [food, rent] = [await seedCategory(sql, bob.userId, 'Food'), await seedCategory(sql, bob.userId, 'Rent')];
    const db: Database = openDatabase(app.settings.database);
    const race = { database: app.settings.database, db, sql };
    try {
      await test({ race, alice, bob, accounts, food, rent, id: (name) => `${tag}-${name}` });
    } finally {
      await closeDatabase(db);
    }
  }

  async function seedRunData({ race: { sql }, bob, accounts, food, id }: Fixture): Promise<void> {
    for (const [account, accountId] of Object.entries(accounts)) {
      const rows = [`${account}-set`, `${account}-ask`, `${account}-no`].map((name) => ({ id: id(name), counterparty: name }));
      await seedNamed(sql, accountId, await seedRun(sql, accountId), rows);
      await seedSuggestion(sql, bob.userId, id(`${account}-ask`), food);
      await seedRefusal(sql, bob.userId, id(`${account}-no`));
    }
  }

  /** Bob has suggestions, stored in the order zz, mm, aa, on the bookings aa and zz of the joint account and on mm of his own. */
  async function seedCrossing({ race: { sql }, bob, accounts, food, id }: Fixture) {
    for (const [name, accountId, day] of [
      ['aa', accounts.joint, '2026-01-05'],
      ['zz', accounts.joint, '2026-01-06'],
      ['mm', accounts.own, '2026-01-05'],
    ] as const)
      await seedNamed(sql, accountId, await seedRun(sql, accountId), [{ id: id(name), counterparty: name, day }]);
    for (const name of ['zz', 'mm', 'aa']) await seedSuggestion(sql, bob.userId, id(name), food);
    return holdSuggestion(id('mm'));
  }

  async function lastRunOf({ race: { sql }, bob }: Fixture): Promise<unknown> {
    return sql`select set_count, suggested_count from category_sorting where user_id = ${bob.userId}`;
  }

  test.each(Object.entries(rivals))('a run that waits for %s stores only what is left', async (_, rival) => {
    await withFixture(async (fixture) => {
      await seedRunData(fixture);
      const waits = waitsOn(fixture.race.sql, [rival.waits, rival.runWaits]);
      const results = await raceWhileHeld(fixture.race, rival.hold(fixture), rival.write(fixture), run(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', rival.rivalFirst.run]);
      expect(await rowsOf(fixture)).toEqual([...rival.rivalFirst.rows]);
      if (rival.rivalFirst.run === 'userMissing') expect(await lastRunOf(fixture)).toEqual([]);
    });
  });

  test.each(Object.entries(rivals))('%s that waits for a run has the last word', async (_, rival) => {
    await withFixture(async (fixture) => {
      await seedRunData(fixture);
      const hold = holdSuggestion(fixture.id('own-ask'));
      const waits = waitsOn(fixture.race.sql, ['delete category_suggestions (transactionid) behind the holder', rival.rivalWaits]);
      const results = await raceWhileHeld(fixture.race, hold, run(fixture), rival.write(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await rowsOf(fixture)).toEqual([...rival.runFirst.rows]);
      if (rival.rivalFirst.run === 'userMissing') expect(await lastRunOf(fixture)).toEqual([]);
    });
  });

  test('deleting a category while an account with its suggestions is removed does not deadlock', async () => {
    await withFixture(async (fixture) => {
      const { race, alice, bob, accounts, food } = fixture;
      const hold = await seedCrossing(fixture);
      await race.sql`delete from account_access where account_id = ${accounts.joint} and user_id = ${alice.userId}`;
      const results = await raceWhileHeld(
        race,
        hold,
        (db) => new PostgresCategories(db).remove(bob.userId, food),
        removed(bob.userId, accounts.joint),
        'commit',
        waitsOn(race.sql, [suggestionLock, 'select accounts for update (transactionid) behind a waiter']),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await suggestionsOf(race.sql, bob.userId)).toEqual([]);
    });
  });

  test('deleting a category while a demotion ends the ownership of its suggested bookings does not deadlock', async () => {
    await withFixture(async (fixture) => {
      const { race, alice, bob, accounts, food } = fixture;
      const hold = await seedCrossing(fixture);
      const results = await raceWhileHeld(
        race,
        hold,
        (db) => new PostgresCategories(db).remove(bob.userId, food),
        (db) => new PostgresShares(db).change('account', alice.userId, accounts.joint, bob.userId, 'viewer'),
        'commit',
        waitsOn(race.sql, [suggestionLock, 'select category_suggestions for update (transactionid) behind a waiter']),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await suggestionsOf(race.sql, bob.userId)).toEqual([]);
    });
  });

  test('switching sorting off while the category of its suggestions is deleted does not deadlock', async () => {
    await withFixture(async (fixture) => {
      const { race, bob, food } = fixture;
      const results = await raceWhileHeld(
        race,
        await seedCrossing(fixture),
        switchedOff(bob.userId),
        (db) => new PostgresCategories(db).remove(bob.userId, food),
        'commit',
        waitsOn(race.sql, [
          'delete category_suggestions (transactionid) behind the holder',
          'select categories for update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await suggestionsOf(race.sql, bob.userId)).toEqual([]);
    });
  });

  test('switching sorting off while an account with suggestions is removed does not deadlock', async () => {
    await withFixture(async (fixture) => {
      const { race, alice, bob, accounts } = fixture;
      const hold = await seedCrossing(fixture);
      await race.sql`delete from account_access where account_id = ${accounts.joint} and user_id = ${alice.userId}`;
      const results = await raceWhileHeld(
        race,
        hold,
        switchedOff(bob.userId),
        removed(bob.userId, accounts.joint),
        'commit',
        waitsOn(race.sql, [
          'delete category_suggestions (transactionid) behind the holder',
          'select accounts for update (transactionid) behind a waiter',
        ]),
      );
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await suggestionsOf(race.sql, bob.userId)).toEqual([]);
    });
  });
});
