import { describe, expect, test } from 'bun:test';
import { PostgresGoalRule } from '../../src/storage/postgres-goal-rule';
import { PostgresGoalTaggingWrites } from '../../src/storage/postgres-goal-tagging-writes';
import { goalRunNotSaved } from '../../src/sync-jobs/goal-tagger';
import { type ApiServer, type ApiServerOptions, withServer } from '../fixtures/api-server';
import { changed, created, endedMatch, fund, listed, matched, seedSavings, tag } from '../fixtures/goal-data';
import { heldGoalModel } from '../fixtures/held-goal-model';
import { waitingForLocks } from '../fixtures/held-transaction-race';
import { call, expectAnswer, missing } from '../fixtures/manual-api';
import { type Member, member } from '../fixtures/net-worth-data';
import { seedRun } from '../fixtures/read-api-data';
import { type NamedBooking, seedNamed } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';

const me = 'Jane Doe';

interface Fixture {
  readonly server: ApiServer;
  readonly alice: Member;
  readonly giro: string;
  readonly savings: string;
  readonly add: (accountId: string, ...bookings: readonly NamedBooking[]) => Promise<void>;
}

/** A user with a current and a savings account; every booking is paid by a sync before today, 4 December 2026. */
function withAccounts(run: (fixture: Fixture) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  return withServer(async (server) => {
    const alice = await member(server, 'alice');
    const [giro, savings] = [await seedSavings(server.sql, alice.userId, 'giro'), await seedSavings(server.sql, alice.userId, 'savings')];
    const add: Fixture['add'] = async (accountId, ...bookings) =>
      seedNamed(server.sql, accountId, await seedRun(server.sql, accountId), bookings);
    await run({ server, alice, giro, savings, add });
  }, options);
}

const shopNames = ['Bakery', 'Butcher', 'Florist', 'Pharmacy', 'Bookshop', 'Garage', 'Cinema', 'Railway', 'Grocer', 'Optician'];

/** Payees that have nothing to do with a goal, on the account. */
async function seedShops({ add }: Fixture, accountId: string, count = 20): Promise<void> {
  const shops = Array.from({ length: count }, (_, index) => ({
    id: `shop-${index}`,
    counterparty: `${shopNames[index % 10]} ${index < 10 ? 'Northfield' : 'Southgate'}`,
    description: 'Card payment',
    day: `2026-10-${String(index + 1).padStart(2, '0')}`,
    amountMinor: -1_000n - BigInt(index) * 100n,
  }));
  await add(accountId, ...shops);
}

function transfer(id: string, day: string, amountMinor: bigint, description = 'Holiday'): NamedBooking {
  return { id, day, amountMinor, counterparty: me, description };
}

async function tagsOf({ server, alice }: Fixture, source = 'model'): Promise<Record<string, string>> {
  const rows: { booking_id: string; goal_id: string }[] = await server.sql`
    select booking_id, goal_id from goal_bookings where user_id = ${alice.userId} and source = ${source} order by booking_id`;
  return Object.fromEntries(rows.map(({ booking_id, goal_id }) => [booking_id, goal_id]));
}

async function chosen({ server, alice }: Fixture, bookings: readonly string[], goalId: string | null): Promise<void> {
  await expectAnswer(await call(server, 'PUT', '/api/goals/tags', alice.cookie, { bookings, goalId }), 204);
}

/** The goal with two hand-made tags on money that left the current account in September and October. */
async function seedHoliday(fixture: Fixture): Promise<string> {
  const { server, alice, giro, add } = fixture;
  const goal = await created(server, alice, { ...fund, name: 'Holiday' });
  await add(giro, transfer('tag-1', '2026-09-03', -15_000n), transfer('tag-2', '2026-10-03', -15_000n));
  await chosen(fixture, ['tag-1', 'tag-2'], goal);
  return goal;
}

describe.skipIf(!databaseAvailable)('goal tags by the model', () => {
  test('the real model tags a payment whose amount changed, and no transfer to the same name for something else', async () => {
    const lines: string[] = [];
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, savings, add } = fixture;
        await seedShops(fixture, giro);
        const goal = await seedHoliday(fixture);
        await add(
          giro,
          transfer('household-1', '2026-09-04', -14_000n, 'Household'),
          transfer('household-2', '2026-10-04', -14_000n, 'Household'),
          transfer('changed-amount', '2026-11-03', -40_000n),
          transfer('household-3', '2026-11-04', -15_000n, 'Household'),
        );
        await add(savings, transfer('other-side', '2026-11-03', 40_000n));
        expect(await matched(server, alice, goal)).toBe(1);
        expect(await tagsOf(fixture)).toEqual({ 'changed-amount': goal });
        expect(await tagsOf(fixture, 'rule')).toEqual({});
        expect(await listed(server, alice)).toMatchObject([
          { tags: { user: 2, rule: 0, model: 1 }, automatic: 'active', savedMinor: '70000' },
        ]);
        expect(await matched(server, alice, goal)).toBe(0);

        // An automatic tag becomes one of the user's own, and one they take off stays off.
        await chosen(fixture, ['changed-amount'], goal);
        expect(await tagsOf(fixture)).toEqual({});
        await chosen(fixture, ['changed-amount'], null);
        expect(await matched(server, alice, goal)).toBe(0);
      },
      { log: (line) => lines.push(line) },
    );
    expect(lines).toEqual([]);
  });

  test('however sure the model is, a booking needs a payee, the account, direction and currency of two own tags and a day from the first one on', async () => {
    const held = heldGoalModel();
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, savings, add } = fixture;
        const { sql } = server;
        await seedShops(fixture, giro);
        const goal = await seedHoliday(fixture);
        const [once, old, kept] = [
          await created(server, alice, { ...fund, name: 'Once' }),
          await created(server, alice, { ...fund, name: 'Old' }),
          await created(server, alice, { ...fund, name: 'Kept' }),
        ];
        await add(
          giro,
          transfer('first-day', '2026-09-03', -1n),
          transfer('day-before', '2026-09-02', -15_000n),
          transfer('dollars', '2026-11-03', -15_000n),
          transfer('incoming', '2026-11-03', 15_000n),
          transfer('taken-off', '2026-11-03', -15_000n),
          { id: 'nameless', day: '2026-11-03', amountMinor: -15_000n, counterparty: '4711', description: '4711' },
          transfer('for-once', '2026-11-04', -15_000n),
          transfer('for-old', '2026-11-05', -15_000n),
          transfer('for-kept', '2026-11-06', -15_000n),
          transfer('unsure', '2026-11-07', -15_000n),
          transfer('once-1', '2026-09-05', -100n, 'Once'),
          transfer('once-2', '2026-10-05', -100n, 'Once'),
          transfer('old-1', '2026-09-06', -200n, 'Old'),
          transfer('old-2', '2026-10-06', -200n, 'Old'),
        );
        await add(
          savings,
          transfer('elsewhere', '2026-11-03', -15_000n),
          transfer('kept-1', '2026-09-07', 300n, 'Kept'),
          transfer('kept-2', '2026-10-07', 300n, 'Kept'),
        );
        await sql`update bookings set currency = 'USD' where id = 'dollars'`;
        // Bookings of a shared account and from more than two years before the month teach nothing.
        const bob = await member(server, 'bob');
        const shared = await seedSavings(sql, bob.userId, 'shared');
        await sql`insert into account_access (account_id, user_id, role) values (${shared}, ${alice.userId}, 'viewer')`;
        await add(shared, { id: 'seen', counterparty: 'Seen Shop', day: '2026-10-01', amountMinor: -100n });
        await add(
          giro,
          { id: 'too-old', counterparty: 'Ancient Shop', day: '2024-11-30', amountMinor: -100n },
          { id: 'oldest', counterparty: 'Oldest Shop', day: '2024-12-01', amountMinor: -100n },
        );
        for (const [booking, own] of [
          ['once-1', once],
          ['old-1', old],
          ['old-2', old],
          ['kept-1', kept],
          ['kept-2', kept],
        ] as const)
          await tag(sql, alice, own, booking);
        await tag(sql, alice, once, 'once-2', 'model');
        await chosen(fixture, ['taken-off'], goal);
        await chosen(fixture, ['taken-off'], null);
        await changed(server, alice, old, { archived: true });

        const ended = server.app.goalTagger.afterSync([alice.userId]);
        const asked = await held.nextCall();
        // Nothing that no goal may take is asked about, and the archived goal teaches nothing.
        const shops = Array.from({ length: 20 }, (_, index) => `shop-${index}`);
        expect([...asked.bookingIds].sort()).toEqual(
          ['first-day', 'for-kept', 'for-old', 'for-once', 'taken-off', 'unsure', ...shops].sort(),
        );
        expect([...new Set(asked.examples.map(({ label }) => label))].sort()).toEqual([goal, once, kept, 'none'].sort());
        const payees = new Set(asked.examples.map(({ payee }) => payee));
        expect(['seen shop', 'ancient shop', 'oldest shop'].map((payee) => payees.has(payee))).toEqual([false, false, true]);
        // A booking taken off a goal teaches that it belongs to none, although it reads like the tagged ones.
        expect(
          asked.examples.filter(({ label, text, size }) => label === 'none' && text === 'jane doe holiday' && size === 14),
        ).toHaveLength(1);
        const others: Record<string, string> = { 'for-once': once, 'for-old': old, 'for-kept': kept };
        asked.answer((id) => ({
          label: id.startsWith('shop') ? 'none' : (others[id] ?? goal),
          confidence: id === 'unsure' ? 0.699 : id === 'first-day' ? 0.7 : 1,
        }));
        await ended;
        expect(await tagsOf(fixture)).toEqual({ 'first-day': goal, 'once-2': once });
      },
      { goalModel: held.model },
    );
  });

  test('the rule tags instead while there are 19 other payees and when the model does not answer', async () => {
    const held = heldGoalModel();
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, add } = fixture;
        const goal = await seedHoliday(fixture);
        await seedShops(fixture, giro, 19);
        // Neither a second booking of a shop nor one that waits for its tag is another payee.
        await add(giro, { id: 'again', counterparty: 'Bakery Northfield 2', day: '2026-11-05', amountMinor: -500n });
        await add(giro, transfer('same-1', '2026-11-03', -15_000n), transfer('changed-amount', '2026-11-04', -40_000n));
        expect(await matched(server, alice, goal)).toBe(1);
        expect(held.asked).toHaveLength(0);
        expect(await tagsOf(fixture, 'rule')).toEqual({ 'same-1': goal });

        await add(giro, { id: 'twentieth', counterparty: 'Optician Southgate', day: '2026-11-06', amountMinor: -100n });
        await add(giro, transfer('same-2', '2026-11-07', -15_000n));
        await expectAnswer(await call(server, 'POST', `/api/goals/${goal}/match`, alice.cookie), 202);
        (await held.nextCall()).answer('unavailable');
        expect(await endedMatch(server, alice, goal)).toBe(1);
        expect(await tagsOf(fixture, 'rule')).toEqual({ 'same-1': goal, 'same-2': goal });
        expect(await tagsOf(fixture)).toEqual({});

        // The model does not answer a server that stops either, and then nothing tags.
        await add(giro, transfer('same-3', '2026-11-08', -15_000n));
        await expectAnswer(await call(server, 'POST', `/api/goals/${goal}/match`, alice.cookie), 202);
        await held.nextCall();
        await server.app.modelRuns.stop(5_000);
        expect(await endedMatch(server, alice, goal)).toBeNull();
        expect(await tagsOf(fixture, 'rule')).toEqual({ 'same-1': goal, 'same-2': goal });
      },
      { goalModel: held.model },
    );
  });

  test('what the user does while the model works stays', async () => {
    const held = heldGoalModel();
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, add } = fixture;
        await seedShops(fixture, giro);
        const goal = await seedHoliday(fixture);
        const other = await created(server, alice, { ...fund, name: 'Other' });
        const archived = await created(server, alice, { ...fund, name: 'Archived' });
        await add(giro, transfer('own-1', '2026-09-05', -200n, 'Own'), transfer('own-2', '2026-10-05', -200n, 'Own'));
        await chosen(fixture, ['own-1', 'own-2'], archived);
        const open = ['moved', 'taken-off', 'left', 'for-archived'];
        await add(giro, ...open.map((id) => transfer(id, '2026-11-03', -15_000n)));

        const ended = server.app.goalTagger.afterSync([alice.userId]);
        const asked = await held.nextCall();
        await chosen(fixture, ['moved'], other);
        await chosen(fixture, ['taken-off'], goal);
        await chosen(fixture, ['taken-off'], null);
        await changed(server, alice, archived, { archived: true });
        asked.answer((id) => ({ label: id === 'for-archived' ? archived : open.includes(id) ? goal : 'none', confidence: 1 }));
        await ended;
        expect(await tagsOf(fixture)).toEqual({ left: goal });
        expect(await tagsOf(fixture, 'user')).toMatchObject({ moved: other });
      },
      { goalModel: held.model },
    );
  });

  test('one waiting run takes all goals the user asks about, and each goal gets its own number and no other goal a tag', async () => {
    const held = heldGoalModel();
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, add } = fixture;
        await seedShops(fixture, giro);
        const holiday = await seedHoliday(fixture);
        const [car, house] = [
          await created(server, alice, { ...fund, name: 'Car' }),
          await created(server, alice, { ...fund, name: 'House' }),
        ];
        for (const [name, goal] of [
          ['Car', car],
          ['House', house],
        ] as const) {
          await add(giro, transfer(`${name}-1`, '2026-09-05', -300n, name), transfer(`${name}-2`, '2026-10-05', -300n, name));
          await chosen(fixture, [`${name}-1`, `${name}-2`], goal);
          await add(giro, transfer(`${name}-3`, '2026-11-05', -300n, name));
        }
        await add(giro, transfer('Holiday-3', '2026-11-03', -15_000n), transfer('Holiday-4', '2026-11-04', -15_000n));
        const goalOf = (id: string) => ({ Car: car, House: house, Holiday: holiday })[id.split('-')[0] ?? ''] ?? 'none';
        const answer = (id: string) => ({ label: goalOf(id), confidence: 1 });
        const request = async (goal: string) => expectAnswer(await call(server, 'POST', `/api/goals/${goal}/match`, alice.cookie), 202);
        const state = async (goal: string) => (await call(server, 'GET', `/api/goals/${goal}/match`, alice.cookie)).json();

        expect(await state(holiday)).toEqual({ running: false, tagged: null });
        await request(car.toUpperCase());
        const first = await held.nextCall();
        await request(holiday);
        await request(car);
        await request(holiday);
        expect(await state(holiday.toUpperCase())).toEqual({ running: true, tagged: null });
        first.answer(answer);
        const second = await held.nextCall();
        // The first run tagged for the goal, but the one that was asked for after it still goes on.
        expect(await tagsOf(fixture)).toEqual({ 'Car-3': car });
        expect(await state(car)).toEqual({ running: true, tagged: null });
        second.answer(answer);
        expect([await endedMatch(server, alice, holiday), await endedMatch(server, alice, car)]).toEqual([2, 0]);
        expect(await state(house)).toEqual({ running: false, tagged: null });
        expect(await tagsOf(fixture)).toEqual({ 'Car-3': car, 'Holiday-3': holiday, 'Holiday-4': holiday });
        expect(held.asked).toHaveLength(2);

        const bob = await member(server, 'bob');
        for (const id of [holiday, missing, 'not-an-id'])
          await expectAnswer(await call(server, 'GET', `/api/goals/${id}/match`, bob.cookie), 404, 'notFound');
      },
      { goalModel: held.model },
    );
  });

  test('a run that cannot be stored ends without a number, writes one line and holds up nobody', async () => {
    const held = heldGoalModel();
    const lines: string[] = [];
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, add } = fixture;
        const { app, sql } = server;
        await seedShops(fixture, giro);
        const goal = await seedHoliday(fixture);
        await add(giro, transfer('next', '2026-11-03', -15_000n));
        const impatient = new PostgresGoalTaggingWrites(app.db, { lockTimeoutMs: 100 });
        const store = app.goalTaggingWrites.store;
        app.goalTaggingWrites.store = impatient.store.bind(impatient);
        try {
          await sql.begin(async (holder) => {
            await expectAnswer(await call(server, 'POST', `/api/goals/${goal}/match`, alice.cookie), 202);
            const asked = await held.nextCall();
            await holder`select 1 from users where id = ${alice.userId} for update`;
            asked.answer(() => ({ label: goal, confidence: 1 }));
            for (let attempt = 0; attempt < 500 && app.goalTagger.matchOf(goal).running; attempt += 1) await Bun.sleep(10);
            expect(app.goalTagger.matchOf(goal)).toEqual({ running: false, tagged: null });
          });
        } finally {
          app.goalTaggingWrites.store = store;
        }
        expect(lines).toEqual([goalRunNotSaved]);
        expect(await tagsOf(fixture)).toEqual({});
      },
      { goalModel: held.model, log: (line) => lines.push(line) },
    );
  });

  test('tags that the user takes away while the model works no longer count for what it may tag', async () => {
    const held = heldGoalModel();
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, add } = fixture;
        await seedShops(fixture, giro);
        const emptied = await seedHoliday(fixture);
        const later = await created(server, alice, { ...fund, name: 'Later' });
        await add(
          giro,
          ...['2026-08-05', '2026-09-05', '2026-10-05'].map((day, index) => transfer(`later-${index}`, day, -200n, 'Later')),
          transfer('for-emptied', '2026-11-03', -15_000n),
          transfer('before-later', '2026-08-06', -200n, 'Later'),
          transfer('for-later', '2026-11-05', -200n, 'Later'),
        );
        await chosen(fixture, ['later-0', 'later-1', 'later-2'], later);

        const ended = server.app.goalTagger.afterSync([alice.userId]);
        const asked = await held.nextCall();
        expect(asked.bookingIds).toEqual(expect.arrayContaining(['for-emptied', 'before-later', 'for-later']));
        await chosen(fixture, ['tag-1', 'later-0'], null);
        asked.answer((id) => ({ label: id === 'for-emptied' ? emptied : id.endsWith('later') ? later : 'none', confidence: 1 }));
        await ended;
        expect(await tagsOf(fixture)).toEqual({ 'for-later': later });
      },
      { goalModel: held.model },
    );
  });

  test('the rule has its turn in the queue as the model does, and gives up on a user whose row stays locked', async () => {
    const lines: string[] = [];
    await withAccounts(
      async (fixture) => {
        const { server, alice, giro, add } = fixture;
        const { app, sql } = server;
        const goal = await seedHoliday(fixture);
        await add(giro, transfer('next', '2026-11-03', -15_000n));
        const impatient = new PostgresGoalRule(app.db, { lockTimeoutMs: 500 });
        const match = app.goalRule.match;
        app.goalRule.match = impatient.match.bind(impatient);
        let followed = false;
        try {
          await sql.begin(async (holder) => {
            await holder`select 1 from users where id = ${alice.userId} for update`;
            app.goalTagger.match(alice.userId, goal);
            void app.modelRuns.add(async () => {
              followed = true;
            });
            await waitingForLocks(sql, 1);
            const whileWaiting = followed;
            for (let attempt = 0; attempt < 500 && app.goalTagger.matchOf(goal).running; attempt += 1) await Bun.sleep(10);
            expect(whileWaiting).toBe(false);
            expect(app.goalTagger.matchOf(goal)).toEqual({ running: false, tagged: null });
          });
        } finally {
          app.goalRule.match = match;
        }
        expect(lines).toEqual([goalRunNotSaved]);
        expect(await matched(server, alice, goal)).toBe(1);
        expect(followed).toBe(true);
        await expectAnswer(await call(server, 'DELETE', `/api/goals/${goal}`, alice.cookie), 204);
        expect(app.goalTagger.matchOf(goal)).toEqual({ running: false, tagged: null });
      },
      { log: (line) => lines.push(line) },
    );
  });
});
