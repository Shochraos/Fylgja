import { describe, expect, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { monthRange } from '../../src/dates/calendar-month';
import { type BalanceModel, balanceModelDidNotAnswer, pythonBalanceModel } from '../../src/ml/balance-model';
import { forecastNotSaved } from '../../src/sync-jobs/balance-forecaster';
import type { ApiServerOptions } from '../fixtures/api-server';
import { type BankHarness, createdLogin, type Member, member, settled, trackedAccount, withBankHarness } from '../fixtures/bank-login-api';
import { heldBalanceModel, pathsBy } from '../fixtures/held-balance-model';
import { heldModel } from '../fixtures/held-model';
import { seedBankAccount, seedBankRead } from '../fixtures/net-worth-data';
import { seedBookings } from '../fixtures/read-api-data';
import { withProgram } from '../fixtures/shell-program';
import { seedCategory, seedSortedPayees } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';

const through = '2026-01-05';

/** The real model needs seconds to load, and much longer from a network folder. */
const realModelMs = 120_000;

const complete = { result: 'complete', reason: null };

interface Synced {
  readonly harness: BankHarness;
  readonly accountId: string;
  /** The owners in the order of their IDs, which is the order of their runs. */
  readonly owners: readonly [Member, Member];
  readonly sync: () => Promise<Record<string, unknown> | null>;
}

/** A checking account of two owners, read from October 2025 on, whose first sync reads up to the end of January. */
function withJointAccount(run: (fixture: Synced) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  return withBankHarness(async (harness) => {
    const { sql } = harness.server;
    const [alice, bob] = [await member(harness, 'alice'), await member(harness, 'bob')];
    const login = await createdLogin(harness, alice.cookie);
    const { id: accountId } = await trackedAccount(harness, login.id, alice.id);
    await sql`update accounts set kind = 'checking' where id = ${accountId}`;
    await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${bob.id}, 'owner')`;
    await seedBankRead(sql, accountId, {
      from: '2025-10-01',
      to: through,
      closingMinor: 10_000n,
      currentMinor: 10_000n,
      finishedAt: '2026-01-06T06:00:00Z',
    });
    await sql`insert into sync_state (account_id, window_from, window_to, through, updated_at)
      values (${accountId}, '2025-10-01', ${through}, ${through}, now())`;
    const sync = async () => {
      const [state]: { through: string }[] = await sql`select through::text from sync_state where account_id = ${accountId}`;
      const window = { accountKey: fakeIng.accountKey, ...syncWindow(state?.through ?? null, accountDay(fakeNow())) };
      harness.use(fakeIngBank(state?.through === through ? 'initial' : 'empty', 'mt940', window).exchange);
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/sync`, alice.cookie)).status).toBe(202);
      return (await settled(harness, login.id, alice.cookie)).lastRun;
    };
    await run({ harness, accountId, owners: alice.id < bob.id ? [alice, bob] : [bob, alice], sync });
  }, options);
}

async function ended({ harness, owners }: Synced, withinMs = 10_000): Promise<void> {
  const { forecaster } = harness.server.app;
  for (let waitedMs = 0; waitedMs < withinMs && owners.some(({ id }) => forecaster.running(id)); waitedMs += 10) await Bun.sleep(10);
  expect(owners.map(({ id }) => forecaster.running(id))).toEqual([false, false]);
}

async function cashOf({ harness }: Synced, { cookie }: Member) {
  const response = await harness.call('GET', '/api/forecast?months=1', cookie);
  const { cash, months } = (await response.json()) as { cash: Record<string, unknown>; months: { cashByDayMinor: string[] }[] };
  return { cash, days: months[0]?.cashByDayMinor.map(BigInt) ?? [] };
}

/** The stored models with the change of the first day, by user. */
async function stored({ harness }: Synced): Promise<unknown[]> {
  return [
    ...(await harness.server.sql`select user_id, model, middle_minor[1]::text as first, made_at from balance_forecasts order by user_id`),
  ];
}

describe.skipIf(!databaseAvailable)('forecasting the cash after a sync', () => {
  test('the sync ends while the model still thinks, and once it answers, each owner has a path of their own', async () => {
    const held = heldBalanceModel();
    await withJointAccount(
      async (fixture) => {
        const { harness, owners, sync } = fixture;
        const [first, second] = owners;
        const { forecaster } = harness.server.app;
        expect(await sync()).toMatchObject(complete);
        const call = await held.nextCall(1);
        expect(owners.map(({ id }) => forecaster.running(id))).toEqual([true, true]);
        expect((await cashOf(fixture, first)).cash).toEqual({ method: 'rules', reason: 'none' });
        // October to January, and as it was 30 and 60 days before.
        expect(call.series.map((balances) => balances.length)).toEqual([123, 93, 63]);
        call.answer(-100n);
        (await held.nextCall(2)).answer(-200n);
        await ended(fixture);
        for (const [owner, perDay] of [
          [first, -100n],
          [second, -200n],
        ] as const) {
          const { cash, days } = await cashOf(fixture, owner);
          expect(cash).toMatchObject({ method: 'model', model: 'held@1', madeAt: fakeNow().toISOString(), through: '2026-01-31' });
          expect((days[1] ?? 0n) - (days[0] ?? 0n)).toBe(perDay);
          expect(call.series[0]?.at(-1)).toBe((days[0] ?? 0n) + 2n * -perDay);
          expect(forecaster.failed(owner.id)).toBe(false);
        }
        expect(held.asked).toHaveLength(2);
      },
      { balanceModel: held.model },
    );
  });

  test(
    'the real model forecasts an account with a salary and a rent over 14 months, the same path from the same balances',
    async () => {
      const lines: string[] = [];
      await withJointAccount(
        async (fixture) => {
          const { harness, accountId, owners, sync } = fixture;
          const { sql } = harness.server;
          await sql`update sync_runs set window_from = '2024-12-02' where account_id = ${accountId}`;
          const months = monthRange('2024-12', '2025-12');
          await seedBookings(sql, accountId, [
            ...months.map((month) => ({ bookingDate: `${month}-27`, amountMinor: 250_000n })),
            ...months.map((month) => ({ bookingDate: `${month}-03`, amountMinor: -110_000n })),
            ...months.flatMap((month) =>
              ['07', '14', '21', '28'].map((day) => ({ bookingDate: `${month}-${day}`, amountMinor: -33_000n })),
            ),
          ]);
          expect(await sync()).toMatchObject(complete);
          await ended(fixture, realModelMs);
          expect(lines).toEqual([]);
          const paths: { low: string; middle: string; high: string; model: string; history_from: string; miss_count: number }[] = await sql`
          select low_minor::text as low, middle_minor::text as middle, high_minor::text as high, model, history_from::text, miss_count
          from balance_forecasts`;
          expect(paths).toHaveLength(2);
          expect(paths[0]).toMatchObject({ model: 'chronos-3-mini@beab35ff', history_from: '2024-12-02', miss_count: 6 });
          expect(paths[1]).toEqual(paths[0] ?? paths[1]);
          for (const owner of owners)
            expect((await cashOf(fixture, owner)).cash).toMatchObject({
              method: 'model',
              model: 'chronos-3-mini@beab35ff',
              historyMonths: 14,
            });
        },
        { log: (line) => lines.push(line) },
      );
    },
    realModelMs,
  );

  test('sorting and forecasting never ask their models at the same time', async () => {
    const [balances, categories] = [heldBalanceModel(), heldModel()];
    await withJointAccount(
      async (fixture) => {
        const { harness, owners, sync } = fixture;
        const { app, sql } = harness.server;
        const [user] = owners;
        const [food, rent] = [await seedCategory(sql, user.id, 'Food'), await seedCategory(sql, user.id, 'Rent')];
        const sorted = await seedBankAccount(sql, user.id, { loginId: null, key: 'sorted' });
        await seedSortedPayees(sql, user.id, sorted, food, rent);
        expect(await sync()).toMatchObject(complete);
        const sorting = await categories.nextCall(1);
        await Bun.sleep(50);
        expect(balances.asked).toHaveLength(0);
        sorting.answer(food);
        const forecast = await balances.nextCall(1);
        await sql`update bookings set counterparty = 'Unknown shop' where id in (select id from bookings where account_id <> ${sorted} limit 1)`;
        await sql`delete from booking_categories where booking_id in (select id from bookings where account_id <> ${sorted})`;
        app.sorter.sortOlder(user.id);
        await Bun.sleep(50);
        expect(categories.asked).toHaveLength(1);
        forecast.answer(1n);
        (await balances.nextCall(2)).answer(1n);
        (await categories.nextCall(2)).answer(food);
        await ended(fixture);
      },
      { balanceModel: balances.model, categoryModel: categories.model, sortingWaitMs: 50 },
    );
  });

  test('a model that throws, answers too little or never ends leaves the sync and the last path alone and reads as failed until it answers', async () => {
    const lines: string[] = [];
    const log = (text: string) => void lines.push(text);
    const answers: BalanceModel['ask'] = async (series) => pathsBy(-100n, series.length);
    let ask = answers;
    await withJointAccount(
      async (fixture) => {
        const { harness, owners, sync } = fixture;
        const { forecaster } = harness.server.app;
        const failed = () => owners.map(({ id }) => forecaster.failed(id));
        expect(await sync()).toMatchObject(complete);
        await ended(fixture);
        const before = await stored(fixture);
        expect(before).toMatchObject(owners.map(({ id }) => ({ user_id: id, model: 'held@1', first: '-100' })));
        const tooFew = JSON.stringify({ version: 1, model: 'program', paths: [] });
        for (const [failing, line] of [
          [() => Promise.reject(new Error('balances')), forecastNotSaved],
          [
            (...call: Parameters<BalanceModel['ask']>) =>
              withProgram(`cat > /dev/null; echo '${tooFew}'`, (program) => pythonBalanceModel(program, { log }).ask(...call)),
            balanceModelDidNotAnswer,
          ],
          [
            (...call: Parameters<BalanceModel['ask']>) =>
              withProgram('exec sleep 60', (program) => pythonBalanceModel(program, { log, timeoutMs: 200 }).ask(...call)),
            balanceModelDidNotAnswer,
          ],
        ] as const) {
          ask = failing;
          expect(await sync()).toMatchObject(complete);
          await ended(fixture);
          expect(failed()).toEqual([true, true]);
          expect(lines.splice(0)).toEqual([line, line]);
          expect(await stored(fixture)).toEqual(before);
          ask = answers;
          for (const { id } of owners) forecaster.request(id);
          await ended(fixture);
          expect(failed()).toEqual([false, false]);
        }
      },
      { balanceModel: { available: true, ask: (...call) => ask(...call) }, log },
    );
  });

  test('switched off or without Python nothing asks the model, and switching it off also stops the runs that wait and drops the answer of the one that goes on', async () => {
    const held = heldBalanceModel();
    await withJointAccount(
      async (fixture) => {
        const { harness, owners, sync } = fixture;
        const { app } = harness.server;
        const [first] = owners;
        const switched = async (forecastModel: boolean) =>
          expect(await app.config.update((current) => ({ ...current, forecastModel }))).toBe('saved');
        await switched(false);
        expect(await sync()).toMatchObject(complete);
        app.forecaster.request(first.id);
        expect(app.forecaster.running(first.id)).toBe(false);
        await switched(true);
        for (const { id } of owners) app.forecaster.request(id);
        const call = await held.nextCall(1);
        await switched(false);
        call.answer(1n);
        await ended(fixture);
        expect(held.asked).toHaveLength(1);
        expect(await stored(fixture)).toEqual([]);
        await switched(true);
        app.forecaster.request(first.id);
        const refused = await held.nextCall(2);
        await switched(false);
        refused.refuse();
        await ended(fixture);
        expect(app.forecaster.failed(first.id)).toBe(false);
        expect((await cashOf(fixture, first)).cash).toEqual({ method: 'rules', reason: 'off' });
      },
      { balanceModel: held.model },
    );
    const asked: unknown[] = [];
    const ask: BalanceModel['ask'] = async (series) => {
      asked.push(series);
      return 'unavailable';
    };
    await withJointAccount(
      async (fixture) => {
        expect(await fixture.sync()).toMatchObject(complete);
        await ended(fixture);
        expect(asked).toEqual([]);
        expect((await cashOf(fixture, fixture.owners[0])).cash).toEqual({ method: 'rules', reason: 'off' });
      },
      { balanceModel: { available: false, ask } },
    );
  });
});
