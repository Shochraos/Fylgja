import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { servedRoutes } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart } from '../fixtures/api-server';
import {
  body,
  expectFailure,
  expectOk,
  grantViewer,
  type Reader,
  seedAccount,
  seedBookings,
  seedReader,
  seedRun,
} from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

interface PendingEntry {
  readonly position: number;
  readonly bookingDate: string | null;
  readonly valueDate: string | null;
  readonly amountMinor: bigint;
}

interface Total {
  readonly currency: string;
  readonly categoryId: string | null;
  readonly spentMinor: string;
  readonly count: number;
}

interface Income {
  readonly currency: string;
  readonly incomeMinor: string;
  readonly count: number;
}

interface Transfer {
  readonly accountId: string;
  readonly currency: string;
  readonly netMinor: string;
}

interface Seeded {
  readonly alice: Reader;
  readonly bob: Reader;
  readonly main: string;
  readonly second: string;
  readonly viewed: string;
  readonly food: string;
  readonly salary: string;
  readonly big: string;
  readonly rent: string;
}

async function seedPending(sql: SQL, accountId: string, entries: readonly PendingEntry[]): Promise<void> {
  const runId = await seedRun(sql, accountId);
  for (const { position, bookingDate, valueDate, amountMinor } of entries)
    await sql`
      insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
      values (${accountId}, ${runId}, ${position}, ${bookingDate}, ${valueDate}, ${amountMinor.toString()}, 'EUR', 'pending')`;
}

async function created(server: ApiServer, userId: string, name: string): Promise<string> {
  const result = await server.app.categories.create(userId, { name, colour: '#1a99bf' });
  if (typeof result === 'string') throw new Error(result);
  return result.id;
}

async function assigned(server: ApiServer, userId: string, ids: readonly (string | undefined)[], categoryId: string): Promise<void> {
  expect(
    await server.app.categories.assign(
      userId,
      ids.map((id) => id ?? ''),
      categoryId,
    ),
  ).toBe('done');
}

async function seedSpending(server: ApiServer): Promise<Seeded> {
  const { app, sql } = server;
  const alice = await seedReader(app, sql, 'alice');
  const bob = await seedReader(app, sql, 'bob');
  const main = await seedAccount(sql, alice, 'alice-main');
  const booked = await seedBookings(sql, main, [
    { bookingDate: '2026-10-31', amountMinor: -999n },
    { bookingDate: '2026-11-01', amountMinor: -5000n },
    { bookingDate: '2026-11-10', amountMinor: 1200n },
    { bookingDate: '2026-11-15', amountMinor: -3000n },
    { bookingDate: '2026-11-20', amountMinor: -700n },
    { bookingDate: '2026-11-21', amountMinor: 2000n },
    { bookingDate: '2026-12-02', amountMinor: -400n },
    { bookingDate: '2026-12-05', amountMinor: 2500n },
    { bookingDate: '2026-11-30', amountMinor: -800n },
    { bookingDate: '2026-12-31', amountMinor: 800n },
    { bookingDate: '2026-12-15', amountMinor: 300n },
    { bookingDate: '2027-01-01', amountMinor: -888n },
    { bookingDate: '2028-02-29', amountMinor: -5n },
    { bookingDate: '2028-03-01', amountMinor: -7n },
  ]);
  await sql`update bookings set currency = 'USD' where id in ${sql([booked[4] ?? '', booked[10] ?? ''])}`;
  const second = await seedAccount(sql, alice, 'alice-second');
  const others = await seedBookings(sql, second, [
    { bookingDate: '2026-12-09', amountMinor: -2000n },
    { bookingDate: '2026-11-11', amountMinor: -100n },
    { bookingDate: '2026-11-03', amountMinor: -(2n ** 53n) },
    { bookingDate: '2026-11-04', amountMinor: -1n },
  ]);
  const food = await created(server, alice.userId, 'Food');
  const salary = await created(server, alice.userId, 'Salary');
  const rent = await created(server, alice.userId, 'Rent');
  const big = await created(server, alice.userId, 'Big');
  await assigned(server, alice.userId, [booked[1], booked[2], others[0]], food);
  await assigned(server, alice.userId, [booked[3]], await transferIdOf(server, alice.userId));
  await assigned(server, alice.userId, [booked[5]], salary);
  await assigned(server, alice.userId, [booked[8], booked[9]], rent);
  await assigned(server, alice.userId, [others[2], others[3]], big);
  await sql`insert into account_access (account_id, user_id, role) values (${main}, ${bob.userId}, 'owner')`;
  await assigned(server, bob.userId, [booked[1], booked[6]], await created(server, bob.userId, 'Groceries'));
  await seedPending(sql, second, [{ position: 1, bookingDate: '2026-11-25', valueDate: null, amountMinor: -300n }]);
  await seedPending(sql, main, [
    { position: 2, bookingDate: null, valueDate: '2026-12-20', amountMinor: -150n },
    { position: 3, bookingDate: '2026-12-21', valueDate: '2027-01-03', amountMinor: 50n },
    { position: 4, bookingDate: '2027-01-02', valueDate: '2026-12-30', amountMinor: -77n },
    { position: 5, bookingDate: null, valueDate: '2026-10-31', amountMinor: -66n },
  ]);
  await seedBookings(sql, bob.held.accountId, [{ bookingDate: '2026-11-05', amountMinor: -6000n }]);
  await seedPending(sql, bob.held.accountId, [{ position: 2, bookingDate: '2026-11-05', valueDate: null, amountMinor: -60n }]);
  const viewed = await seedAccount(sql, bob, 'bob-viewed');
  await grantViewer(sql, alice.userId, { accountId: viewed });
  await seedBookings(sql, viewed, [{ bookingDate: '2026-11-06', amountMinor: -7000n }]);
  return { alice, bob, main, second, viewed, food, salary, big, rent };
}

function eur(categoryId: string | null, spentMinor: string, count: number): Total {
  return { currency: 'EUR', categoryId, spentMinor, count };
}

function income(currency: string, incomeMinor: string, count: number): Income {
  return { currency, incomeMinor, count };
}

/** The answer's transfers: by currency, then by account ID. */
function byAccount(transfers: readonly Transfer[]): Transfer[] {
  const key = ({ currency, accountId }: Transfer) => `${currency} ${accountId}`;
  return [...transfers].sort((left, right) => (key(left) < key(right) ? -1 : 1));
}

async function transferIdOf(server: ApiServer, userId: string): Promise<string> {
  const transfer = (await server.app.categories.list(userId)).find((category) => category.builtIn === 'transfer');
  if (transfer === undefined) throw new Error('no Transfer');
  return transfer.id;
}

function byCategory(totals: readonly Total[]): Total[] {
  return [...totals].sort((left, right) => ((left.categoryId ?? '') < (right.categoryId ?? '') ? -1 : 1));
}

describe.skipIf(!databaseAvailable)('spending', () => {
  // Today is 4 Dec 2026 in Berlin, the day the transaction reads list every pending entry on. The accounts hold
  // pending entries of both directions, and no answer here counts one.
  const shared = sharedServer({ clock: () => apiServerStart });
  let seeding: Promise<Seeded> | undefined;
  const seeded = (): Promise<Seeded> => {
    seeding ??= seedSpending(shared());
    return seeding;
  };

  test('the spending routes are GET routes that need a session', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => route.includes('/api/spending'));
    expect([...routes].sort()).toEqual(['GET /api/spending', 'GET /api/spending/monthly']);
    for (const path of ['/api/spending?from=2026-01-01&to=2026-01-31', '/api/spending/monthly?from=2026-01&to=2026-02']) {
      const response = await server.get(path);
      expect(`${path} ${response.status} ${await response.text()}`).toBe(`${path} 401 {"error":"signInRequired"}`);
    }
  });

  test('a period spends the net total of each own category and the outgoing total of Uncategorized per currency, leaves Transfer out and sums above 2^53 exactly', async () => {
    const server = shared();
    const { alice, main, food, salary, big } = await seeded();
    const path = '/api/spending?from=2026-11-01&to=2026-12-31';
    const text = await expectOk(server, path, alice);
    expect(text).toContain('"spentMinor":"9007199254740993"');
    const booked = [...byCategory([eur(food, '5800', 3), eur(salary, '-2000', 1), eur(big, '9007199254740993', 2)]), eur(null, '500', 2)];
    const usd = { currency: 'USD', categoryId: null, spentMinor: '700', count: 1 };
    const inflow = [income('EUR', '2500', 1), income('USD', '300', 1)];
    const transfers = [{ accountId: main, currency: 'EUR', netMinor: '-3000' }];
    expect(JSON.parse(text)).toEqual({ totals: [...booked, usd], uncategorizedIncome: inflow, transfers });
  });

  test('monthly answers every month of the range, an empty one with no totals', async () => {
    const server = shared();
    const { alice, food, salary, big, rent } = await seeded();
    const november = [
      ...byCategory([eur(food, '3800', 2), eur(salary, '-2000', 1), eur(big, '9007199254740993', 2), eur(rent, '800', 1)]),
      eur(null, '100', 1),
    ];
    const december = byCategory([eur(food, '2000', 1), eur(rent, '-800', 1)]);
    const usd = { currency: 'USD', categoryId: null, spentMinor: '700', count: 1 };
    expect(await body(server, '/api/spending/monthly?from=2026-11&to=2027-02', alice)).toEqual({
      months: [
        { month: '2026-11', totals: [...november, usd] },
        { month: '2026-12', totals: [...december, eur(null, '400', 1)] },
        { month: '2027-01', totals: [eur(null, '888', 1)] },
        { month: '2027-02', totals: [] },
      ],
    });
    expect(await body(server, '/api/spending/monthly?from=2028-02&to=2028-02', alice)).toEqual({
      months: [{ month: '2028-02', totals: [eur(null, '5', 1)] }],
    });
    expect(await body(server, '/api/spending?from=2025-03-01&to=2025-03-31', alice)).toEqual({
      totals: [],
      uncategorizedIncome: [],
      transfers: [],
    });
  });

  test('an accounts filter reads only those owned accounts', async () => {
    const server = shared();
    const { alice, main, second, food, big, rent } = await seeded();
    expect(await body(server, `/api/spending/monthly?from=2026-11&to=2026-12&accounts=${second}`, alice)).toEqual({
      months: [
        { month: '2026-11', totals: [eur(big, '9007199254740993', 2), eur(null, '100', 1)] },
        { month: '2026-12', totals: [eur(food, '2000', 1)] },
      ],
    });
    expect(await body(server, `/api/spending?from=2026-12-01&to=2026-12-31&accounts=${second},${second},${main}`, alice)).toEqual({
      totals: [...byCategory([eur(food, '2000', 1), eur(rent, '-800', 1)]), eur(null, '400', 1)],
      uncategorizedIncome: [income('EUR', '2500', 1), income('USD', '300', 1)],
      transfers: [],
    });
  });

  test('counts the bookings behind each total', async () => {
    const server = shared();
    const { app, sql } = server;
    const carol = await seedReader(app, sql, 'count-carol');
    const account = await seedAccount(sql, carol, 'count-carol-main');
    const booked = await seedBookings(sql, account, [
      { bookingDate: '2026-11-02', amountMinor: -10n },
      { bookingDate: '2026-12-03', amountMinor: 3n },
      { bookingDate: '2026-11-04', amountMinor: -5n },
      { bookingDate: '2026-12-05', amountMinor: 20n },
    ]);
    const groceries = await created(server, carol.userId, 'Groceries');
    await assigned(server, carol.userId, [booked[0], booked[1]], groceries);
    await seedPending(sql, account, [
      { position: 1, bookingDate: '2026-11-20', valueDate: null, amountMinor: -4n },
      { position: 2, bookingDate: null, valueDate: '2026-12-21', amountMinor: -6n },
      { position: 3, bookingDate: '2026-12-22', valueDate: null, amountMinor: 9n },
    ]);
    const path = '/api/spending?from=2026-11-01&to=2026-12-31';
    expect(await body(server, path, carol)).toEqual({
      totals: [eur(groceries, '7', 2), eur(null, '5', 1)],
      uncategorizedIncome: [income('EUR', '20', 1)],
      transfers: [],
    });
    expect(await body(server, '/api/spending/monthly?from=2026-11&to=2026-12', carol)).toEqual({
      months: [
        { month: '2026-11', totals: [eur(groceries, '10', 1), eur(null, '5', 1)] },
        { month: '2026-12', totals: [eur(groceries, '-3', 1)] },
      ],
    });
  });

  test('sums the uncategorised inflow per currency apart from the spending, without categorised, Transfer or zero-amount entries', async () => {
    const server = shared();
    const { app, sql } = server;
    const dave = await seedReader(app, sql, 'income-dave');
    const account = await seedAccount(sql, dave, 'income-dave-main');
    const booked = await seedBookings(sql, account, [
      { bookingDate: '2026-12-01', amountMinor: 2500n },
      { bookingDate: '2026-12-02', amountMinor: 500n },
      { bookingDate: '2026-12-02', amountMinor: -700n },
      { bookingDate: '2026-12-03', amountMinor: 4000n },
      { bookingDate: '2026-12-03', amountMinor: 9000n },
      { bookingDate: '2026-12-03', amountMinor: 0n },
      { bookingDate: '2026-12-03', amountMinor: 100n },
      { bookingDate: '2026-10-15', amountMinor: -50n },
    ]);
    await sql`update bookings set currency = 'CHF' where id = ${booked[6] ?? ''}`;
    const salary = await created(server, dave.userId, 'Salary');
    await assigned(server, dave.userId, [booked[3]], salary);
    await assigned(server, dave.userId, [booked[4]], await transferIdOf(server, dave.userId));
    await seedPending(sql, account, [
      { position: 1, bookingDate: '2026-12-02', valueDate: null, amountMinor: 40n },
      { position: 2, bookingDate: '2026-12-02', valueDate: null, amountMinor: -6n },
      { position: 3, bookingDate: '2026-12-02', valueDate: null, amountMinor: 0n },
    ]);
    const path = '/api/spending?from=2026-12-01&to=2026-12-31';
    const totals = [...byCategory([eur(salary, '-4000', 1)]), eur(null, '700', 1)];
    const inflow = [income('CHF', '100', 1), income('EUR', '3000', 2)];
    expect(await body(server, path, dave)).toEqual({
      totals,
      uncategorizedIncome: inflow,
      transfers: [{ accountId: account, currency: 'EUR', netMinor: '9000' }],
    });
    expect(await body(server, '/api/spending?from=2026-10-01&to=2026-11-30', dave)).toEqual({
      totals: [eur(null, '50', 1)],
      uncategorizedIncome: [],
      transfers: [],
    });
  });

  test('sums the Transfer bookings of each owned account per currency, whatever accounts narrows the totals', async () => {
    const server = shared();
    const { app, sql } = server;
    const erin = await seedReader(app, sql, 'transfer-erin');
    const frank = await seedReader(app, sql, 'transfer-frank');
    const giro = await seedAccount(sql, erin, 'transfer-giro');
    const rainy = await seedAccount(sql, erin, 'transfer-rainy');
    const even = await seedAccount(sql, erin, 'transfer-even');
    const viewed = await seedAccount(sql, frank, 'transfer-viewed');
    await grantViewer(sql, erin.userId, { accountId: viewed });
    const big = 2n ** 53n;
    const onGiro = await seedBookings(sql, giro, [
      { bookingDate: '2026-11-02', amountMinor: big },
      { bookingDate: '2026-11-03', amountMinor: 1n },
      { bookingDate: '2026-11-04', amountMinor: -700n },
      { bookingDate: '2026-11-05', amountMinor: 250n },
      { bookingDate: '2026-10-31', amountMinor: 40n },
      { bookingDate: '2026-11-06', amountMinor: -900n },
    ]);
    await sql`update bookings set currency = 'USD' where id = ${onGiro[3] ?? ''}`;
    const onRainy = await seedBookings(sql, rainy, [
      { bookingDate: '2026-11-02', amountMinor: -big },
      { bookingDate: '2026-11-30', amountMinor: 600n },
      { bookingDate: '2026-12-01', amountMinor: -5n },
    ]);
    const onEven = await seedBookings(sql, even, [
      { bookingDate: '2026-11-07', amountMinor: 80n },
      { bookingDate: '2026-11-08', amountMinor: -80n },
      // The other side of Giro's 900, still without a category.
      { bookingDate: '2026-11-06', amountMinor: 900n },
    ]);
    const transferId = await transferIdOf(server, erin.userId);
    await assigned(server, erin.userId, [...onGiro, ...onRainy, ...onEven.slice(0, 2)], transferId);
    const onViewed = await seedBookings(sql, viewed, [{ bookingDate: '2026-11-09', amountMinor: -333n }]);
    await assigned(server, frank.userId, onViewed, await transferIdOf(server, frank.userId));

    // An assignment left over from a time when Erin owned the account.
    await sql`insert into booking_categories (booking_id, user_id, category_id) values (${onViewed[0] ?? ''}, ${erin.userId}, ${transferId})`;

    const transfers = byAccount([
      { accountId: giro, currency: 'EUR', netMinor: (big + 1n - 700n - 900n).toString() },
      { accountId: rainy, currency: 'EUR', netMinor: (600n - big).toString() },
      { accountId: giro, currency: 'USD', netMinor: '250' },
    ]);
    const path = '/api/spending?from=2026-11-01&to=2026-11-30';
    expect(await body(server, path, erin)).toEqual({ totals: [], uncategorizedIncome: [income('EUR', '900', 1)], transfers });
    expect(await body(server, `${path}&accounts=${giro}`, erin)).toEqual({ totals: [], uncategorizedIncome: [], transfers });
    expect(await body(server, path, frank)).toMatchObject({ transfers: [{ accountId: viewed, currency: 'EUR', netMinor: '-333' }] });
    expect(await body(server, '/api/spending/monthly?from=2026-11&to=2026-11', erin)).toEqual({
      months: [{ month: '2026-11', totals: [] }],
    });
  });

  test('the longest period and the longest month range are accepted', async () => {
    const server = shared();
    const { alice } = await seeded();
    expect(await body(server, '/api/spending?from=2026-01-01&to=2027-01-01', alice)).toMatchObject({ totals: expect.any(Array) });
    const monthly = (await body(server, '/api/spending/monthly?from=2025-01&to=2027-12', alice)) as { months: unknown[] };
    expect(monthly.months.length).toBe(36);
  });

  test('refuses invalid query values with invalidRequest', async () => {
    const server = shared();
    const { alice, main } = await seeded();
    for (const query of [
      '',
      'from=2026-01-01',
      'to=2026-01-31',
      'from=2026-02-01&to=2026-01-31',
      'from=2026-01-01&to=2027-01-02',
      'from=2026-02-30&to=2026-03-01',
      'from=2026-01&to=2026-02',
      'from=2026-01-01&to=2026-01-31&accounts=',
      'from=2026-01-01&to=2026-01-31&accounts=not-a-guid',
      `from=2026-01-01&to=2026-01-31&accounts=${main},`,
    ])
      await expectFailure(server, `/api/spending?${query}`, alice, 400, 'invalidRequest');
    for (const query of [
      '',
      'from=2026-01',
      'to=2026-02',
      'from=2026-03&to=2026-02',
      'from=2025-01&to=2028-01',
      'from=2026-13&to=2027-01',
      'from=2026-01&to=2026-13',
      'from=2026-1&to=2026-02',
      'from=2026-01-01&to=2026-01-31',
      'from=2026-01&to=2026-02&accounts=',
    ])
      await expectFailure(server, `/api/spending/monthly?${query}`, alice, 400, 'invalidRequest');
  });

  test("another user's account and a viewed account answer the same notFound as a missing one, alone or beside an owned one", async () => {
    const server = shared();
    const { alice, bob, main, viewed } = await seeded();
    for (const id of [bob.held.accountId, viewed, '00000000-0000-4000-8000-000000000000']) {
      await expectFailure(server, `/api/spending?from=2026-11-01&to=2026-11-30&accounts=${id}`, alice, 404, 'notFound');
      await expectFailure(server, `/api/spending?from=2026-11-01&to=2026-11-30&accounts=${main},${id}`, alice, 404, 'notFound');
      await expectFailure(server, `/api/spending/monthly?from=2026-11&to=2026-12&accounts=${main},${id}`, alice, 404, 'notFound');
    }
  });
});
