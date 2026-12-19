import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ZodType } from 'zod';
import { newSessionToken } from '../../src/auth/session-token';
import { stateDigest } from '../../src/banking/state-values';
import { daysOfMonth, monthRange } from '../../src/dates/calendar-month';
import { daysResponse, forecastResponse, upcomingResponse } from '../../src/http/forecast-schemas';
import type { ApiServer } from '../fixtures/api-server';
import {
  expectRefusal,
  type Member,
  okJson,
  seedBankAccount,
  seedBankDepot,
  seedDepotStatement,
  seedLogin,
} from '../fixtures/net-worth-data';
import { grantViewer } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const now = new Date('2026-12-17T10:00:00.000Z');
const through = '2026-12-16';
const unknownId = '00000000-0000-4000-8000-000000000000';
const notEnough = (completeMonths: number) => ({ status: 'notEnoughHistory', completeMonths, requiredMonths: 2 });

interface Booked {
  readonly day: string;
  readonly amountMinor: bigint;
  readonly name: string;
  readonly transfer?: boolean;
}

interface Household {
  readonly member: Member;
  readonly loginId: string;
  readonly checking: string;
  readonly savings: string;
}

interface EntryJson {
  readonly day: string;
  readonly kind: string;
  readonly name: string;
  readonly amountMinor: string;
  readonly accountId: string | null;
  readonly sourceId: string;
}

interface MonthJson {
  readonly month: string;
  readonly current: boolean;
  readonly changeMinor: string;
  readonly investmentGrowthMinor: string;
  readonly cashStartMinor: string;
  readonly cashEndMinor: string;
  readonly cashByDayMinor: readonly string[];
  readonly cashLow: { readonly day: string; readonly amountMinor: string };
}

interface ForecastJson {
  readonly status: string;
  readonly start: { readonly netWorthMinor: string; readonly cashMinor: string; readonly investmentsMinor: string };
  readonly months: readonly MonthJson[];
  readonly recurring: readonly {
    readonly id: string;
    readonly accountId: string;
    readonly kind: string;
    readonly name: string;
    readonly amountMinor: string;
    readonly dayOfMonth: number;
    readonly cash: boolean;
  }[];
  readonly [key: string]: unknown;
}

interface DaysJson {
  readonly status: string;
  readonly days: readonly { readonly day: string; readonly cashMinor: string | null; readonly entries: readonly EntryJson[] }[];
  readonly lowest: { readonly day: string; readonly amountMinor: string } | null;
  readonly [key: string]: unknown;
}

interface UpcomingJson {
  readonly status: string;
  readonly entries: readonly EntryJson[];
  readonly nextIncome: EntryJson | null;
  readonly [key: string]: unknown;
}

async function person(server: ApiServer, username: string): Promise<Member> {
  const user = await server.app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, now);
  if (user === 'usernameTaken') throw new Error('taken');
  const { token, hash } = newSessionToken();
  await server.app.sessions.create(user.id, hash, now);
  return { userId: user.id, cookie: `fylgja_session=${token}` };
}

/** A complete bank read from `from` through `upTo` (by default yesterday), with the current balance and the sync state's `through`. */
async function seedCovered(sql: SQL, accountId: string, from: string, currentMinor: bigint, upTo = through): Promise<void> {
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
    values (${accountId}, '2026-12-16T18:00:00Z', '2026-12-16T18:00:00Z', ${from}, ${upTo}, 'complete', null, 0) returning id`;
  await sql`
    insert into closing_balances (account_id, sync_run_id, day, amount_minor, currency)
    values (${accountId}, ${run?.id}, ${upTo}, ${currentMinor.toString()}, 'EUR')`;
  await sql`
    insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
    values (${accountId}, 'booked', ${currentMinor.toString()}, 'EUR', '2026-12-16T18:00:00Z', ${run?.id})`;
  await sql`
    insert into sync_state (account_id, window_from, window_to, through, updated_at)
    values (${accountId}, ${from}, ${upTo}, ${upTo}, now())`;
}

function monthly(months: readonly string[], day: number, amountMinor: bigint, name: string, transfer = false): Booked[] {
  return months.map((month) => ({ day: `${month}-${String(day).padStart(2, '0')}`, amountMinor, name, transfer }));
}

async function seedBooked(server: ApiServer, userId: string, accountId: string, rows: readonly Booked[]): Promise<void> {
  const { sql } = server;
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
    values (${accountId}, '2026-12-16T18:00:00Z', '2026-12-16T18:00:00Z', ${through}, ${through}, 'complete', null, 0) returning id`;
  const transfers: string[] = [];
  for (const [index, row] of rows.entries()) {
    const id = stateDigest(['forecast-booking', accountId, index]);
    if (row.transfer) transfers.push(id);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, counterparty,
        match_key, occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${id}, ${accountId}, ${row.day}, ${row.day}, ${row.amountMinor.toString()}, 'EUR', 'booked', ${`Booking ${index}`},
        ${row.name}, ${stateDigest(['match', accountId, index])}, 1, ${stateDigest(['text', index])}, null, ${run?.id}, ${run?.id}, now())`;
  }
  if (transfers.length === 0) return;
  const transfer = (await server.app.categories.list(userId)).find((category) => category.builtIn === 'transfer');
  if (transfer === undefined) throw new Error('no Transfer');
  expect(await server.app.categories.assign(userId, transfers, transfer.id)).toBe('done');
}

const fourMonths = ['2026-09', '2026-10', '2026-11', '2026-12'];
const threeMonths = ['2026-09', '2026-10', '2026-11'];

/** Checking covered from September (three history months), savings tracked in November with an earlier gift that must not count. */
async function seedHousehold(server: ApiServer, name: string): Promise<Household> {
  const { sql } = server;
  const member = await person(server, name);
  const loginId = await seedLogin(sql, member.userId, `${name}-login`);
  const checking = await seedBankAccount(sql, member.userId, { loginId, key: `${name}-checking`, kind: 'checking' });
  const savings = await seedBankAccount(sql, member.userId, { loginId, key: `${name}-savings`, kind: 'savings' });
  await seedCovered(sql, checking, '2026-09-01', 800_000n);
  await seedCovered(sql, savings, '2026-11-01', 2_000_000n);
  await seedBooked(server, member.userId, checking, [
    ...monthly(fourMonths, 10, 300_000n, 'Employer'),
    ...monthly(fourMonths, 3, -100_000n, 'Landlord'),
    ...monthly(threeMonths, 20, -50_000n, 'To savings', true),
    { day: '2026-09-15', amountMinor: -30_000n, name: 'Shop A' },
    { day: '2026-10-16', amountMinor: -45_000n, name: 'Shop B' },
    { day: '2026-11-17', amountMinor: -60_000n, name: 'Shop C' },
  ]);
  await seedBooked(server, member.userId, savings, [
    ...monthly(threeMonths, 20, 50_000n, 'From checking', true),
    { day: '2026-10-25', amountMinor: 99_900n, name: 'Gift' },
    { day: '2026-11-30', amountMinor: 1_500n, name: 'Interest' },
  ]);
  return { member, loginId, checking, savings };
}

/** Checking covered from October (two history months) with a monthly transfer to a depot whose newest occurrence is uncategorised. */
async function seedDepotSaver(server: ApiServer, name: string): Promise<Household & { readonly depot: string }> {
  const { sql } = server;
  const member = await person(server, name);
  const loginId = await seedLogin(sql, member.userId, `${name}-login`);
  const checking = await seedBankAccount(sql, member.userId, { loginId, key: `${name}-checking`, kind: 'checking' });
  await seedCovered(sql, checking, '2026-10-01', 500_000n);
  await seedBooked(server, member.userId, checking, [
    { day: '2026-09-20', amountMinor: -31_000n, name: 'Depot', transfer: true },
    { day: '2026-10-20', amountMinor: -31_000n, name: 'Depot', transfer: true },
    { day: '2026-11-20', amountMinor: -31_000n, name: 'Depot' },
  ]);
  const depot = await seedBankDepot(sql, member.userId, { loginId, key: `${name}-depot` });
  await seedDepotStatement(sql, depot, through, 1_000_000n);
  return { member, loginId, checking, savings: '', depot };
}

async function answer<T>(server: ApiServer, path: string, cookie: string, schema: ZodType): Promise<T> {
  const json = await okJson<T>(server, path, cookie);
  expect(schema.safeParse(json).success).toBe(true);
  return json;
}

/** A month's daily cash list: its length, its last value and its lowest value. */
function dailyCash({ month, cashByDayMinor }: MonthJson) {
  const values = cashByDayMinor.map(BigInt);
  const lowest = values.reduce<bigint | undefined>((low, value) => (low === undefined || value < low ? value : low), undefined);
  return { month, days: values.length, last: cashByDayMinor.at(-1), lowest: lowest?.toString() };
}

function forecastOf(server: ApiServer, cookie: string, query = ''): Promise<ForecastJson> {
  return answer(server, `/api/forecast${query}`, cookie, forecastResponse);
}

function daysOf(server: ApiServer, cookie: string, query = ''): Promise<DaysJson> {
  return answer(server, `/api/forecast/days${query}`, cookie, daysResponse);
}

function upcomingOf(server: ApiServer, cookie: string, query = ''): Promise<UpcomingJson> {
  return answer(server, `/api/forecast/upcoming${query}`, cookie, upcomingResponse);
}

describe.skipIf(!databaseAvailable)('forecast reads', () => {
  const shared = sharedServer({ clock: () => now });

  test('one complete month answers notEnoughHistory on all three routes', async () => {
    const server = shared();
    const nina = await person(server, 'n-nina');
    const loginId = await seedLogin(server.sql, nina.userId, 'n-nina-login');
    const checking = await seedBankAccount(server.sql, nina.userId, { loginId, key: 'n-checking', kind: 'checking' });
    await seedCovered(server.sql, checking, '2026-10-05', 100_000n);
    expect(await answer(server, '/api/forecast', nina.cookie, forecastResponse)).toEqual(notEnough(1));
    expect(await answer(server, '/api/forecast/days', nina.cookie, daysResponse)).toEqual(notEnough(1));
    expect(await answer(server, '/api/forecast/upcoming', nina.cookie, upcomingResponse)).toEqual(notEnough(1));
    const empty = await person(server, 'n-empty');
    expect(await answer(server, '/api/forecast', empty.cookie, forecastResponse)).toEqual(notEnough(0));
  });

  test('a ready forecast leaves transfers and a later-tracked account’s earlier flows out of income and spending, and moves cash by them', async () => {
    const server = shared();
    const { member, checking, savings } = await seedHousehold(server, 'h-alice');
    const json = await forecastOf(server, member.cookie, '?months=3');
    expect(json).toMatchObject({
      status: 'ready',
      currency: 'EUR',
      today: '2026-12-17',
      start: { netWorthMinor: '2800000', cashMinor: '800000', investmentsMinor: '0' },
      missing: [],
      bases: [
        { basis: 'lastMonth', available: true, incomeMinor: '301500', spendingMinor: '160000' },
        { basis: '3m', available: true, incomeMinor: '300500', spendingMinor: '145000' },
        { basis: '12m', available: false, incomeMinor: null, spendingMinor: null },
      ],
      basis: '3m',
      assumptions: { spendingBasis: '3m', monthlyIncomeMinor: null, investmentReturn: '0', cashWarningMinor: null },
      incomeMinor: '300500',
      spendingMinor: '145000',
      savedMinor: '155500',
      plannedEvents: [],
      summary: { savedPerMonthMinor: '155500' },
    });
    expect(json.months.map(({ month, current }) => `${month} ${current}`)).toEqual([
      '2026-12 true',
      '2027-01 false',
      '2027-02 false',
      '2027-03 false',
    ]);
    const january = json.months[1];
    expect(january?.changeMinor).toBe('155500');
    expect(BigInt(january?.cashEndMinor ?? '0') - BigInt(january?.cashStartMinor ?? '0')).toBe(105_000n);
    expect(json.months.slice(0, 2).map(dailyCash)).toEqual([
      { month: '2026-12', days: 14, last: json.months[0]?.cashEndMinor, lowest: json.months[0]?.cashLow.amountMinor },
      { month: '2027-01', days: 31, last: january?.cashEndMinor, lowest: january?.cashLow.amountMinor },
    ]);
    expect(
      json.recurring
        .map(
          ({ accountId, kind, name }) =>
            `${accountId === checking ? 'checking' : accountId === savings ? 'savings' : accountId} ${kind} ${name}`,
        )
        .sort(),
    ).toEqual(['checking income Employer', 'checking payment Landlord', 'checking transfer To savings', 'savings transfer From checking']);
    expect(json.recurring).toContainEqual({
      id: expect.any(String),
      accountId: checking,
      kind: 'transfer',
      name: 'To savings',
      amountMinor: '-50000',
      dayOfMonth: 20,
      cash: true,
    });
    const again = await server.get('/api/forecast?months=3', member.cookie);
    expect(await again.text()).toBe(JSON.stringify(json));
  });

  test('a co-owner counts the shared account’s history with their own categories', async () => {
    const server = shared();
    const { checking } = await seedHousehold(server, 'c-alice');
    const bob = await person(server, 'c-bob');
    await server.sql`insert into account_access (account_id, user_id, role) values (${checking}, ${bob.userId}, 'owner')`;
    const json = await forecastOf(server, bob.cookie);
    expect(json).toMatchObject({
      status: 'ready',
      start: { cashMinor: '800000' },
      bases: [
        { basis: 'lastMonth', incomeMinor: '300000', spendingMinor: '210000' },
        { basis: '3m', incomeMinor: '300000', spendingMinor: '195000' },
        { basis: '12m', available: false },
      ],
    });
  });

  test('an account synced last in September keeps the sums of its twelve history months before the 13 months', async () => {
    const server = shared();
    const sam = await person(server, 's-sam');
    const loginId = await seedLogin(server.sql, sam.userId, 's-sam-login');
    const checking = await seedBankAccount(server.sql, sam.userId, { loginId, key: 's-checking', kind: 'checking' });
    await seedCovered(server.sql, checking, '2025-06-01', 400_000n, '2026-09-30');
    const months = monthRange('2025-10', '2026-09');
    await seedBooked(server, sam.userId, checking, [
      ...monthly(months, 10, 300_000n, 'Employer'),
      ...monthly(months, 3, -100_000n, 'Landlord'),
    ]);
    const json = await forecastOf(server, sam.cookie, '?months=1');
    expect(json).toMatchObject({
      status: 'ready',
      bases: [
        { basis: 'lastMonth', available: true, incomeMinor: '300000', spendingMinor: '100000' },
        { basis: '3m', available: true, incomeMinor: '300000', spendingMinor: '100000' },
        { basis: '12m', available: true, incomeMinor: '300000', spendingMinor: '100000' },
      ],
    });
  });

  test('a recurring transfer with an uncategorised newest occurrence stays a transfer and does not lower net worth', async () => {
    const server = shared();
    const { member, checking } = await seedDepotSaver(server, 't-dora');
    const json = await forecastOf(server, member.cookie, '?months=1');
    expect(json.recurring).toEqual([
      { id: expect.any(String), accountId: checking, kind: 'transfer', name: 'Depot', amountMinor: '-31000', dayOfMonth: 20, cash: true },
    ]);
    expect(json).toMatchObject({ savedMinor: '-31000', start: { netWorthMinor: '1500000', cashMinor: '500000' } });
    expect(json.months.map(({ changeMinor }) => changeMinor)).toEqual(['-14000', '-31000']);
  });

  test('days of the current month are null through today, carry entries only after it, and name the earliest lowest day', async () => {
    const server = shared();
    const { member, checking } = await seedDepotSaver(server, 'd-dora');
    const json = await daysOf(server, member.cookie);
    const transfer = {
      day: '2026-12-20',
      kind: 'transfer',
      name: 'Depot',
      amountMinor: '-31000',
      accountId: checking,
      sourceId: expect.any(String),
    };
    expect(json).toEqual({
      status: 'ready',
      currency: 'EUR',
      month: '2026-12',
      days: daysOfMonth('2026-12').map((day) => ({
        day,
        cashMinor: day <= '2026-12-17' ? null : day < '2026-12-20' ? '500000' : '469000',
        entries: day === '2026-12-20' ? [transfer] : [],
      })),
      lowest: { day: '2026-12-20', amountMinor: '469000' },
    });
    expect((await daysOf(server, member.cookie, '?month=2029-12')).days).toHaveLength(31);
    for (const month of ['2030-01', '2026-11', '2026-13'])
      await expectRefusal(server, `/api/forecast/days?month=${month}`, member.cookie, 400, 'invalidRequest');
  });

  test('upcoming lists the next entries on the cash accounts and planned events, and the next income beyond the limit', async () => {
    const server = shared();
    const { member, checking } = await seedHousehold(server, 'u-uma');
    const event = { name: 'Tax refund', day: '2026-12-28', amountMinor: '20000', currency: 'EUR', repeat: 'once' };
    expect((await server.send('POST', '/api/forecast/events', event, member.cookie)).status).toBe(201);
    const json = await upcomingOf(server, member.cookie, '?limit=2');
    expect(json).toEqual({
      status: 'ready',
      currency: 'EUR',
      entries: [
        {
          day: '2026-12-20',
          kind: 'transfer',
          name: 'To savings',
          amountMinor: '-50000',
          accountId: checking,
          sourceId: expect.any(String),
        },
        { day: '2026-12-28', kind: 'planned', name: 'Tax refund', amountMinor: '20000', accountId: null, sourceId: expect.any(String) },
      ],
      nextIncome: {
        day: '2027-01-10',
        kind: 'income',
        name: 'Employer',
        amountMinor: '300000',
        accountId: checking,
        sourceId: expect.any(String),
      },
    });
    expect((await upcomingOf(server, member.cookie)).entries).toHaveLength(5);
    for (const limit of ['0', '21', 'x'])
      await expectRefusal(server, `/api/forecast/upcoming?limit=${limit}`, member.cookie, 400, 'invalidRequest');
  });

  test('investments=false leaves the depot out of the start and gives no growth', async () => {
    const server = shared();
    const { member } = await seedDepotSaver(server, 'i-erin');
    const assumptions = { spendingBasis: '3m', monthlyIncomeMinor: null, investmentReturn: '6', cashWarningMinor: null };
    expect((await server.send('PUT', '/api/forecast/assumptions', assumptions, member.cookie)).status).toBe(200);
    const counted = await forecastOf(server, member.cookie, '?months=2');
    expect(counted.start).toEqual({ netWorthMinor: '1500000', cashMinor: '500000', investmentsMinor: '1000000' });
    expect(counted.months.map(({ investmentGrowthMinor }) => investmentGrowthMinor)).toEqual(['0', '5000', '10025']);
    const left = await forecastOf(server, member.cookie, '?months=2&investments=false');
    expect(left.start).toEqual({ netWorthMinor: '500000', cashMinor: '500000', investmentsMinor: '0' });
    expect(left.months.map(({ investmentGrowthMinor }) => investmentGrowthMinor)).toEqual(['0', '0', '0']);
  });

  test('a viewer or detached cash account answers invalidRequest, an unreadable one notFound, and ids are taken in any case', async () => {
    const server = shared();
    const { sql } = server;
    const { member, loginId, checking, savings } = await seedHousehold(server, 'r-alice');
    const carol = await person(server, 'r-carol');
    await grantViewer(sql, carol.userId, { accountId: checking });
    const detached = await seedBankAccount(sql, member.userId, { loginId: null, key: 'r-detached', kind: 'checking' });
    const dollars = await seedBankAccount(sql, member.userId, { loginId, key: 'r-dollars', kind: 'checking', currency: 'USD' });
    for (const path of ['/api/forecast', '/api/forecast/days', '/api/forecast/upcoming']) {
      await expectRefusal(server, `${path}?accounts=${checking}`, carol.cookie, 400, 'invalidRequest');
      await expectRefusal(server, `${path}?accounts=${detached}`, member.cookie, 400, 'invalidRequest');
      await expectRefusal(server, `${path}?accounts=${checking},${dollars}`, member.cookie, 400, 'invalidRequest');
      await expectRefusal(server, `${path}?accounts=${checking},${unknownId}`, member.cookie, 404, 'notFound');
      await expectRefusal(server, `${path}?accounts=${savings}`, carol.cookie, 404, 'notFound');
    }
    await expectRefusal(server, '/api/forecast', member.cookie, 400, 'invalidRequest');
    await sql`update accounts set kind = 'savings' where id = ${dollars}`;
    const lower = await forecastOf(server, member.cookie, `?accounts=${checking}`);
    // Only items in the forecast currency without an amount are missing: the detached euro account, not the dollar one.
    expect(lower.missing).toEqual([detached]);
    expect(await forecastOf(server, member.cookie, `?accounts=${checking.toUpperCase()}`)).toEqual(lower);
    expect(await forecastOf(server, member.cookie)).toEqual(lower);
    for (const query of ['months=0', 'months=37', 'investments=maybe'])
      await expectRefusal(server, `/api/forecast?${query}`, member.cookie, 400, 'invalidRequest');
  });
});
