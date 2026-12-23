import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SQL } from 'bun';
import { monthRange } from '../../src/dates/calendar-month';
import { serverMessages } from '../../src/http/server-messages';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { migrateDatabase } from '../../src/storage/migrate';
import { databaseEnv } from '../fixtures/database-env';
import { migrateBefore, withDatabase, withEmptyDatabase } from '../fixtures/earlier-migrations';
import { seedCovered } from '../fixtures/forecast-data';
import { seedBareUser } from '../fixtures/held-data';
import { seedBankAccount, seedLogin } from '../fixtures/net-worth-data';
import { withClient } from '../fixtures/postgres-store';
import { seedBookings } from '../fixtures/read-api-data';
import { withProgram } from '../fixtures/shell-program';
import { databaseAvailable } from '../fixtures/test-database';
import { unusedDatabase } from '../fixtures/unused-database';

const script = fileURLToPath(new URL('../../scripts/check-forecast.ts', import.meta.url));

/** The number of migrations of release 1.1. */
const migrationsOf11 = 21;

const realModelMs = 120_000;

const usage = 'Usage: check-forecast.ts <username>\n';
const unknownUser = 'There is no user with this name.\n';
const tooFew = 'The cash accounts of this user have no day with 3 complete months before it and 30 known days after it.\n';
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

/** Stands in for Python: every balance falls by 10 euros a day. It notes the lengths of the series of each call. */
const fallingModel = `exec ${process.execPath} --no-env-file -e '
  const { series } = JSON.parse(await Bun.stdin.text());
  require("node:fs").appendFileSync(process.argv[1], JSON.stringify(series.map((each) => each.length)) + "\\n");
  const line = (perDay) => Array.from({ length: 180 }, (_, index) => perDay * (index + 1));
  const path = { low: line(-1001), middle: line(-1000), high: line(-999) };
  console.log(JSON.stringify({ version: 1, model: "falling@1", paths: series.map(() => path) }));
' "$(dirname "$0")/calls"`;

async function withFallingModel(database: DatabaseSettings, username: string): Promise<Printed & { readonly calls: string }> {
  return withProgram(fallingModel, async (program, folder) => {
    const printed = await checked(database, [username], { ML_PYTHON: program });
    return { ...printed, calls: await readFile(join(folder, 'calls'), 'utf8').catch(() => '') };
  });
}

interface Payment {
  readonly bookingDate: string;
  readonly amountMinor: bigint;
}

function onDay(day: string, amountMinor: bigint, from: string, to: string): Payment[] {
  return monthRange(from, to).map((month) => ({ bookingDate: `${month}-${day}`, amountMinor }));
}

/** A user with one checking account, read from the first of January 2026 up to a day. */
async function seedUser(sql: SQL, name: string, upTo: string, payments: readonly Payment[], from = '2026-01-01'): Promise<string> {
  const userId = await seedBareUser(sql, name);
  const loginId = await seedLogin(sql, userId, `${name}-login`);
  const accountId = await seedBankAccount(sql, userId, { loginId, key: name, kind: 'checking' });
  await seedCovered(sql, accountId, from, 1_000_000n, upTo);
  await seedBookings(sql, accountId, payments);
  // One payee per day of the month, named by a letter, because a payee's digits do not count.
  await sql`update bookings set counterparty = 'Payee ' || chr(64 + extract(day from booking_date)::int) where account_id = ${accountId}`;
  return userId;
}

/**
 * Rent of 300 euros on every 5th and nothing else: an unchanged balance misses all of it, the rules nothing, and the model
 * 10 euros of it after 31 and after 91 days, and nothing after the 180 days of its path.
 */
const rentOnly = `Compared on 16 days of your history. A miss is given in percent of a month's spending.
Lowest balance in 30 days: model 4 %, rules 0 %, unchanged balance 100 %
Balance in 30 days: model 4 %, rules 0 %, unchanged balance 100 %
Balance in 90 days: model 4 %, rules 0 %, unchanged balance 300 %
Balance in 180 days: model 0 %, rules 0 %, unchanged balance 600 % (fewer than 5 days)
`;

/**
 * On its only day, 1 April, the user knows neither the rent of that day, which is 100 euros dearer, nor the trip planned
 * later, but had planned the 100 euros. The rent of 1 May is the second one within 30 days.
 */
const oneDay = `Compared on 1 day of your history. A miss is given in percent of a month's spending.
Lowest balance in 30 days: model 97 %, rules 0 %, unchanged balance 233 % (fewer than 5 days)
Balance in 30 days: model 97 %, rules 0 %, unchanged balance 233 % (fewer than 5 days)
Balance in 90 days: not enough history
Balance in 180 days: not enough history
`;

function seedRentOnly(sql: SQL): Promise<string> {
  return seedUser(sql, 'alice', '2026-10-08', onDay('05', -30_000n, '2026-01', '2026-10'));
}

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

describe.skipIf(!databaseAvailable)('the check of the forecast on real data', () => {
  test('on a database of 1.1 it compares the three methods on every tenth day with one question to the model, and writes nothing', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, (db) => migrateBefore(db, migrationsOf11));
      await withClient(database, async (sql) => {
        await seedRentOnly(sql);
        await readOnly(sql, database);
        const { calls, ...printed } = await withFallingModel(database, 'ALICE');
        expect(printed).toEqual({ code: 0, stdout: rentOnly, stderr: '' });
        // From 1 April, with the 90 days up to 31 March, to 1 September.
        expect(JSON.parse(calls)).toEqual([90, 100, 110, 120, 130, 140, 151, 161, 171, 181, 191, 201, 212, 222, 232, 243]);
      });
    });
  }, 60_000);

  test('on the current database it knows on each day only what the user had planned by then, and it prints no figures without the data or the model', async () => {
    await withEmptyDatabase(async (database) => {
      await withDatabase(database, migrateDatabase);
      await withClient(database, async (sql) => {
        await seedRentOnly(sql);
        const rent = [...onDay('01', -30_000n, '2026-01', '2026-05'), { bookingDate: '2026-04-01', amountMinor: -10_000n }];
        const bob = await seedUser(sql, 'bob', '2026-05-01', rent);
        await sql`
          insert into planned_events (user_id, name, day, amount_minor, currency, repeat, created_at)
          values (${bob}, 'Dearer rent', '2026-04-05', -10000, 'EUR', 'once', '2026-03-20T10:00:00Z'),
            (${bob}, 'Trip', '2026-04-20', -5000, 'EUR', 'once', '2026-04-10T10:00:00Z')`;
        await seedUser(sql, 'carol', '2026-04-30', onDay('05', -30_000n, '2026-01', '2026-04'));
        await seedBareUser(sql, 'dora');
        await readOnly(sql, database);
        expect(await withFallingModel(database, 'alice')).toMatchObject({ code: 0, stdout: rentOnly, stderr: '' });
        expect(await withFallingModel(database, 'bob')).toMatchObject({ code: 0, stdout: oneDay, stderr: '', calls: '[90]\n' });
        for (const name of ['carol', 'dora'])
          expect(await withFallingModel(database, name)).toEqual({ code: 1, stdout: '', stderr: tooFew, calls: '' });
        expect(await checked(database, ['erin'])).toEqual({ code: 1, stdout: '', stderr: unknownUser });
        for (const python of ['', '/nowhere/python'])
          expect(await checked(database, ['alice'], { ML_PYTHON: python })).toEqual({ code: 1, stdout: '', stderr: modelUnavailable });
      });
    });
  }, 60_000);

  test(
    'the real model is asked about the newest 36 days of a longer history',
    async () => {
      await withEmptyDatabase(async (database) => {
        await withDatabase(database, migrateDatabase);
        await withClient(database, async (sql) => {
          const payments = [
            ...onDay('05', -90_000n, '2025-01', '2026-11'),
            ...onDay('27', 240_000n, '2025-01', '2026-11'),
            ...['08', '15', '22'].flatMap((day) => onDay(day, -40_000n, '2025-01', '2026-11')),
          ];
          await seedUser(sql, 'alice', '2026-11-30', payments, '2025-01-01');
          const { code, stdout, stderr } = await checked(database, ['alice']);
          expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
          const share = '\\d+ %';
          const shares = `model ${share}, rules ${share}, unchanged balance ${share}`;
          expect(stdout).toMatch(
            new RegExp(
              `^Compared on 36 days of your history\\. A miss is given in percent of a month's spending\\.\\n` +
                `Lowest balance in 30 days: ${shares}\\n${[30, 90, 180].map((days) => `Balance in ${days} days: ${shares}\\n`).join('')}$`,
            ),
          );
        });
      });
    },
    realModelMs,
  );
});
