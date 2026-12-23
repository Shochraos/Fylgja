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
  readonly name: string | null;
  readonly transfer?: boolean;
  /** EUR when left out. */
  readonly currency?: string;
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
  readonly firstMonth: string;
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

interface DayJson {
  readonly day: string;
  readonly booked: boolean;
  readonly cashMinor: string | null;
  readonly entries: readonly EntryJson[];
}

interface DaysJson {
  readonly status: string;
  readonly startMinor: string | null;
  readonly days: readonly DayJson[];
  readonly lowest: { readonly day: string; readonly amountMinor: string } | null;
  readonly [key: string]: unknown;
}

interface UpcomingJson {
  readonly status: string;
  readonly entries: readonly EntryJson[];
  readonly nextIncome: EntryJson | null;
  readonly [key: string]: unknown;
}

async function person(server: ApiServer, username: string, at = now): Promise<Member> {
  const user = await server.app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, at);
  if (user === 'usernameTaken') throw new Error('taken');
  const { token, hash } = newSessionToken();
  await server.app.sessions.create(user.id, hash, at);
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
      values (${id}, ${accountId}, ${row.day}, ${row.day}, ${row.amountMinor.toString()}, ${row.currency ?? 'EUR'}, 'booked', ${`Booking ${index}`},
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

/** What `GET /api/cash-balance` answers for the accounts on each day of the month. */
async function cashBalanceDays(server: ApiServer, cookie: string, accounts: string, month: string): Promise<Record<string, string | null>> {
  const json = await okJson<{ days: { day: string; amountMinor: string | null }[] }>(
    server,
    `/api/cash-balance?accounts=${accounts}&month=${month}`,
    cookie,
  );
  return Object.fromEntries(json.days.map(({ day, amountMinor }) => [day, amountMinor]));
}

function cashByDay(json: DaysJson): Record<string, string | null> {
  return Object.fromEntries(json.days.map(({ day, cashMinor }) => [day, cashMinor]));
}

/** The month's entries as `<day of the month> <kind> <name>`. */
function listedEntries(json: DaysJson): string[] {
  return json.days.flatMap(({ entries }) => entries.map(({ day, kind, name }) => `${day.slice(8)} ${kind} ${name}`));
}

/** The earliest day with the lowest known cash. */
function lowestKnown(days: readonly DayJson[]): DaysJson['lowest'] {
  let lowest: { day: string; amountMinor: string } | null = null;
  for (const { day, cashMinor } of days)
    if (cashMinor !== null && (lowest === null || BigInt(cashMinor) < BigInt(lowest.amountMinor))) lowest = { day, amountMinor: cashMinor };
  return lowest;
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
    for (const query of ['', '?month=2026-01', '?month=2027-03'])
      expect(await answer(server, `/api/forecast/days${query}`, nina.cookie, daysResponse)).toEqual(notEnough(1));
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
      assumptions: { spendingBasis: 'automatic', monthlyIncomeMinor: null, investmentReturn: '0', cashWarningMinor: null },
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

  test('an account synced last in September keeps the sums of its twelve history months before the 13 months, and automatic averages them all', async () => {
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
      basis: '12m',
    });
    const assumptions = { spendingBasis: '3m', monthlyIncomeMinor: null, investmentReturn: '0', cashWarningMinor: null };
    expect((await server.send('PUT', '/api/forecast/assumptions', assumptions, sam.cookie)).status).toBe(200);
    expect(await forecastOf(server, sam.cookie, '?months=1')).toMatchObject({ basis: '3m', assumptions });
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

  test('days of the current month carry the booked balance through today and the projection after it, and name the earliest lowest day after today', async () => {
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
      startMinor: '500000',
      days: daysOfMonth('2026-12').map((day) => ({
        day,
        booked: day <= '2026-12-17',
        cashMinor: day < '2026-12-20' ? '500000' : '469000',
        entries: day === '2026-12-20' ? [transfer] : [],
      })),
      lowest: { day: '2026-12-20', amountMinor: '469000' },
    });
    expect((await daysOf(server, member.cookie, '?month=2029-12')).days).toHaveLength(31);
    for (const month of ['2030-01', '2026-09', '2026-13'])
      await expectRefusal(server, `/api/forecast/days?month=${month}`, member.cookie, 400, 'invalidRequest');
  });

  test('booked days list each booking of the cash accounts by kind with the planned events, and their balances match the cash balance', async () => {
    const server = shared();
    const { sql } = server;
    const paula = await person(server, 'b-paula');
    const loginId = await seedLogin(sql, paula.userId, 'b-paula-login');
    const checking = await seedBankAccount(sql, paula.userId, { loginId, key: 'b-checking', kind: 'checking' });
    const second = await seedBankAccount(sql, paula.userId, { loginId, key: 'b-second', kind: 'checking' });
    const savings = await seedBankAccount(sql, paula.userId, { loginId, key: 'b-savings', kind: 'savings' });
    await seedCovered(sql, checking, '2026-09-15', 700_000n, '2026-12-14');
    await seedCovered(sql, second, '2026-09-20', 90_000n);
    await seedCovered(sql, savings, '2026-09-20', 400_000n);
    const months = ['2026-10', '2026-11', '2026-12'];
    await seedBooked(server, paula.userId, checking, [
      ...monthly(months, 3, 300_000n, 'Employer'),
      ...monthly(months, 3, -100_000n, 'Landlord'),
      // Only the oldest occurrence is in the Transfer category.
      { day: '2026-10-03', amountMinor: -50_000n, name: 'To savings', transfer: true },
      ...monthly(['2026-11', '2026-12'], 3, -50_000n, 'To savings'),
      { day: '2026-12-03', amountMinor: -4_500n, name: 'Shop' },
      { day: '2026-12-09', amountMinor: -1_200n, name: null },
    ]);
    await seedBooked(server, paula.userId, second, [{ day: '2026-12-03', amountMinor: -700n, name: 'Bakery' }]);
    await seedBooked(server, paula.userId, savings, [{ day: '2026-12-03', amountMinor: 50_000n, name: 'From checking' }]);
    for (const event of [
      { name: 'Insurance', day: '2024-12-03', amountMinor: '-30000', currency: 'EUR', repeat: 'yearly' },
      { name: 'Concert', day: '2026-12-17', amountMinor: '-8000', currency: 'EUR', repeat: 'once' },
      { name: 'Dollar fee', day: '2026-12-03', amountMinor: '-100', currency: 'USD', repeat: 'once' },
    ])
      expect((await server.send('POST', '/api/forecast/events', event, paula.cookie)).status).toBe(201);
    const forecastText = async () => (await server.get('/api/forecast?months=2', paula.cookie)).text();
    const upcomingText = async () => (await server.get('/api/forecast/upcoming', paula.cookie)).text();
    const before = [await forecastText(), await upcomingText()];

    const december = await daysOf(server, paula.cookie);
    const booking = (accountId: string, index: number) => stateDigest(['forecast-booking', accountId, index]);
    const entry = { day: '2026-12-03', accountId: checking };
    expect(december.days[2]?.entries).toEqual([
      { ...entry, kind: 'income', name: 'Employer', amountMinor: '300000', sourceId: booking(checking, 2) },
      { ...entry, kind: 'payment', name: 'Landlord', amountMinor: '-100000', sourceId: booking(checking, 5) },
      { ...entry, kind: 'transfer', name: 'To savings', amountMinor: '-50000', sourceId: booking(checking, 8) },
      { ...entry, kind: 'planned', name: 'Insurance', amountMinor: '-30000', accountId: null, sourceId: expect.any(String) },
      { ...entry, kind: 'other', name: 'Bakery', amountMinor: '-700', accountId: second, sourceId: booking(second, 0) },
      { ...entry, kind: 'other', name: 'Shop', amountMinor: '-4500', sourceId: booking(checking, 9) },
    ]);
    expect(december.days.filter(({ booked }) => booked).map(({ day }) => day)).toEqual(daysOfMonth('2026-12').slice(0, 17));
    expect(december.days.slice(3, 17).flatMap(({ entries }) => entries.map(({ day, kind, name }) => `${day} ${kind} ${name}`))).toEqual([
      '2026-12-09 other Booking 10',
      '2026-12-17 planned Concert',
    ]);

    const forecast = await forecastOf(server, paula.cookie, '?months=2');
    const balances = await cashBalanceDays(server, paula.cookie, `${checking},${second}`, '2026-12');
    const cash = cashByDay(december);
    for (const day of daysOfMonth('2026-12').filter((date) => date < '2026-12-17')) expect([day, cash[day]]).toEqual([day, balances[day]]);
    // One account was last read through 14 December, so the days up to today have no balance.
    expect(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'].map((day) => cash[day])).toEqual([
      expect.any(String),
      null,
      null,
      forecast.start.cashMinor,
    ]);
    expect(forecast.start.cashMinor).toBe('790000');
    const [current, january] = forecast.months;
    expect(december.days.slice(17).map(({ cashMinor }) => cashMinor)).toEqual([...(current?.cashByDayMinor ?? [])]);
    expect(december.lowest).toEqual(current?.cashLow ?? null);
    const next = await daysOf(server, paula.cookie, '?month=2027-01');
    expect(next.days.map(({ booked, cashMinor }) => [booked, cashMinor])).toEqual(
      (january?.cashByDayMinor ?? []).map((minor) => [false, minor]),
    );
    expect(next.startMinor).toBe(january?.cashStartMinor ?? '');
    expect(next.lowest).toEqual(january?.cashLow ?? null);

    await daysOf(server, paula.cookie, '?month=2026-09');
    expect([await forecastText(), await upcomingText()]).toEqual(before);
  });

  test('earlier months reach back to the first covered one, with the balances then known and the entries recurring at that time', async () => {
    const server = shared();
    const { sql } = server;
    const rosa = await person(server, 'e-rosa');
    const loginId = await seedLogin(sql, rosa.userId, 'e-rosa-login');
    const checking = await seedBankAccount(sql, rosa.userId, { loginId, key: 'e-checking', kind: 'checking' });
    const second = await seedBankAccount(sql, rosa.userId, { loginId, key: 'e-second', kind: 'checking' });
    await seedCovered(sql, checking, '2026-07-10', 600_000n);
    await seedCovered(sql, second, '2026-08-20', 50_000n);
    await seedBooked(server, rosa.userId, checking, [
      ...monthly(['2026-08', '2026-09', '2026-10'], 5, -1_500n, 'Ended subscription'),
      ...monthly(['2026-10', '2026-11', '2026-12'], 6, -2_500n, 'New subscription'),
      ...monthly(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'], 12, -3_000n, 'Gym'),
      { day: '2026-10-14', amountMinor: -3_000n, name: 'Gym' },
      ...monthly(['2026-11', '2026-12'], 8, -900n, 'Begun last month'),
      { day: '2026-08-25', amountMinor: 40_000n, name: 'Gift' },
      // Only the newest occurrence is in the Transfer category.
      ...monthly(['2026-09', '2026-10', '2026-11'], 15, -5_000n, 'Set aside'),
      { day: '2026-12-15', amountMinor: -5_000n, name: 'Set aside', transfer: true },
      { day: '2026-08-18', amountMinor: -700n, name: 'Dollar shop', currency: 'USD' },
    ]);
    const readsOf = async (month: string) => ({
      json: await daysOf(server, rosa.cookie, `?month=${month}`),
      balances: await cashBalanceDays(server, rosa.cookie, `${checking},${second}`, month),
    });
    const [july, august, september, october, november] = [
      await readsOf('2026-07'),
      await readsOf('2026-08'),
      await readsOf('2026-09'),
      await readsOf('2026-10'),
      await readsOf('2026-11'),
    ];

    expect((await forecastOf(server, rosa.cookie)).firstMonth).toBe('2026-07');
    await expectRefusal(server, '/api/forecast/days?month=2026-06', rosa.cookie, 400, 'invalidRequest');
    for (const { json, balances } of [july, august, september, october, november]) {
      expect(cashByDay(json)).toEqual(balances);
      expect(json.days.every(({ booked }) => booked)).toBe(true);
      expect(json.lowest).toEqual(lowestKnown(json.days));
    }
    // The second account was first read on 20 August, so no sum exists before that day.
    expect(july.json).toMatchObject({ startMinor: null, lowest: null });
    expect(august.json.startMinor).toBeNull();
    expect(august.json.days.slice(17, 21).map(({ cashMinor }) => cashMinor === null)).toEqual([true, true, false, false]);
    expect(august.json.lowest).toEqual({ day: '2026-08-20', amountMinor: '654300' });
    for (const [earlier, later] of [
      [august, september],
      [september, october],
      [october, november],
    ] as const) {
      expect(later.json.startMinor).toEqual(expect.any(String));
      expect(later.json.startMinor).toBe(earlier.json.days.at(-1)?.cashMinor ?? null);
    }

    expect(listedEntries(july.json)).toEqual(['12 payment Gym']);
    expect(listedEntries(august.json)).toEqual(['05 payment Ended subscription', '12 payment Gym', '25 other Gift']);
    // The detection of today finds the whole run as a transfer, the ones before December as a payment.
    expect(listedEntries(september.json)).toEqual(['05 payment Ended subscription', '12 payment Gym', '15 transfer Set aside']);
    // Two bookings of one payee in a month are no monthly payment in that month.
    expect(listedEntries(october.json)).toEqual([
      '05 payment Ended subscription',
      '06 payment New subscription',
      '12 other Gym',
      '14 other Gym',
      '15 transfer Set aside',
    ]);
    expect(listedEntries(november.json)).toEqual([
      '06 payment New subscription',
      '08 other Begun last month',
      '12 other Gym',
      '15 transfer Set aside',
    ]);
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

describe.skipIf(!databaseAvailable)('forecast days at a month boundary', () => {
  const lastOfYear = new Date('2026-12-31T10:00:00.000Z');
  let clock = lastOfYear;
  const shared = sharedServer({ clock: () => clock });

  test('a month starts at today’s cash on the last day of the month before, and at the booked balance from the 1st on', async () => {
    const server = shared();
    const mona = await person(server, 'm-mona', lastOfYear);
    const loginId = await seedLogin(server.sql, mona.userId, 'm-mona-login');
    const checking = await seedBankAccount(server.sql, mona.userId, { loginId, key: 'm-checking', kind: 'checking' });
    await seedCovered(server.sql, checking, '2026-10-01', 200_000n, '2026-12-31');
    await seedBooked(server, mona.userId, checking, [{ day: '2026-12-31', amountMinor: -5_000n, name: 'Shop' }]);

    const december = await daysOf(server, mona.cookie);
    expect(december).toMatchObject({ month: '2026-12', startMinor: '205000', lowest: null });
    expect(december.days.at(-1)).toMatchObject({ booked: true, cashMinor: '200000', entries: [{ kind: 'other', name: 'Shop' }] });
    expect((await daysOf(server, mona.cookie, '?month=2027-01')).startMinor).toBe('200000');

    clock = new Date('2027-01-01T10:00:00.000Z');
    const january = await daysOf(server, mona.cookie);
    expect(january).toMatchObject({ month: '2027-01', startMinor: '200000' });
    expect(january.days.map(({ booked }) => booked)).toEqual(daysOfMonth('2027-01').map((day) => day === '2027-01-01'));
    expect((await daysOf(server, mona.cookie, '?month=2026-12')).lowest).toEqual({ day: '2026-12-31', amountMinor: '200000' });
  });
});
