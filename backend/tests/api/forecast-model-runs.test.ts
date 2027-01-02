import { describe, expect, test } from 'bun:test';
import { addDays, monthRange } from '../../src/dates/calendar-month';
import { type DashboardOptions, defaultViewOptions } from '../../src/preferences/view-options';
import type { ApiServer } from '../fixtures/api-server';
import { forecastNow, forecastOf, monthly, person, seedBooked, seedCovered, through } from '../fixtures/forecast-data';
import { heldBalanceModel } from '../fixtures/held-balance-model';
import { call, expectAnswer } from '../fixtures/manual-api';
import { type Member, okJson, seedBankAccount, seedLogin } from '../fixtures/net-worth-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const model = '/api/forecast/model';

const dashboard = '/api/preferences/views/dashboard';

const idle = { enabled: true, running: false, failed: false };

describe.skipIf(!databaseAvailable)('runs of the balance model', () => {
  const held = heldBalanceModel();
  const shared = sharedServer({ clock: () => forecastNow, balanceModel: held.model });
  const march = new Date('2027-03-05T10:00:00.000Z');
  const sharedInMarch = sharedServer({ clock: () => march, balanceModel: held.model });

  interface Saver {
    readonly server: ApiServer;
    readonly member: Member;
    readonly loginId: string;
    /** Another account of the same login, read from `from` through `upTo`, whose balance identifies it. */
    readonly account: (kind: string, from: string, balance: bigint, upTo?: string, currency?: string) => Promise<string>;
  }

  async function saver(name: string, server = shared(), at = forecastNow): Promise<Saver> {
    const member = await person(server, name, at);
    const loginId = await seedLogin(server.sql, member.userId, `${name}-login`);
    let accounts = 0;
    const account: Saver['account'] = async (kind, from, balance, upTo = through, currency = 'EUR') => {
      accounts += 1;
      const id = await seedBankAccount(server.sql, member.userId, { loginId, key: `${name}-${accounts}`, kind, currency });
      await seedCovered(server.sql, id, from, balance, upTo);
      return id;
    };
    return { server, member, loginId, account };
  }

  const state = ({ server, member }: Saver) => okJson<Record<string, unknown>>(server, model, member.cookie);

  async function request({ server, member }: Saver): Promise<void> {
    await expectAnswer(await call(server, 'POST', `${model}/run`, member.cookie), 202);
  }

  async function ended(user: Saver): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const seen = await state(user);
      if (seen.running === false) return seen;
      await Bun.sleep(10);
    }
    throw new Error('the run did not end');
  }

  /** What the next run asks; nothing when it ends without a question. */
  async function nextQuestion(user: Saver, start: () => Promise<void> = () => request(user)) {
    const before = held.asked.length;
    await start();
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (held.asked.length > before) return held.asked[before];
      if ((await state(user)).running === false) return undefined;
      await Bun.sleep(10);
    }
    throw new Error('the run neither asked nor ended');
  }

  async function answered(user: Saver, perDay: bigint, start?: () => Promise<void>) {
    const question = await nextQuestion(user, start);
    if (question === undefined) throw new Error('the model was not asked');
    question.answer(perDay);
    expect(await ended(user)).toEqual(idle);
    return question.series;
  }

  const cashOf = async ({ server, member }: Saver, query = '') => (await forecastOf(server, member.cookie, query)).cash;

  test('the series sums the end-of-day balances from the first day every account covers up to the last day all were read', async () => {
    const user = await saver('r-anna');
    const { server, member, account } = user;
    const checking = await account('checking', '2026-09-01', 500_000n);
    await account('checking', '2026-10-01', 70_000n, '2026-12-14');
    await account('savings', '2025-01-01', 9_000_000n);
    await seedBooked(server, member.userId, checking, [
      { day: '2026-10-01', amountMinor: 1_000n, name: 'First day' },
      { day: '2026-11-20', amountMinor: -3_000n, name: 'Shop' },
      { day: '2026-12-14', amountMinor: 200n, name: 'Last day' },
      { day: '2026-12-15', amountMinor: 40_000n, name: 'After it' },
    ]);
    const [series = [], ...older] = await answered(user, -100n);
    // 1 October to 14 December, without the 400 euros that the first account got a day later.
    expect(series).toHaveLength(75);
    const days = Object.fromEntries(series.map((balance, index) => [addDays('2026-10-01', index), balance]));
    expect(['2026-10-01', '2026-11-19', '2026-11-20', '2026-12-13', '2026-12-14'].map((day) => days[day])).toEqual([
      532_800n,
      532_800n,
      529_800n,
      529_800n,
      530_000n,
    ]);
    expect(older).toEqual([]);
    expect(await cashOf(user)).toMatchObject({ method: 'model', through: '2026-12-14', historyMonths: 2, accuracy: null });
  });

  test('a long history is cut to 1,024 days and replayed from six older ends', async () => {
    const user = await saver('r-bert');
    const checking = await user.account('checking', '2023-01-01', 500_000n);
    // The first booking is on the first day left, whose balance already has it.
    await seedBooked(user.server, user.member.userId, checking, monthly(monthRange('2024-02', '2024-03'), 27, -1_000n, 'Old'));
    const series = await answered(user, 0n);
    expect(series.map((balances) => balances.length)).toEqual([1024, 994, 964, 934, 904, 874, 844]);
    expect([...new Set(series[0])]).toEqual([501_000n, 500_000n]);
    expect(series[6]).toEqual(series[0]?.slice(0, 844) ?? []);
    expect(await cashOf(user)).toMatchObject({ historyMonths: 34, accuracy: { forecasts: 6 } });
  });

  test('the average miss compares each older version 30 days on, with the planned events after its end in the currency of the accounts', async () => {
    const user = await saver('r-cara');
    const checking = await user.account('checking', '2026-08-19', 500_000n);
    await seedBooked(user.server, user.member.userId, checking, [{ day: '2026-12-01', amountMinor: -30_000n, name: 'Trip' }]);
    for (const [day, amountMinor, currency] of [
      ['2026-12-01', '-30000', 'EUR'],
      ['2026-12-05', '-999999', 'USD'],
      ['2026-11-16', '-7', 'EUR'],
      ['2026-10-17', '-50000', 'EUR'],
    ])
      await expectAnswer(
        await call(user.server, 'POST', '/api/forecast/events', user.member.cookie, {
          name: 'Plan',
          day,
          amountMinor,
          currency,
          repeat: 'once',
        }),
        201,
      );
    const series = await answered(user, 100n);
    expect(series.map((balances) => balances.length)).toEqual([120, 90, 60]);
    // From 16 November the forecast is 3,000 too high, and from 17 October 3,000 less the 7 planned for its last day.
    expect(await cashOf(user)).toMatchObject({ accuracy: { forecasts: 2, averageMissMinor: '2997' } });
  });

  test('61 days are asked about once, and with too little or too old a history, no cash account or two currencies a run ends without a question', async () => {
    const short = await saver('r-dora');
    await short.account('checking', '2026-10-01', 100_000n, '2026-11-30');
    expect((await answered(short, 1n)).map((balances) => balances.length)).toEqual([61]);
    expect(await cashOf(short)).toMatchObject({ method: 'model', accuracy: null });

    const oneMonth = await saver('r-emil');
    await oneMonth.account('checking', '2026-10-05', 100_000n);
    // Two complete months, but one day less than the model takes.
    const february = await saver('r-emma', sharedInMarch(), march);
    await february.account('checking', '2027-01-01', 100_000n, '2027-02-28');
    // Its 180 days would end today.
    const stale = await saver('r-enno');
    await stale.account('checking', '2026-03-01', 100_000n, '2026-06-20');
    for (const user of [oneMonth, february, stale]) {
      expect(await nextQuestion(user)).toBeUndefined();
      expect(await state(user)).toEqual(idle);
    }

    const oneDayLeft = await saver('r-erna');
    await oneDayLeft.account('checking', '2026-03-01', 100_000n, '2026-06-21');
    await answered(oneDayLeft, 1n);
    expect(await cashOf(oneDayLeft)).toMatchObject({ method: 'model', until: '2026-12-18' });

    const { server, member, account } = short;
    (await nextQuestion(short))?.refuse();
    expect(await ended(short)).toEqual({ ...idle, failed: true });
    const dollars = await account('checking', '2026-10-01', 1n, through, 'USD');
    expect(await nextQuestion(short)).toBeUndefined();
    expect(await state(short)).toEqual(idle);
    (
      await nextQuestion(short, async () => {
        await server.sql`update accounts set kind = 'savings' where id = ${dollars}`;
        await request(short);
      })
    )?.refuse();
    expect(await ended(short)).toEqual({ ...idle, failed: true });
    await server.sql`update accounts set kind = 'savings' where login_id = ${short.loginId}`;
    expect(await nextQuestion(short)).toBeUndefined();
    expect(await state(short)).toEqual(idle);
    expect(await server.sql`select model from balance_forecasts where user_id = ${member.userId}`).toHaveLength(1);
  });

  test('requests during a run add one run, which the state shows, and a new path takes the place of the last one', async () => {
    const user = await saver('r-fred');
    await user.account('checking', '2026-09-01', 500_000n);
    expect(await state(user)).toEqual(idle);
    const first = await nextQuestion(user);
    for (let requests = 0; requests < 3; requests += 1) await request(user);
    expect(await state(user)).toEqual({ ...idle, running: true });
    const second = await nextQuestion(user, async () => first?.answer(-1n));
    second?.answer(-2n);
    const asked = held.asked.length;
    expect(await ended(user)).toEqual(idle);
    expect(held.asked).toHaveLength(asked);
    const [, january] = (await forecastOf(user.server, user.member.cookie, '?months=1')).months;
    expect(january?.cashByDayMinor.slice(0, 2)).toEqual(['499968', '499966']);
  });

  test('changed accounts of the dashboard’s trend start a run for them, an unchanged choice does not, and accounts that cannot be forecast give way to the default', async () => {
    const user = await saver('r-gina');
    const { server, member, account } = user;
    const [checking, savings] = [await account('checking', '2026-09-01', 100n), await account('savings', '2026-09-01', 7_000n)];
    const other = await saver('r-hugo');
    const [viewed, joint] = [await other.account('checking', '2026-09-01', 55n), await other.account('checking', '2026-09-01', 80_000n)];
    await server.sql`insert into account_access (account_id, user_id, role)
      values (${viewed}, ${member.userId}, 'viewer'), (${joint}, ${member.userId}, 'owner')`;
    await server.sql`update accounts set kind = 'savings' where id = ${joint}`;
    const show = (change: Partial<DashboardOptions>) => async () =>
      expectAnswer(await call(server, 'PUT', dashboard, member.cookie, { ...defaultViewOptions('dashboard'), ...change }), 200);
    const askedBalance = async (start: () => Promise<void>) => {
      const question = await nextQuestion(user, start);
      question?.answer(0n);
      await ended(user);
      return question?.series[0]?.at(-1);
    };

    expect(await askedBalance(() => request(user))).toBe(100n);
    expect(await askedBalance(show({ showPreviousMonth: true }))).toBeUndefined();
    expect(await askedBalance(show({ trendAccounts: [savings, checking] }))).toBe(7_100n);
    expect(await cashOf(user, `?accounts=${checking},${savings}`)).toMatchObject({ method: 'model' });
    expect(await cashOf(user)).toEqual({ method: 'rules', reason: 'none' });
    expect(await askedBalance(show({ trendAccounts: [checking.toUpperCase(), savings], history: '6m' }))).toBeUndefined();
    expect(await askedBalance(show({ trendAccounts: [joint] }))).toBe(80_000n);
    expect(await askedBalance(show({ trendAccounts: [viewed] }))).toBe(100n);

    expect(await askedBalance(show({ trendAccounts: [joint] }))).toBe(80_000n);
    await server.sql`delete from account_access where account_id = ${joint} and user_id = ${member.userId}`;
    expect(await askedBalance(() => request(user))).toBe(100n);
    // The choice names no readable account any more, so taking it back changes nothing.
    const reset = async () => expectAnswer(await call(server, 'DELETE', dashboard, member.cookie), 204);
    expect(await askedBalance(reset)).toBeUndefined();
    expect(await askedBalance(show({ trendAccounts: [savings] }))).toBe(7_000n);
    expect(await askedBalance(reset)).toBe(100n);
  });

  test('an account that the user loses, or a user who goes, while the model thinks leaves no path and no failure', async () => {
    const user = await saver('r-ida');
    const { server, member, account } = user;
    await account('checking', '2026-09-01', 500_000n);
    const second = await account('checking', '2026-09-01', 1_000n);
    const question = await nextQuestion(user);
    await expectAnswer(await call(server, 'DELETE', `/api/accounts/${second}`, member.cookie), 204);
    question?.answer(1n);
    expect(await ended(user)).toEqual(idle);
    expect(await cashOf(user)).toEqual({ method: 'rules', reason: 'none' });

    const last = await nextQuestion(user);
    expect(await server.app.userAdmin.deleteUser(member.userId, forecastNow)).toBe('done');
    last?.answer(1n);
    for (let attempt = 0; attempt < 500 && server.app.forecaster.running(member.userId); attempt += 1) await Bun.sleep(10);
    expect([server.app.forecaster.running(member.userId), server.app.forecaster.failed(member.userId)]).toEqual([false, false]);
  });
});
