import { beforeAll, describe, expect, test } from 'bun:test';
import { pathDays, type StoredBalanceForecast } from '../../src/forecast/balance-path';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresBalanceForecasts } from '../../src/storage/postgres-balance-forecasts';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresShares } from '../../src/storage/postgres-shares';
import { PostgresTrackedItemEdits } from '../../src/storage/postgres-tracked-item-edits';
import { deleteUserWithData } from '../../src/storage/postgres-user-deletion';
import { type Holder, outcomes, raceWhileHeld } from '../fixtures/held-transaction-race';
import { waitsOn } from '../fixtures/lock-waits';
import { newKey } from '../fixtures/postgres-store';
import { type Reader, seedAccount, seedReader } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';
import type { RaceDatabase } from '../fixtures/user-lock-race';

type Write = (db: Database) => Promise<string>;

/** Bob forecasts his own account, one he co-owns on Alice's login and one of his own login that Alice co-owns. */
interface Fixture {
  readonly race: RaceDatabase;
  readonly alice: Reader;
  readonly bob: Reader;
  readonly accounts: { readonly own: string; readonly joint: string; readonly lent: string };
}

function forecastBy(model: string): StoredBalanceForecast {
  const days = Array<bigint>(pathDays).fill(1n);
  return {
    accountsKey: 'key',
    model,
    madeAt: new Date('2026-12-16T18:00:00.000Z'),
    historyFrom: '2025-12-16',
    path: { through: '2026-12-15', low: days, middle: days, high: days },
    accuracy: null,
  };
}

function storing(model: string): (fixture: Fixture) => Write {
  return ({ bob, accounts }) =>
    (db) =>
      new PostgresBalanceForecasts(db).store(bob.userId, Object.values(accounts), forecastBy(model));
}

const writePath = storing('first');

interface Rival {
  readonly write: (fixture: Fixture) => Write;
  /** Where the path write waits for the rival, and the rival for the path write. */
  readonly pathWaits: string;
  readonly rivalWaits: string;
  /** What the path write answers after the rival, and the model whose path is left in either order. */
  readonly answer: string;
  readonly left?: { readonly rivalFirst: string; readonly pathFirst: string };
}

const waiting = (statement: string) => `${statement} (transactionid) behind a waiter`;
const accountWaits = { pathWaits: waiting('select accounts for key share'), rivalWaits: waiting('select accounts for update') };
const accessWaits = { pathWaits: waiting('select account_access for share'), rivalWaits: waiting('select account_access for update') };
const userWait = waiting('select users for no key update');

const rivals: Record<string, Rival> = {
  'a revoke': {
    write:
      ({ alice, bob, accounts }) =>
      (db) =>
        new PostgresShares(db).revoke('account', alice.userId, accounts.joint, bob.userId),
    ...accessWaits,
    answer: 'notOwned',
  },
  'a demotion to viewer': {
    write:
      ({ alice, bob, accounts }) =>
      (db) =>
        new PostgresShares(db).change('account', alice.userId, accounts.joint, bob.userId, 'viewer'),
    ...accessWaits,
    answer: 'notOwned',
  },
  "the holder's detach of a joint account": {
    write:
      ({ bob, accounts }) =>
      (db) =>
        new PostgresTrackedItemEdits(db).removeAccount(bob.userId, accounts.lent),
    ...accountWaits,
    answer: 'notOwned',
  },
  'the removal of an account': {
    write:
      ({ bob, accounts }) =>
      (db) =>
        new PostgresTrackedItemEdits(db).removeAccount(bob.userId, accounts.own),
    ...accountWaits,
    answer: 'notOwned',
  },
  'the deletion of the login': {
    write:
      ({ bob }) =>
      async (db) =>
        new PostgresBankLogins(db, new PostgresBankCredentials(db, await newKey())).remove(bob.userId, bob.held.loginId),
    ...accountWaits,
    answer: 'notOwned',
  },
  'the deletion of the user': {
    write:
      ({ bob }) =>
      (db) =>
        db.transaction((tx) => deleteUserWithData(tx, bob.userId), { isolationLevel: 'read committed' }),
    pathWaits: userWait,
    rivalWaits: waiting('select users for update'),
    answer: 'userMissing',
  },
  'a second run': {
    write: storing('second'),
    pathWaits: userWait,
    rivalWaits: userWait,
    answer: 'done',
    left: { rivalFirst: 'first', pathFirst: 'second' },
  },
};

describe.skipIf(!databaseAvailable)('balance path locks under a repeatable read default', () => {
  const shared = sharedServer();
  let tests = 0;

  beforeAll(async () => {
    const server = shared();
    await server.sql.unsafe(`alter database ${server.app.settings.database.name} set default_transaction_isolation = 'repeatable read'`);
  });

  /** Bob already has a path, whose row another transaction holds until both writes wait. */
  async function withFixture(test: (fixture: Fixture, hold: (holder: Holder) => Promise<unknown>) => Promise<void>): Promise<void> {
    const { app, sql } = shared();
    tests += 1;
    const tag = `path-${tests}`;
    const [alice, bob] = [await seedReader(app, sql, `${tag}-alice`), await seedReader(app, sql, `${tag}-bob`)];
    const accounts = { own: bob.held.accountId, joint: alice.held.accountId, lent: await seedAccount(sql, bob, `${tag}-lent`) };
    await sql`
      insert into account_access (account_id, user_id, role)
      values (${accounts.joint}, ${bob.userId}, 'owner'), (${accounts.lent}, ${alice.userId}, 'owner')`;
    const db: Database = openDatabase(app.settings.database);
    const fixture = { race: { database: app.settings.database, db, sql }, alice, bob, accounts };
    try {
      expect(await storing('before')(fixture)(db)).toBe('done');
      await test(fixture, (holder) => holder`select 1 from balance_forecasts where user_id = ${bob.userId} for update`);
    } finally {
      await closeDatabase(db);
    }
  }

  async function modelsOf({ race: { sql }, bob }: Fixture): Promise<string[]> {
    return ((await sql`select model from balance_forecasts where user_id = ${bob.userId}`) as { model: string }[]).map(
      ({ model }) => model,
    );
  }

  test.each(Object.entries(rivals))('a path write that waits for %s stores nothing for an account the user lost', async (_, rival) => {
    await withFixture(async (fixture, hold) => {
      const held = rival.left === undefined ? 'delete balance_forecasts' : 'insert balance_forecasts';
      const waits = waitsOn(fixture.race.sql, [`${held} (transactionid) behind the holder`, rival.pathWaits]);
      const results = await raceWhileHeld(fixture.race, hold, rival.write(fixture), writePath(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', rival.answer]);
      expect(await modelsOf(fixture)).toEqual(rival.left === undefined ? [] : [rival.left.rivalFirst]);
    });
  });

  test.each(Object.entries(rivals))('%s that waits for a path write has the last word', async (_, rival) => {
    await withFixture(async (fixture, hold) => {
      const waits = waitsOn(fixture.race.sql, ['insert balance_forecasts (transactionid) behind the holder', rival.rivalWaits]);
      const results = await raceWhileHeld(fixture.race, hold, writePath(fixture), rival.write(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await modelsOf(fixture)).toEqual(rival.left === undefined ? [] : [rival.left.pathFirst]);
    });
  });

  test('a path write gives up when it waits too long for a lock', async () => {
    await withFixture(async (fixture) => {
      const holder = await fixture.race.sql.reserve();
      try {
        await holder`begin`;
        await holder`select 1 from users where id = ${fixture.bob.userId} for update`;
        const store = new PostgresBalanceForecasts(fixture.race.db, { lockTimeoutMs: 50 });
        const written = store.store(fixture.bob.userId, [fixture.accounts.own], forecastBy('late'));
        await expect(written).rejects.toMatchObject({ cause: { errno: '55P03' } });
      } finally {
        await holder`rollback`;
        holder.release();
      }
      expect(await modelsOf(fixture)).toEqual(['before']);
    });
  });
});
