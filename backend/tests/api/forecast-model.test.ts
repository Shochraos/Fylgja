import { describe, expect, test } from 'bun:test';
import { accountsKey, pathDays, type StoredBalanceForecast } from '../../src/forecast/balance-path';
import type { ApiServer } from '../fixtures/api-server';
import {
  type DayJson,
  daysOf,
  type ForecastJson,
  forecastNow,
  forecastOf,
  monthly,
  person,
  seedBooked,
  seedCovered,
  through,
} from '../fixtures/forecast-data';
import { heldBalanceModel } from '../fixtures/held-balance-model';
import { type Member, seedBankAccount, seedLogin } from '../fixtures/net-worth-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const madeAt = new Date('2026-12-16T18:00:05.000Z');
const automatic = { spendingBasis: 'automatic', monthlyIncomeMinor: null, investmentReturn: '0', cashWarningMinor: null };
const byRules = (reason: string) => ({ method: 'rules', reason });

/** A path on which day `n` lies `n` euros below the balance, between 1.50 and 0.80 euros a day below it. */
function pathFrom(lastDay: string): StoredBalanceForecast['path'] {
  const perDay = (change: bigint) => Array.from({ length: pathDays }, (_, index) => change * BigInt(index + 1));
  return { through: lastDay, low: perDay(-150n), middle: perDay(-100n), high: perDay(-80n) };
}

async function storePath(server: ApiServer, userId: string, accounts: readonly string[], lastDay = through): Promise<void> {
  const forecast: StoredBalanceForecast = {
    accountsKey: accountsKey(accounts),
    model: 'test-model@1',
    madeAt,
    historyFrom: '2025-10-17',
    path: pathFrom(lastDay),
    accuracy: { forecasts: 6, averageMissMinor: 18_000n },
  };
  expect(await server.app.balanceForecasts.store(userId, accounts, forecast)).toBe('done');
}

async function send(server: ApiServer, method: 'POST' | 'PUT', path: string, body: unknown, { cookie }: Member): Promise<void> {
  expect([200, 201]).toContain((await server.send(method, path, body, cookie)).status);
}

function assume(server: ApiServer, member: Member, change: Record<string, unknown>): Promise<void> {
  return send(server, 'PUT', '/api/forecast/assumptions', { ...automatic, ...change }, member);
}

function plan(server: ApiServer, member: Member, name: string, day: string, amountMinor: string, repeat = 'once'): Promise<void> {
  return send(server, 'POST', '/api/forecast/events', { name, day, amountMinor, currency: 'EUR', repeat }, member);
}

async function dayOf(server: ApiServer, member: Member, day: string, query = ''): Promise<DayJson> {
  const json = await daysOf(server, member.cookie, `?month=${day.slice(0, 7)}${query}`);
  const found = json.days.find((candidate) => candidate.day === day);
  if (found === undefined) throw new Error(`no ${day}`);
  return found;
}

/** The cash of a day and its range as `<low> <cash> <high>`. */
async function cashOn(server: ApiServer, member: Member, day: string, query = ''): Promise<string> {
  const { cashMinor, range } = await dayOf(server, member, day, query);
  return `${range?.lowMinor ?? '-'} ${cashMinor} ${range?.highMinor ?? '-'}`;
}

/** What the model must leave alone: everything but the cash after today. */
function withoutCash({ cash: _, months, summary, ...rest }: ForecastJson) {
  const { lowestCash: __, ...figures } = summary as Record<string, unknown>;
  return {
    ...rest,
    summary: figures,
    months: months.map(({ cashStartMinor: ___, cashEndMinor: ____, cashByDayMinor: _____, cashLow: ______, ...month }) => month),
  };
}

describe.skipIf(!databaseAvailable)('forecast with a stored balance path', () => {
  const shared = sharedServer({ clock: () => forecastNow, balanceModel: heldBalanceModel().model });

  /** One checking account with 5,000 euros on the last read day, a salary on the 15th and a rent on the 3rd. */
  async function seedSaver(
    server: ApiServer,
    name: string,
  ): Promise<{ readonly member: Member; readonly loginId: string; readonly checking: string }> {
    const member = await person(server, name);
    const loginId = await seedLogin(server.sql, member.userId, `${name}-login`);
    const checking = await seedBankAccount(server.sql, member.userId, { loginId, key: `${name}-checking`, kind: 'checking' });
    await seedCovered(server.sql, checking, '2026-09-01', 500_000n);
    await seedBooked(server, member.userId, checking, [
      ...monthly(['2026-09', '2026-10', '2026-11', '2026-12'], 15, 300_000n, 'Employer'),
      ...monthly(['2026-09', '2026-10', '2026-11', '2026-12'], 3, -100_000n, 'Landlord'),
      { day: '2026-12-12', amountMinor: -4_000n, name: 'Shop' },
    ]);
    return { member, loginId, checking };
  }

  test('the path carries the cash from the last read day for 180 days with its range, lists the monthly payments without adding them, and leaves every other figure alone', async () => {
    const server = shared();
    const { member, checking } = await seedSaver(server, 'p-anna');
    const upcoming = async () => (await server.get('/api/forecast/upcoming?limit=20', member.cookie)).text();
    await assume(server, member, { cashWarningMinor: '496000' });
    await plan(server, member, 'Trip', '2027-01-20', '-1');
    // A purchase of today that the bank already counts is not part of the path's base.
    await server.sql`update balance_snapshots set amount_minor = 480000 where account_id = ${checking}`;
    const rules = await forecastOf(server, member.cookie, '?months=2');
    expect(rules.cash).toEqual(byRules('none'));
    const [upcomingBefore, juneBefore] = [await upcoming(), (await daysOf(server, member.cookie, '?month=2027-06')).days];

    await storePath(server, member.userId, [checking]);
    const json = await forecastOf(server, member.cookie, '?months=2');
    const cash = {
      method: 'model',
      model: 'test-model@1',
      madeAt: madeAt.toISOString(),
      through,
      until: '2027-06-14',
      historyMonths: 14,
      accuracy: { forecasts: 6, averageMissMinor: '18000' },
    };
    expect(json.cash).toEqual(cash);
    expect(withoutCash({ ...json, months: json.months.map((month) => ({ ...month, belowWarning: null })) })).toEqual(
      withoutCash({ ...rules, months: rules.months.map((month) => ({ ...month, belowWarning: null })) }),
    );
    expect(await upcoming()).toBe(upcomingBefore);

    expect(await cashOn(server, member, '2026-12-18')).toBe('499700 499800 499840');
    expect(await cashOn(server, member, '2026-12-30')).toBe('497900 498600 498880');
    expect(await cashOn(server, member, '2027-06-14')).toBe('472999 481999 485599');
    expect(await dayOf(server, member, '2026-12-17')).toMatchObject({ booked: true, cashMinor: '480000', range: null });
    expect((await dayOf(server, member, '2027-01-03')).entries).toMatchObject([
      { kind: 'payment', name: 'Landlord', amountMinor: '-100000' },
    ]);
    expect(json.months.map(({ cashStartMinor, cashEndMinor, cashLow }) => ({ cashStartMinor, cashEndMinor, cashLow }))).toEqual([
      { cashStartMinor: '480000', cashEndMinor: '498500', cashLow: { day: '2026-12-31', amountMinor: '498500' } },
      { cashStartMinor: '498500', cashEndMinor: '495399', cashLow: { day: '2027-01-31', amountMinor: '495399' } },
      { cashStartMinor: '495399', cashEndMinor: '492599', cashLow: { day: '2027-02-28', amountMinor: '492599' } },
    ]);
    expect(json).toMatchObject({
      months: [{ belowWarning: false }, { belowWarning: true }, { belowWarning: true }],
      summary: { lowestCash: { day: '2027-02-28', amountMinor: '492599' } },
    });

    // The day after the path brings the salary of the rules.
    const june = await daysOf(server, member.cookie, '?month=2027-06');
    expect(june.cash).toEqual(cash);
    expect(june.days.map(({ range }) => range === null)).toEqual(june.days.map(({ day }) => day > '2027-06-14'));
    const changes = (days: readonly DayJson[]) =>
      days.slice(14).map(({ cashMinor }, index) => BigInt(cashMinor ?? 0) - BigInt(days[index + 13]?.cashMinor ?? 0));
    expect(changes(june.days)).toEqual(changes(juneBefore));
    expect(changes(june.days)[0]).toBeGreaterThan(200_000n);
  });

  test('a planned event after the last read day counts once from its day on, in the cash and in its range', async () => {
    const server = shared();
    const { member, checking } = await seedSaver(server, 'p-bert');
    await storePath(server, member.userId, [checking]);
    await plan(server, member, 'Already booked', '2026-12-16', '-9999');
    await plan(server, member, 'Today', '2026-12-17', '-5000');
    await plan(server, member, 'In ten days', '2026-12-27', '-7000');
    await plan(server, member, 'Every year', '2025-01-05', '1000', 'yearly');
    expect(await cashOn(server, member, '2026-12-18')).toBe('494700 494800 494840');
    expect(await cashOn(server, member, '2026-12-26')).toBe('493500 494000 494200');
    expect(await cashOn(server, member, '2026-12-27')).toBe('486350 486900 487120');
    expect(await cashOn(server, member, '2027-01-04')).toBe('485150 486100 486480');
    expect(await cashOn(server, member, '2027-01-05')).toBe('486000 487000 487400');
  });

  test('an income assumption changes no figure while the model makes the cash, and counts with a chosen average', async () => {
    const server = shared();
    const { member, checking } = await seedSaver(server, 'p-cara');
    await storePath(server, member.userId, [checking]);
    /** Every figure of the months up to after the path's last day, and the days around it. */
    const figures = async () => {
      const { assumptions: _, ...forecast } = await forecastOf(server, member.cookie, '?months=8');
      return { forecast, june: await daysOf(server, member.cookie, '?month=2027-06') };
    };
    const plain = await figures();
    expect(plain.forecast.cash).toMatchObject({ method: 'model', until: '2027-06-14' });
    await assume(server, member, { monthlyIncomeMinor: '330000' });
    expect(await figures()).toEqual(plain);

    const january = async (monthlyIncomeMinor: string | null) => {
      await assume(server, member, { spendingBasis: '3m', monthlyIncomeMinor });
      return (await forecastOf(server, member.cookie, '?months=1')).months[1];
    };
    const [average, raised] = [await january(null), await january('330000')];
    const added = (field: 'cashStartMinor' | 'cashEndMinor' | 'changeMinor') =>
      BigInt(raised?.[field] ?? 0) - BigInt(average?.[field] ?? 0);
    expect(added('cashEndMinor') - added('cashStartMinor')).toBe(30_000n);
    expect(added('changeMinor')).toBe(30_000n);
  });

  test('a path up to 7 days older than the last read day is shifted to it, and an older or a newer one is not used', async () => {
    const server = shared();
    const { member, checking } = await seedSaver(server, 'p-dora');
    await storePath(server, member.userId, [checking], '2026-12-09');
    expect(await forecastOf(server, member.cookie)).toMatchObject({
      cash: { method: 'model', through: '2026-12-09', until: '2027-06-07' },
    });
    expect(await cashOn(server, member, '2026-12-18')).toBe('499350 499800 499980');
    for (const lastDay of ['2026-12-08', '2026-12-17']) {
      await storePath(server, member.userId, [checking], lastDay);
      expect((await forecastOf(server, member.cookie)).cash).toEqual(byRules('none'));
    }
  });

  test('two cash accounts read up to different days start at the older one, and the path holds for exactly these accounts in any order and case', async () => {
    const server = shared();
    const { member, loginId, checking } = await seedSaver(server, 'p-emil');
    const second = await seedBankAccount(server.sql, member.userId, { loginId, key: 'p-emil-second', kind: 'checking' });
    await seedCovered(server.sql, second, '2026-09-01', 50_000n, '2026-12-10');
    await storePath(server, member.userId, [second, checking], '2026-12-10');
    // 10 December: 5,000 euros without the purchase of the 12th and the salary of the 15th, and 500 on the second account.
    expect(await cashOn(server, member, '2026-12-18')).toBe('252800 253200 253360');
    for (const accounts of [`${second},${checking}`, `${checking.toUpperCase()},${second}`])
      expect(await cashOn(server, member, '2026-12-18', `&accounts=${accounts}`)).toBe('252800 253200 253360');
    expect((await forecastOf(server, member.cookie, `?accounts=${checking}`)).cash).toEqual(byRules('none'));
  });

  test('a chosen average or the admin switch gives the cash back to the averages, the switch first', async () => {
    const server = shared();
    const { member, checking } = await seedSaver(server, 'p-fred');
    const rules = await daysOf(server, member.cookie, '?month=2027-01');
    await storePath(server, member.userId, [checking]);
    const answered = async () => {
      const { cash, days } = await daysOf(server, member.cookie, '?month=2027-01');
      expect(days).toEqual(rules.days);
      expect((await forecastOf(server, member.cookie)).cash).toEqual(cash);
      return cash;
    };
    await assume(server, member, { spendingBasis: '3m' });
    expect(await answered()).toEqual(byRules('basisChosen'));
    expect(await server.app.config.update((current) => ({ ...current, forecastModel: false }))).toBe('saved');
    try {
      expect(await answered()).toEqual(byRules('off'));
      await assume(server, member, {});
      expect(await answered()).toEqual(byRules('off'));
    } finally {
      expect(await server.app.config.update((current) => ({ ...current, forecastModel: true }))).toBe('saved');
    }
    expect((await forecastOf(server, member.cookie)).cash).toMatchObject({ method: 'model' });
  });

  test('a second path replaces the first, and one with an account that the user does not own is refused', async () => {
    const server = shared();
    const { member, checking } = await seedSaver(server, 'p-gina');
    const other = await seedSaver(server, 'p-hugo');
    const forecast = { accountsKey: 'k', model: 'm', madeAt, historyFrom: '2025-10-17', path: pathFrom(through), accuracy: null };
    const { balanceForecasts } = server.app;
    expect(await balanceForecasts.store(member.userId, [checking, other.checking], forecast)).toBe('notOwned');
    expect(await balanceForecasts.store('00000000-0000-4000-8000-000000000000', [checking], forecast)).toBe('userMissing');
    await storePath(server, member.userId, [checking], '2026-12-15');
    expect(
      await balanceForecasts.store(member.userId.toUpperCase(), [checking.toUpperCase()], {
        ...forecast,
        accountsKey: accountsKey([checking]),
      }),
    ).toBe('done');
    expect((await forecastOf(server, member.cookie)).cash).toMatchObject({ method: 'model', through, model: 'm', accuracy: null });
  });
});

describe.skipIf(!databaseAvailable)('forecast with a stored balance path on the last day of a month', () => {
  const lastOfYear = new Date('2026-12-31T10:00:00.000Z');
  const shared = sharedServer({ clock: () => lastOfYear, balanceModel: heldBalanceModel().model });

  async function seedReadUpTo(server: ApiServer, name: string, from: string, lastDay: string): Promise<Member> {
    const member = await person(server, name, lastOfYear);
    const loginId = await seedLogin(server.sql, member.userId, `${name}-login`);
    const checking = await seedBankAccount(server.sql, member.userId, { loginId, key: `${name}-checking`, kind: 'checking' });
    await seedCovered(server.sql, checking, from, 500_000n, lastDay);
    await storePath(server, member.userId, [checking], lastDay);
    return member;
  }

  test('the month of today has no projected day and the next one starts from the path', async () => {
    const server = shared();
    const member = await seedReadUpTo(server, 'l-ida', '2026-10-01', '2026-12-30');
    const json = await forecastOf(server, member.cookie, '?months=1');
    expect(json).toMatchObject({
      cash: { method: 'model' },
      months: [
        { month: '2026-12', cashByDayMinor: [], cashEndMinor: '500000', cashLow: { day: '2026-12-31', amountMinor: '500000' } },
        { month: '2027-01', cashStartMinor: '500000', cashEndMinor: '496800', cashLow: { day: '2027-01-31', amountMinor: '496800' } },
      ],
      summary: { lowestCash: { day: '2027-01-31', amountMinor: '496800' } },
    });
    expect((await daysOf(server, member.cookie)).lowest).toBeNull();
  });

  test('a path without a day after today, or from balances after it, is not used', async () => {
    const server = shared();
    const cashWith = async (name: string, lastDay: string) => {
      const member = await seedReadUpTo(server, name, '2026-03-01', lastDay);
      return (await forecastOf(server, member.cookie, '?months=1')).cash;
    };
    expect(await cashWith('l-jan', '2026-07-03')).toEqual(byRules('none'));
    expect(await cashWith('l-kim', '2026-07-04')).toEqual(byRules('none'));
    expect(await cashWith('l-leo', '2026-07-05')).toMatchObject({ method: 'model', until: '2027-01-01' });
    // The server's clock was set back after the run.
    expect(await cashWith('l-mia', '2027-01-03')).toEqual(byRules('none'));
  });
});
