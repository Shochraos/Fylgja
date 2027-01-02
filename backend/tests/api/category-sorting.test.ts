import { describe, expect, spyOn, test } from 'bun:test';
import type { SQL } from 'bun';
import { runNotSaved } from '../../src/sync-jobs/category-sorter';
import { type ApiServer, type ApiServerOptions, apiServerStart, withServer } from '../fixtures/api-server';
import { heldModel } from '../fixtures/held-model';
import { call, expectAnswer } from '../fixtures/manual-api';
import { type Member, member, okJson, seedBankAccount } from '../fixtures/net-worth-data';
import { seedRun } from '../fixtures/read-api-data';
import {
  assignmentsOf,
  type NamedBooking,
  refusalsOf,
  seedAssigned,
  seedNamed,
  seedSortedPayees,
  suggestionsOf,
} from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';

const path = '/api/categories/sorting';

const never = { enabled: true, running: false, failed: false, ranAt: null, model: null, payees: 0, neededPayees: 20, set: 0, suggested: 0 };

const ranAt = apiServerStart.toISOString();

// Fixed IDs, so that two databases hold the same rows and the model gets the same request.
const food = '00000000-0000-4000-8000-00000000000a';
const energy = '00000000-0000-4000-8000-00000000000b';
const transfer = '00000000-0000-4000-8000-00000000000c';

interface Fixture {
  readonly server: ApiServer;
  readonly sql: SQL;
  readonly alice: Member;
  readonly accountId: string;
  readonly add: (...bookings: readonly NamedBooking[]) => Promise<void>;
}

function withSorter(run: (fixture: Fixture) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  return withServer(async (server) => {
    const { sql } = server;
    const alice = await member(server, 'alice');
    const accountId = await seedBankAccount(sql, alice.userId, { loginId: null, key: 'main' });
    const runId = await seedRun(sql, accountId);
    await sql`
      insert into categories (id, user_id, name, colour, built_in)
      values (${food}, ${alice.userId}, 'Food', '#1a99bf', null), (${energy}, ${alice.userId}, 'Energy', '#1a99bf', null),
        (${transfer}, ${alice.userId}, 'Transfer', '#b0b257', 'transfer')`;
    await run({ server, sql, alice, accountId, add: (...bookings) => seedNamed(sql, accountId, runId, bookings) });
  }, options);
}

function state({ server, alice }: Fixture): Promise<Record<string, unknown>> {
  return okJson(server, path, alice.cookie);
}

async function requestRun({ server, alice }: Fixture): Promise<void> {
  const response = await call(server, 'POST', `${path}/run`, alice.cookie);
  expect(`${response.status} ${await response.text()}`).toBe('202 ');
}

/** The state that the page sees once it polls a run that has ended. */
async function endedRun(fixture: Fixture): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 1_500; attempt += 1) {
    const seen = await state(fixture);
    if (seen.running === false) return seen;
    await Bun.sleep(20);
  }
  throw new Error('the run did not end');
}

async function choose({ server, alice }: Fixture, booking: string, categoryId: string | null): Promise<void> {
  await expectAnswer(await call(server, 'PUT', '/api/categories/assignments', alice.cookie, { bookings: [booking], categoryId }), 204);
}

const towns = ['Northfield', 'Southgate', 'Eastbrook', 'Westhaven', 'Oldtown', 'Newbridge', 'Hillcrest', 'Lakeside'];

/** Eight payees of each kind, sorted by hand: bakeries, electricity suppliers and own savings accounts. */
async function seedThreeKinds({ sql, alice, add }: Fixture): Promise<void> {
  for (const [kind, name, categoryId, amountMinor] of [
    ['bakery', 'Bakery', food, -480n],
    ['power', 'Powerworks electricity', energy, -7_900n],
    ['savings', 'Savings deposit', transfer, -90_000n],
  ] as const)
    for (const [index, town] of towns.entries()) {
      const id = `${kind}-${index}`;
      await add({ id, counterparty: `${name} ${town}`, amountMinor: amountMinor - BigInt(index) });
      await seedAssigned(sql, alice.userId, id, categoryId, 'user');
    }
}

describe.skipIf(!databaseAvailable)('sorting older bookings', () => {
  test('the real model sets a new shop like the known ones, only suggests Transfer, sets no unclear booking, and gives the same rows twice', async () => {
    const lines: string[] = [];
    const sorted = async () => {
      let rows: { readonly automatic: unknown[]; readonly suggested: unknown[]; readonly state: unknown } | undefined;
      await withSorter(
        async (fixture) => {
          const { sql, alice, add } = fixture;
          await seedThreeKinds(fixture);
          await add(
            { id: 'open-known', counterparty: 'Bakery Oldtown', amountMinor: -99n },
            { id: 'open-shop', counterparty: 'Bakery Riverside', amountMinor: -470n },
            { id: 'open-savings', counterparty: 'Savings deposit Riverside', amountMinor: -90_100n },
            { id: 'open-unclear', counterparty: 'Zyx', amountMinor: 3n },
            { id: 'open-nameless', counterparty: '4711', amountMinor: -480n },
          );
          await requestRun(fixture);
          const ended = await endedRun(fixture);
          const automatic = (await assignmentsOf(sql, alice.userId)).filter(({ source }) => source !== 'user');
          rows = { automatic, suggested: await suggestionsOf(sql, alice.userId), state: ended };
        },
        { log: (line) => lines.push(line) },
      );
      return rows;
    };
    const first = await sorted();
    expect(lines).toEqual([]);
    expect(first?.automatic).toEqual([
      { booking_id: 'open-known', category_id: food, source: 'payee' },
      { booking_id: 'open-shop', category_id: food, source: 'model' },
    ]);
    const suggested = (first?.suggested ?? []) as { booking_id: string; category_id: string }[];
    expect(suggested.filter(({ booking_id }) => booking_id !== 'open-unclear')).toEqual([
      { booking_id: 'open-savings', category_id: transfer },
    ]);
    expect(first?.state).toEqual({ ...never, ranAt, model: 'sets', payees: 20, set: 2, suggested: suggested.length });
    expect(await sorted()).toEqual(first);
  }, 60_000);

  test('a category the user took away stays away, and the switch keeps a sync from sorting but not this run', async () => {
    await withSorter(async (fixture) => {
      const { server, sql, alice, add } = fixture;
      expect(await state(fixture)).toEqual(never);
      await add({ id: 'hand', counterparty: 'Bakery' }, { id: 'removed', counterparty: 'Bakery' }, { id: 'kept', counterparty: 'Bakery' });
      await choose(fixture, 'hand', food);
      await requestRun(fixture);
      expect(await endedRun(fixture)).toEqual({ ...never, ranAt, model: 'notEnough', payees: 1, set: 2 });
      await choose(fixture, 'removed', null);
      for (const body of [{}, { enabled: 'no' }, { enabled: false, model: 'sets' }])
        await expectAnswer(await call(server, 'PATCH', path, alice.cookie, body), 400, 'invalidRequest');
      await expectAnswer(await call(server, 'PATCH', path, alice.cookie, { enabled: false }), 204);
      await add({ id: 'later', counterparty: 'Bakery' });
      await requestRun(fixture);
      expect(await endedRun(fixture)).toEqual({ ...never, enabled: false, ranAt, model: 'notEnough', payees: 1, set: 1 });
      expect((await assignmentsOf(sql, alice.userId)).map(({ booking_id, source }) => `${booking_id} ${source}`)).toEqual([
        'hand user',
        'kept payee',
        'later payee',
      ]);
      expect(await refusalsOf(sql, alice.userId)).toEqual([{ booking_id: 'removed' }]);
      await expectAnswer(await call(server, 'PATCH', path, alice.cookie, { enabled: true }), 204);
      expect(await state(fixture)).toMatchObject({ enabled: true });
    });
  });

  test('requests during a run add one run, a choice made meanwhile stays, and the model learns only from choices by hand', async () => {
    const held = heldModel();
    await withSorter(
      async (fixture) => {
        const { sql, alice, accountId, add } = fixture;
        await seedSortedPayees(sql, alice.userId, accountId, food, energy);
        await add(
          { id: 'chosen', counterparty: 'New one' },
          { id: 'open', counterparty: 'New two' },
          { id: 'zero', counterparty: 'Nil', amountMinor: 0n },
        );
        await requestRun(fixture);
        const first = await held.nextCall(1);
        expect(first.questions.map(({ id }) => id)).toEqual(['open', 'chosen']);
        for (let requests = 0; requests < 3; requests += 1) await requestRun(fixture);
        expect(await state(fixture)).toEqual({ ...never, running: true, payees: 20 });
        await choose(fixture, 'chosen', energy);
        await add({ id: 'later', counterparty: 'New three' });
        first.answer(food);
        const second = await held.nextCall(2);
        expect(second.questions.map(({ id }) => id)).toEqual(['later']);
        expect(second.examples).toHaveLength(21);
        expect(await state(fixture)).toMatchObject({ running: true, set: 1 });
        second.answer(food);
        expect(await endedRun(fixture)).toEqual({ ...never, ranAt, model: 'sets', payees: 20, set: 1 });
        expect(held.asked).toHaveLength(2);
        const rows = (await assignmentsOf(sql, alice.userId)).filter(({ booking_id }) => !booking_id.startsWith('payee-'));
        expect(rows).toEqual([
          { booking_id: 'chosen', category_id: energy, source: 'user' },
          { booking_id: 'later', category_id: food, source: 'model' },
          { booking_id: 'open', category_id: food, source: 'model' },
        ]);
      },
      { categoryModel: held.model },
    );
  });

  test('a run that cannot be saved reads as failed until the next one ends', async () => {
    const lines: string[] = [];
    await withSorter(
      async (fixture) => {
        const { app } = fixture.server;
        const storing = spyOn(app.sortingWrites, 'store').mockRejectedValueOnce(new Error('booking text'));
        try {
          await requestRun(fixture);
          expect(await endedRun(fixture)).toEqual({ ...never, failed: true });
          expect(lines).toEqual([runNotSaved]);
          await requestRun(fixture);
          expect(await endedRun(fixture)).toEqual({ ...never, ranAt, model: 'notEnough' });
        } finally {
          storing.mockRestore();
        }
      },
      { log: (line) => lines.push(line) },
    );
  });
});
