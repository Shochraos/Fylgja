import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { SQL } from 'bun';
import { serverMessages } from '../../src/http/server-messages';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { migrateDatabase } from '../../src/storage/migrate';
import { databaseEnv } from '../fixtures/database-env';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { seedBareUser } from '../fixtures/held-data';
import { seedBankAccount } from '../fixtures/net-worth-data';
import { withClient } from '../fixtures/postgres-store';
import { seedRun } from '../fixtures/read-api-data';
import { type NamedBooking, seedAssigned, seedCategory, seedNamed } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const script = fileURLToPath(new URL('../../scripts/check-categories.ts', import.meta.url));

const firstSourceMigration = 21;

const usage = 'Usage: check-categories.ts <username>\n';
const unknownUser = 'There is no user with this name.\n';
const tooFew = 'This user has not sorted bookings by hand in two months or more.\n';
const databaseUnreadable = 'Could not read the database at DATABASE_HOST. Check that it is running and reachable.\n';
const modelUnavailable = 'The model did not answer. Set ML_PYTHON to the Python interpreter of the image and try again.\n';

interface Printed {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function checked(database: DatabaseSettings, args: readonly string[], change: Record<string, string> = {}): Promise<Printed> {
  const env = { PATH: process.env.PATH ?? '', ML_PYTHON: process.env.ML_PYTHON ?? '', ...databaseEnv(database), ...change };
  const child = Bun.spawn([process.execPath, '--no-env-file', script, ...args], { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, stdout, stderr };
}

const towns = ['Northfield', 'Southgate', 'Eastbrook', 'Westhaven', 'Oldtown', 'Newbridge', 'Hillcrest', 'Lakeside'];

const kinds = [
  { kind: 'bakery', name: 'Bakery', category: 'Food', amountMinor: -480n },
  { kind: 'power', name: 'Powerworks electricity', category: 'Energy', amountMinor: -7_900n },
  { kind: 'savings', name: 'Savings deposit', category: 'Transfer', amountMinor: -90_000n },
];

/**
 * Alice sorted 24 payees by hand in January. In February she sorted 59 bookings: 36 of these payees, 3 of them differently,
 * 20 of one new shop, 1 of another that she put into an unlikely category, a new savings account and a booking without a name.
 * `look` is the column that holds a category's colour in the database's version.
 */
async function seedTwoMonths(
  sql: SQL,
  look: { hue: number } | { colour: string },
): Promise<{ accountId: string; userId: string; runId: string; sort: (id: string, category: string) => Promise<void> }> {
  const userId = await seedBareUser(sql, 'alice');
  const accountId = await seedBankAccount(sql, userId, { loginId: null, key: 'main' });
  const runId = await seedRun(sql, accountId);
  for (const [index, name] of ['Food', 'Energy', 'Transfer'].entries())
    await sql`insert into categories ${sql({
      id: `00000000-0000-4000-8000-00000000000${index}`,
      user_id: userId,
      name,
      built_in: name === 'Transfer' ? 'transfer' : null,
      ...look,
    })}`;
  const sort = async (id: string, category: string) => {
    await sql`insert into booking_categories (user_id, booking_id, category_id)
      select ${userId}, ${id}, id from categories where user_id = ${userId} and name = ${category}`;
  };
  const add = async (id: string, day: string, counterparty: string, amountMinor: bigint, category: string) => {
    await seedNamed(sql, accountId, runId, [{ id, counterparty, day, amountMinor }]);
    await sort(id, category);
  };
  for (const { kind, name, category, amountMinor } of kinds)
    for (const [index, town] of towns.entries()) {
      const amount = amountMinor - BigInt(index);
      await add(`${kind}-${index}-january`, '2026-01-05', `${name} ${town}`, amount, category);
      await add(`${kind}-${index}-february`, '2026-02-05', `${name} ${town}`, amount, index === 0 ? 'Energy' : category);
      if (index < 4)
        await add(
          `${kind}-${index}-again`,
          '2026-02-20',
          `${name} ${town}`,
          amount,
          index === 0 && kind === 'bakery' ? 'Energy' : category,
        );
    }
  for (let visit = 0; visit < 20; visit += 1) await add(`shop-like-${visit}`, '2026-02-06', 'Bakery Riverside', -470n, 'Food');
  await add('shop-unlike', '2026-02-07', 'Bakery Lakeview', -470n, 'Energy');
  await add('savings-new', '2026-02-08', 'Savings deposit Riverside', -90_100n, 'Transfer');
  await add('nameless', '2026-02-09', '4711', -480n, 'Food');
  return { accountId, userId, runId, sort };
}

const figures = `Known payees: 61 % of bookings, 91 % right
Model, sorted by itself: 36 % of bookings, 95 % right (fewer than 20 payees)
Suggestions: 2 % of bookings, 100 % right (fewer than 20 payees)
Not sorted: 2 % of bookings
`;

/** Dora sorted one shop in January, and in February the same one and another. */
async function seedOnePayee(sql: SQL): Promise<void> {
  const userId = await seedBareUser(sql, 'dora');
  const accountId = await seedBankAccount(sql, userId, { loginId: null, key: 'dora' });
  await seedNamed(sql, accountId, await seedRun(sql, accountId), [
    { id: 'dora-january', counterparty: 'Bakery', day: '2026-01-05' },
    { id: 'dora-february', counterparty: 'Bakery', day: '2026-02-05' },
    { id: 'dora-new', counterparty: 'Florist', day: '2026-02-06' },
  ]);
  const food = await seedCategory(sql, userId, 'Food');
  for (const id of ['dora-january', 'dora-february', 'dora-new']) await seedAssigned(sql, userId, id, food, 'user');
}

const withoutModel = `Known payees: 50 % of bookings, 100 % right (fewer than 20 payees)
Model: not asked in any month
Not sorted: 50 % of bookings (fewer than 20 bookings)
`;

/** Erin sorted 26 shops and one power company in January, too one-sided for a limit, and in February her salary. */
async function seedOneSided(sql: SQL): Promise<void> {
  const userId = await seedBareUser(sql, 'erin');
  const accountId = await seedBankAccount(sql, userId, { loginId: null, key: 'erin' });
  const runId = await seedRun(sql, accountId);
  const categoryIds = { food: await seedCategory(sql, userId, 'Food'), other: await seedCategory(sql, userId, 'Other') };
  const add = async (id: string, booking: Omit<NamedBooking, 'id'>, category: keyof typeof categoryIds) => {
    await seedNamed(sql, accountId, runId, [{ id, ...booking }]);
    await seedAssigned(sql, userId, id, categoryIds[category], 'user');
  };
  for (const letter of 'abcdefghijklmnopqrstuvwxyz') await add(`erin-${letter}`, { counterparty: `Shop ${letter}` }, 'food');
  await add('erin-power', { counterparty: 'Powerworks electricity' }, 'other');
  await add('erin-salary', { counterparty: 'Employer', day: '2026-02-05', amountMinor: 250_000n }, 'other');
}

const barelyAsked = `Known payees: none
Model, sorted by itself: none (asked about fewer than 20 payees)
Suggestions: none (asked about fewer than 20 payees)
Not sorted: 100 % of bookings (fewer than 20 bookings)
`;

async function readOnly(sql: SQL, { name }: DatabaseSettings): Promise<void> {
  await sql.unsafe(`alter database ${name} set default_transaction_read_only = on`);
}

test('a call without exactly one name prints the usage, and one without a database or its password a fixed line', async () => {
  for (const args of [[], ['alice', 'bob'], ['--help']])
    expect(await checked(unusedDatabase, args)).toEqual({ code: 2, stdout: '', stderr: usage });
  const closed = { ...unusedDatabase, host: '127.0.0.1', port: 1 };
  expect(await checked(closed, ['alice'])).toEqual({ code: 1, stdout: '', stderr: databaseUnreadable });
  expect(await checked(closed, ['alice'], { DATABASE_PASSWORD: '' })).toEqual({
    code: 2,
    stdout: '',
    stderr: `${serverMessages.databasePasswordMissing}\n`,
  });
}, 30_000);

describe.skipIf(!databaseAvailable)('the check of the categories on real data', () => {
  test('on a database of 1.1 it prints how much each part would have sorted and how much of that was right, and writes nothing', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, firstSourceMigration));
      await withClient(database, async (sql) => {
        await seedTwoMonths(sql, { hue: 110 });
        await readOnly(sql, database);
        expect(await checked(database, ['ALICE'])).toEqual({ code: 0, stdout: figures, stderr: '' });
      });
    });
  }, 60_000);

  test('on the current database it leaves automatic categories out, and it prints no figures without the data or a model that it asked', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, migrateDatabase);
      await withClient(database, async (sql) => {
        await seedBareUser(sql, 'bob');
        await seedOnePayee(sql);
        await seedOneSided(sql);
        const { accountId, runId, sort } = await seedTwoMonths(sql, { colour: '#b0b257' });
        await seedNamed(sql, accountId, runId, [{ id: 'automatic', counterparty: 'Bakery Oldtown', day: '2026-02-10' }]);
        await sort('automatic', 'Energy');
        await sql`update booking_categories set source = 'payee' where booking_id = 'automatic'`;
        await readOnly(sql, database);
        expect(await checked(database, ['alice'])).toEqual({ code: 0, stdout: figures, stderr: '' });
        expect(await checked(database, ['alice'], { ML_PYTHON: '' })).toEqual({ code: 1, stdout: '', stderr: modelUnavailable });
        expect(await checked(database, ['carol'])).toEqual({ code: 1, stdout: '', stderr: unknownUser });
        expect(await checked(database, ['bob'])).toEqual({ code: 1, stdout: '', stderr: tooFew });
        expect(await checked(database, ['dora'], { ML_PYTHON: '/nowhere/python' })).toEqual({ code: 0, stdout: withoutModel, stderr: '' });
        expect(await checked(database, ['erin'])).toEqual({ code: 0, stdout: barelyAsked, stderr: '' });
      });
    });
  }, 60_000);
});
