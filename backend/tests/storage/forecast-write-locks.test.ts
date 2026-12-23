import { beforeAll, describe, expect, test } from 'bun:test';
import { pathDays, type StoredBalanceForecast } from '../../src/forecast/balance-path';
import { closeDatabase, type Database, openDatabase } from '../../src/storage/database';
import { PostgresBalanceForecasts } from '../../src/storage/postgres-balance-forecasts';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresBankLogins } from '../../src/storage/postgres-bank-logins';
import { PostgresRecurringChoices } from '../../src/storage/postgres-recurring-choices';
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

type AccountName = 'own' | 'joint' | 'lent';

const accountNames: readonly AccountName[] = ['joint', 'lent', 'own'];

/** Bob has a path of three accounts and a choice on each: his own account, one he co-owns on Alice's login
 * and one of his own login that Alice co-owns. */
interface Fixture {
  readonly race: RaceDatabase;
  readonly alice: Reader;
  readonly bob: Reader;
  readonly accounts: Readonly<Record<AccountName, string>>;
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

/** The payment on an account carries the account's name here. */
function choosing(account: AccountName, choice: 'confirmed' | 'dismissed'): (fixture: Fixture) => Write {
  return ({ bob, accounts }) =>
    (db) =>
      new PostgresRecurringChoices(db).choose(bob.userId, { paymentId: account, accountId: accounts[account], choice });
}

interface Rival {
  readonly write: (fixture: Fixture) => Write;
  /** Where the write waits for the rival, and the rival for the write. */
  readonly writeWaits: string;
  readonly rivalWaits: string;
  /** What the path write and a choice on the account answer after the rival. */
  readonly pathAnswer: string;
  readonly choiceAnswer: string;
  readonly account: AccountName;
  /** The accounts whose choices the rival leaves. */
  readonly keeps: readonly AccountName[];
  /** The model whose path is left in either order; none without it. */
  readonly left?: { readonly rivalFirst: string; readonly pathFirst: string };
}

const waiting = (statement: string) => `${statement} (transactionid) behind a waiter`;
const accountWaits = { writeWaits: waiting('select accounts for key share'), rivalWaits: waiting('select accounts for update') };
const accessWaits = { writeWaits: waiting('select account_access for share'), rivalWaits: waiting('select account_access for update') };
const userWait = waiting('select users for no key update');

const rivals: Record<string, Rival> = {
  'a revoke': {
    write:
      ({ alice, bob, accounts }) =>
      (db) =>
        new PostgresShares(db).revoke('account', alice.userId, accounts.joint, bob.userId),
    ...accessWaits,
    pathAnswer: 'notOwned',
    choiceAnswer: 'notFound',
    account: 'joint',
    keeps: ['lent', 'own'],
  },
  'a demotion to viewer': {
    write:
      ({ alice, bob, accounts }) =>
      (db) =>
        new PostgresShares(db).change('account', alice.userId, accounts.joint, bob.userId, 'viewer'),
    ...accessWaits,
    pathAnswer: 'notOwned',
    choiceAnswer: 'notFound',
    account: 'joint',
    keeps: ['lent', 'own'],
  },
  "the holder's detach of a joint account": {
    write:
      ({ bob, accounts }) =>
      (db) =>
        new PostgresTrackedItemEdits(db).removeAccount(bob.userId, accounts.lent),
    ...accountWaits,
    pathAnswer: 'notOwned',
    choiceAnswer: 'notFound',
    account: 'lent',
    keeps: ['joint', 'own'],
  },
  'the removal of an account': {
    write:
      ({ bob, accounts }) =>
      (db) =>
        new PostgresTrackedItemEdits(db).removeAccount(bob.userId, accounts.own),
    ...accountWaits,
    pathAnswer: 'notOwned',
    choiceAnswer: 'notFound',
    account: 'own',
    keeps: ['joint', 'lent'],
  },
  'the deletion of the login': {
    write:
      ({ bob }) =>
      async (db) =>
        new PostgresBankLogins(db, new PostgresBankCredentials(db, await newKey())).remove(bob.userId, bob.held.loginId),
    ...accountWaits,
    pathAnswer: 'notOwned',
    choiceAnswer: 'notFound',
    account: 'own',
    keeps: ['joint'],
  },
  'the deletion of the user': {
    write:
      ({ bob }) =>
      (db) =>
        db.transaction((tx) => deleteUserWithData(tx, bob.userId), { isolationLevel: 'read committed' }),
    writeWaits: userWait,
    rivalWaits: waiting('select users for update'),
    pathAnswer: 'userMissing',
    choiceAnswer: 'userMissing',
    account: 'joint',
    keeps: [],
  },
  'a second run': {
    write: storing('second'),
    writeWaits: userWait,
    rivalWaits: userWait,
    pathAnswer: 'done',
    choiceAnswer: 'done',
    account: 'own',
    keeps: accountNames,
    left: { rivalFirst: 'first', pathFirst: 'second' },
  },
};

describe.skipIf(!databaseAvailable)('balance path and choice locks under a repeatable read default', () => {
  const shared = sharedServer();
  let tests = 0;

  beforeAll(async () => {
    const server = shared();
    await server.sql.unsafe(`alter database ${server.app.settings.database.name} set default_transaction_isolation = 'repeatable read'`);
  });

  async function withFixture(test: (fixture: Fixture) => Promise<void>): Promise<void> {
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
      for (const account of accountNames) expect(await choosing(account, 'confirmed')(fixture)(db)).toBe('done');
      await test(fixture);
    } finally {
      await closeDatabase(db);
    }
  }

  function holdPath({ bob }: Fixture) {
    return (holder: Holder) => holder`select 1 from balance_forecasts where user_id = ${bob.userId} for update`;
  }

  function holdChoice({ bob }: Fixture, account: AccountName) {
    return (holder: Holder) => holder`select 1 from recurring_choices where user_id = ${bob.userId} and payment_id = ${account} for update`;
  }

  const rivalAtPath = (rival: Rival) =>
    `${rival.left === undefined ? 'delete balance_forecasts' : 'insert balance_forecasts'} (transactionid) behind the holder`;

  async function choicesOf({ race: { sql }, bob }: Fixture): Promise<string[]> {
    const rows: { name: string; choice: string }[] = await sql`
      select payment_id as name, choice from recurring_choices where user_id = ${bob.userId} order by payment_id`;
    return rows.map(({ name, choice }) => `${name} ${choice}`);
  }

  async function modelsOf({ race: { sql }, bob }: Fixture): Promise<string[]> {
    return ((await sql`select model from balance_forecasts where user_id = ${bob.userId}`) as { model: string }[]).map(
      ({ model }) => model,
    );
  }

  test.each(Object.entries(rivals))('a path write that waits for %s stores nothing for an account the user lost', async (_, rival) => {
    await withFixture(async (fixture) => {
      const waits = waitsOn(fixture.race.sql, [rivalAtPath(rival), rival.writeWaits]);
      const results = await raceWhileHeld(fixture.race, holdPath(fixture), rival.write(fixture), writePath(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', rival.pathAnswer]);
      expect(await modelsOf(fixture)).toEqual(rival.left === undefined ? [] : [rival.left.rivalFirst]);
    });
  });

  test.each(Object.entries(rivals))('%s that waits for a path write has the last word', async (_, rival) => {
    await withFixture(async (fixture) => {
      const waits = waitsOn(fixture.race.sql, ['insert balance_forecasts (transactionid) behind the holder', rival.rivalWaits]);
      const results = await raceWhileHeld(fixture.race, holdPath(fixture), writePath(fixture), rival.write(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await modelsOf(fixture)).toEqual(rival.left === undefined ? [] : [rival.left.pathFirst]);
      expect(await choicesOf(fixture)).toEqual(rival.keeps.map((account) => `${account} confirmed`));
    });
  });

  test.each(Object.entries(rivals))('a choice that waits for %s is stored only while the user owns the account', async (_, rival) => {
    await withFixture(async (fixture) => {
      const waits = waitsOn(fixture.race.sql, [rivalAtPath(rival), rival.writeWaits]);
      const choice = choosing(rival.account, 'dismissed')(fixture);
      const results = await raceWhileHeld(fixture.race, holdPath(fixture), rival.write(fixture), choice, 'commit', waits);
      expect(outcomes(results)).toEqual(['done', rival.choiceAnswer]);
      expect(await choicesOf(fixture)).toEqual(
        rival.keeps.map((account) => `${account} ${account === rival.account ? 'dismissed' : 'confirmed'}`),
      );
    });
  });

  test.each(Object.entries(rivals))('%s that waits for a choice takes the lost account’s choice away', async (_, rival) => {
    await withFixture(async (fixture) => {
      const waits = waitsOn(fixture.race.sql, ['insert recurring_choices (transactionid) behind the holder', rival.rivalWaits]);
      const choice = choosing(rival.account, 'dismissed')(fixture);
      const results = await raceWhileHeld(fixture.race, holdChoice(fixture, rival.account), choice, rival.write(fixture), 'commit', waits);
      expect(outcomes(results)).toEqual(['done', 'done']);
      expect(await choicesOf(fixture)).toEqual(
        rival.keeps.map((account) => `${account} ${account === rival.account ? 'dismissed' : 'confirmed'}`),
      );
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
