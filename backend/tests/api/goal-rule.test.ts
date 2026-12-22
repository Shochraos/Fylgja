import { describe, expect, spyOn, test } from 'bun:test';
import type { SQL } from 'bun';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import type { ApiServer } from '../fixtures/api-server';
import { createdLogin, settled, trackedAccount, member as userOf, withBankHarness } from '../fixtures/bank-login-api';
import { changed, created, fund, listed, onAccount, onBalance, seedSavings } from '../fixtures/goal-data';
import { call, expectAnswer, missing } from '../fixtures/manual-api';
import { type Member, member } from '../fixtures/net-worth-data';
import { seedBookings, seedRun } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

async function tagged(server: ApiServer, user: Member, bookings: readonly string[], goalId: string | null): Promise<void> {
  await expectAnswer(await call(server, 'PUT', '/api/goals/tags', user.cookie, { bookings, goalId }), 204);
}

async function matched(server: ApiServer, user: Member, goalId: string): Promise<number> {
  const response = await call(server, 'POST', `/api/goals/${goalId}/match`, user.cookie);
  const text = await response.text();
  expect(`${response.status} ${text}`).toMatch(/^200 \{"tagged":\d+\}$/);
  return (JSON.parse(text) as { tagged: number }).tagged;
}

const through = '2026-01-05';

async function ruleTagged(sql: SQL, userId: string, bookings: readonly string[]): Promise<number[]> {
  const rows: { booking_id: string }[] = await sql`select booking_id from goal_bookings where user_id = ${userId} and source = 'rule'`;
  return rows.map(({ booking_id }) => bookings.indexOf(booking_id)).sort();
}

describe.skipIf(!databaseAvailable)('automatic goal tags', () => {
  const shared = sharedServer();

  test('a match tags what the hand-made tags know, never what the user took off, and leaves a double match alone', async () => {
    const server = shared();
    const alice = await member(server, 'rule-alice');
    const savings = await seedSavings(server.sql, alice.userId, 'rule-savings');
    const ids = await seedBookings(server.sql, savings, [
      { bookingDate: '2026-08-15', amountMinor: 10_000n },
      { bookingDate: '2026-09-15', amountMinor: 10_000n },
      { bookingDate: '2026-10-15', amountMinor: 10_000n },
      { bookingDate: '2026-11-15', amountMinor: 12_000n },
      { bookingDate: '2026-11-16', amountMinor: 12_001n },
      { bookingDate: '2026-11-17', amountMinor: -10_000n },
      { bookingDate: '2026-12-02', amountMinor: 9_000n },
      { bookingDate: '2026-11-20', amountMinor: -5_000n },
      { bookingDate: '2026-11-25', amountMinor: -5_000n },
      { bookingDate: '2026-11-30', amountMinor: -5_000n },
    ]);
    const [, first = '', second = '', , , , taken = ''] = ids;
    const holiday = await created(server, alice, onAccount(savings));
    await tagged(server, alice, [first], holiday);
    expect(await matched(server, alice, holiday)).toBe(0);
    await tagged(server, alice, [second], holiday);
    expect(await matched(server, alice, holiday.toUpperCase())).toBe(2);
    expect(await ruleTagged(server.sql, alice.userId, ids)).toEqual([3, 6]);
    expect((await listed(server, alice))[0]).toMatchObject({ tags: { user: 2, rule: 2 }, rule: 'active', savedMinor: '46000' });

    await tagged(server, alice, [taken], null);
    expect(await matched(server, alice, holiday)).toBe(0);
    await changed(server, alice, holiday, { archived: true });
    await expectAnswer(await call(server, 'POST', `/api/goals/${holiday}/match`, alice.cookie), 400, 'goalMismatch');
    await changed(server, alice, holiday, { archived: false });
    expect(await matched(server, alice, holiday)).toBe(0);

    const [oldest = '', , , latest = ''] = ids;
    await tagged(server, alice, [latest], null);
    const other = await created(server, alice, fund);
    await tagged(server, alice, [oldest, latest], other);
    await server.sql`delete from goal_rejections where user_id = ${alice.userId}`;
    for (const goal of [holiday, other]) expect(await matched(server, alice, goal)).toBe(0);
    await changed(server, alice, other, { archived: true });
    expect(await matched(server, alice, holiday)).toBe(1);
    expect(await ruleTagged(server.sql, alice.userId, ids)).toEqual([6]);

    // A match for one goal leaves what another goal knows to that goal.
    const fees = await created(server, alice, { ...fund, name: 'Fees' });
    await tagged(server, alice, ids.slice(7, 9), fees);
    expect(await matched(server, alice, holiday)).toBe(0);
    expect(await ruleTagged(server.sql, alice.userId, ids)).toEqual([6]);
    expect(await matched(server, alice, fees)).toBe(1);
    expect(await ruleTagged(server.sql, alice.userId, ids)).toEqual([6, 9]);

    const balance = await created(server, alice, onBalance(savings));
    await expectAnswer(await call(server, 'POST', `/api/goals/${balance}/match`, alice.cookie), 400, 'goalMismatch');
    const bob = await member(server, 'rule-bob');
    for (const id of [holiday, missing, 'not-an-id'])
      await expectAnswer(await call(server, 'POST', `/api/goals/${id}/match`, bob.cookie), 404, 'notFound');
  });

  test('a match tags more bookings than one statement can bind', async () => {
    const server = shared();
    const alice = await member(server, 'many-alice');
    const savings = await seedSavings(server.sql, alice.userId, 'many-savings');
    const ids = await seedBookings(server.sql, savings, [
      { bookingDate: '2026-09-15', amountMinor: 10_000n },
      { bookingDate: '2026-10-15', amountMinor: 10_000n },
    ]);
    const runId = await seedRun(server.sql, savings);
    await server.sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
        occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      select 'many-' || n, ${savings}, '2026-11-15', '2026-11-15', 10000, 'EUR', 'booked', 'text', 'many', n, 'text', 'reference',
        ${runId}, ${runId}, now() from generate_series(1, 17000) as n`;
    const goal = await created(server, alice, onAccount(savings));
    await tagged(server, alice, ids, goal);
    expect(await matched(server, alice, goal)).toBe(17_000);
  }, 20_000);

  test("a sync tags the next payment to each owner's goal before its run is recorded as finished, also after one owner's failed", async () => {
    await withBankHarness(async (harness) => {
      const { app, sql } = harness.server;
      const alice = await userOf(harness, 'alice');
      const bob = await userOf(harness, 'bob');
      const carol = await userOf(harness, 'carol');
      const login = await createdLogin(harness, alice.cookie);
      const account = await trackedAccount(harness, login.id, alice.id);
      for (const user of [bob, carol])
        await sql`insert into account_access (account_id, user_id, role) values (${account.id}, ${user.id}, 'owner')`;
      const ids = await seedBookings(sql, account.id, [
        { bookingDate: '2025-11-06', amountMinor: -1300n },
        { bookingDate: '2025-12-06', amountMinor: -1300n },
      ]);
      await sql`insert into sync_state (account_id, window_from, window_to, through, updated_at)
        values (${account.id}, '2025-11-01', ${through}, ${through}, now())`;
      await sql`insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
        select ${account.id}, 'booked', 10000, 'EUR', '2026-01-06T06:00:00Z', max(id) from sync_runs where account_id = ${account.id}`;
      await sql`update bookings set counterparty = 'Fixture Merchant 4711' where account_id = ${account.id}`;
      for (const user of [alice, bob, carol]) {
        const goal = (await (await harness.call('POST', '/api/goals', user.cookie, fund)).json()) as { id: string };
        const saved = await harness.call('PUT', '/api/goals/tags', user.cookie, { bookings: ids, goalId: goal.id });
        expect(saved.status).toBe(204);
      }
      // The owners are tagged in the order of their IDs, so the first one fails before the others' turn.
      const [failing = '', ...others] = [alice.id, bob.id, carol.id].sort();
      const match = app.goalRule.match.bind(app.goalRule);
      const matching = spyOn(app.goalRule, 'match').mockImplementation((userId, goalId) =>
        userId === failing ? Promise.reject(new Error('tagging failed')) : match(userId, goalId),
      );
      const byRule = () =>
        sql`select user_id, count(*)::int as n from goal_bookings where source = 'rule' group by user_id order by user_id`;
      const atFinish: unknown[] = [];
      const finish = app.loginRuns.finish.bind(app.loginRuns);
      const finishing = spyOn(app.loginRuns, 'finish').mockImplementation(async (...run) => {
        atFinish.push(await byRule());
        await finish(...run);
      });
      try {
        const window = { accountKey: fakeIng.accountKey, ...syncWindow(through, accountDay(fakeNow())) };
        harness.use(fakeIngBank('initial', 'mt940', window).exchange);
        expect((await harness.call('POST', `/api/bank-logins/${login.id}/sync`, alice.cookie)).status).toBe(202);
        expect((await settled(harness, login.id, alice.cookie)).lastRun).toMatchObject({ result: 'complete', reason: null });
      } finally {
        finishing.mockRestore();
        matching.mockRestore();
      }
      expect(atFinish).toEqual([others.map((user_id) => ({ user_id, n: 2 }))]);
    });
  });
});
