import { describe, expect, spyOn, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { RunQueue } from '../../src/ml/run-queue';
import { PostgresSortingWrites } from '../../src/storage/postgres-sorting-writes';
import { CategorySorter, runNotSaved } from '../../src/sync-jobs/category-sorter';
import { goalRunNotSaved } from '../../src/sync-jobs/goal-tagger';
import type { ApiServerOptions } from '../fixtures/api-server';
import { type BankHarness, createdLogin, type Member, member, settled, trackedAccount, withBankHarness } from '../fixtures/bank-login-api';
import { fund } from '../fixtures/goal-data';
import { heldGoalModel } from '../fixtures/held-goal-model';
import { heldModel } from '../fixtures/held-model';
import { seedBankAccount } from '../fixtures/net-worth-data';
import { seedBookings } from '../fixtures/read-api-data';
import { assignmentsOf, seedAssigned, seedCategory, seedSortedPayees, suggestionsOf } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';

const through = '2026-01-05';

const complete = { result: 'complete', reason: null };

interface Synced {
  readonly harness: BankHarness;
  readonly alice: Member;
  readonly bob: Member;
  readonly carol: Member;
  /** Two bookings, stored before the sync, of the payee whose two new bookings the first sync reads. */
  readonly older: readonly [string, string];
  readonly sync: () => Promise<Record<string, unknown> | null>;
}

/** A joint account of three owners, on Alice's bank login. */
function withJointAccount(run: (fixture: Synced) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  return withBankHarness(async (harness) => {
    const { sql } = harness.server;
    const [alice, bob, carol] = [await member(harness, 'alice'), await member(harness, 'bob'), await member(harness, 'carol')];
    const login = await createdLogin(harness, alice.cookie);
    const { id: accountId } = await trackedAccount(harness, login.id, alice.id);
    for (const user of [bob, carol])
      await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${user.id}, 'owner')`;
    const [first = '', second = ''] = await seedBookings(sql, accountId, [
      { bookingDate: '2025-11-06', amountMinor: -1300n },
      { bookingDate: '2025-12-06', amountMinor: -1300n },
    ]);
    await sql`update bookings set counterparty = 'Fixture Merchant 4711' where account_id = ${accountId}`;
    await sql`insert into sync_state (account_id, window_from, window_to, through, updated_at)
      values (${accountId}, '2025-11-01', ${through}, ${through}, now())`;
    await sql`insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
      select ${accountId}, 'booked', 10000, 'EUR', '2026-01-06T06:00:00Z', max(id) from sync_runs where account_id = ${accountId}`;
    const sync = async () => {
      const [state]: { through: string }[] = await sql`select through::text from sync_state where account_id = ${accountId}`;
      const window = { accountKey: fakeIng.accountKey, ...syncWindow(state?.through ?? null, accountDay(fakeNow())) };
      harness.use(fakeIngBank(state?.through === through ? 'initial' : 'empty', 'mt940', window).exchange);
      expect((await harness.call('POST', `/api/bank-logins/${login.id}/sync`, alice.cookie)).status).toBe(202);
      return (await settled(harness, login.id, alice.cookie)).lastRun;
    };
    await run({ harness, alice, bob, carol, older: [first, second], sync });
  }, options);
}

async function rowsOf({ harness }: Synced, user: Member): Promise<{ automatic: unknown[]; suggested: unknown[] }> {
  const { sql } = harness.server;
  const automatic = (await assignmentsOf(sql, user.id)).filter(({ source }) => source !== 'user');
  return {
    automatic: automatic.map(({ category_id, source }) => ({ category_id, source })),
    suggested: await suggestionsOf(sql, user.id),
  };
}

const nothing = { automatic: [], suggested: [] };

async function ended(running: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500 && running(); attempt += 1) await Bun.sleep(10);
  expect(running()).toBe(false);
}

describe.skipIf(!databaseAvailable)('goal tags and sorting after a sync', () => {
  test("a known payee's new bookings have each owner's own category before the run is recorded as finished, an older one a suggestion", async () => {
    await withJointAccount(async (fixture) => {
      const { harness, alice, bob, carol, older, sync } = fixture;
      const { app, sql } = harness.server;
      const [food, fun, rent] = [
        await seedCategory(sql, alice.id, 'Food'),
        await seedCategory(sql, bob.id, 'Fun'),
        await seedCategory(sql, carol.id, 'Rent'),
      ];
      await seedAssigned(sql, alice.id, older[0], food, 'user');
      await seedAssigned(sql, bob.id, older[1], fun, 'user');
      await seedAssigned(sql, carol.id, older[0], rent, 'user');
      expect(await app.sortingWrites.setEnabled(carol.id, false)).toBe('done');
      const atFinish: unknown[] = [];
      const finish = app.loginRuns.finish.bind(app.loginRuns);
      const finishing = spyOn(app.loginRuns, 'finish').mockImplementation(async (...run) => {
        for (const user of [alice, bob, carol]) atFinish.push(await rowsOf(fixture, user));
        await finish(...run);
      });
      try {
        expect(await sync()).toMatchObject(complete);
      } finally {
        finishing.mockRestore();
      }
      const sorted = (category_id: string, booking_id: string) => ({
        automatic: [1, 2].map(() => ({ category_id, source: 'payee' })),
        suggested: [{ booking_id, category_id }],
      });
      expect(atFinish).toEqual([sorted(food, older[1]), sorted(fun, older[0]), nothing]);
      expect(await app.sortingReads.status(alice.id)).toMatchObject({ model: 'notEnough', set: 2, suggested: 1 });
      expect(await app.sortingReads.status(carol.id)).toMatchObject({ enabled: false, ranAt: null });
    });
  });

  test('a model that takes longer than the sync waits lets the run finish and still sorts afterwards, and is not asked for an owner who switched off', async () => {
    const held = heldModel();
    await withJointAccount(
      async (fixture) => {
        const { harness, alice, carol, sync } = fixture;
        const { app, sql } = harness.server;
        const [food, rent] = [await seedCategory(sql, alice.id, 'Food'), await seedCategory(sql, alice.id, 'Rent')];
        const sorted = (user: Member, first: string, second: string) =>
          seedBankAccount(sql, user.id, { loginId: null, key: `sorted-${user.id}` }).then((id) =>
            seedSortedPayees(sql, user.id, id, first, second),
          );
        await sorted(alice, food, rent);
        await sorted(carol, await seedCategory(sql, carol.id, 'Food'), await seedCategory(sql, carol.id, 'Rent'));
        expect(await app.sortingWrites.setEnabled(carol.id, false)).toBe('done');
        expect(await sync()).toMatchObject(complete);
        expect(app.sorter.running(alice.id)).toBe(true);
        expect(await rowsOf(fixture, alice)).toEqual(nothing);
        (await held.nextCall(1)).answer(rent);
        await ended(() => app.sorter.running(alice.id) || app.sorter.running(carol.id));
        expect(held.asked).toHaveLength(1);
        const { automatic, suggested } = await rowsOf(fixture, alice);
        expect(automatic).toEqual([1, 2].map(() => ({ category_id: rent, source: 'model' })));
        expect(suggested).toHaveLength(2);
        expect(await app.sortingReads.status(alice.id)).toMatchObject({ model: 'sets', set: 2, suggested: 2 });
      },
      { categoryModel: held.model, modelWaitMs: 50 },
    );
  });

  test('a goal run that takes longer than the sync waits lets the sync finish, and tags and lets the sorting follow afterwards', async () => {
    const held = heldGoalModel();
    await withJointAccount(
      async ({ harness, alice, bob, older, sync }) => {
        const { app, sql } = harness.server;
        const food = await seedCategory(sql, alice.id, 'Food');
        await seedAssigned(sql, alice.id, older[0], food, 'user');
        const shops = await seedBankAccount(sql, alice.id, { loginId: null, key: 'shops' });
        await seedSortedPayees(sql, alice.id, shops, food, food);
        const created = await harness.call('POST', '/api/goals', alice.cookie, fund);
        const { id: goalId } = (await created.json()) as { id: string };
        expect((await harness.call('PUT', '/api/goals/tags', alice.cookie, { bookings: older, goalId })).status).toBe(204);

        expect(await sync()).toMatchObject(complete);
        expect(await app.sortingReads.status(alice.id)).toMatchObject({ ranAt: null });
        const asked = await held.nextCall();
        expect(asked.bookingIds).toHaveLength(2);
        asked.answer(() => ({ label: goalId, confidence: 1 }));
        await ended(() => app.sorter.running(alice.id) || app.sorter.running(bob.id));
        expect(
          await sql`select source, count(*)::int as n from goal_bookings where user_id = ${alice.id} group by source order by source`,
        ).toEqual([
          { source: 'model', n: 2 },
          { source: 'user', n: 2 },
        ]);
        expect(await app.sortingReads.status(alice.id)).toMatchObject({ ranAt: fakeNow(), set: 2 });
        expect(held.asked).toHaveLength(1);
      },
      { goalModel: held.model, modelWaitMs: 50 },
    );
  });

  test('neither a run that cannot be saved nor goal tagging that fails stops the other or changes the sync', async () => {
    const lines: string[] = [];
    await withJointAccount(
      async (fixture) => {
        const { harness, alice, bob, older, sync } = fixture;
        const { app, sql } = harness.server;
        const food = await seedCategory(sql, alice.id, 'Food');
        await seedAssigned(sql, alice.id, older[0], food, 'user');
        const tagging = spyOn(app.goalTaggingReads, 'input').mockRejectedValue(new Error('booking text'));
        const store = app.sortingWrites.store.bind(app.sortingWrites);
        const storing = spyOn(app.sortingWrites, 'store').mockImplementation((userId, ...run) =>
          userId === alice.id ? Promise.reject(new Error('booking text')) : store(userId, ...run),
        );
        try {
          expect(await sync()).toMatchObject(complete);
          expect(tagging.mock.calls.map(([userId]) => userId).sort()).toEqual([alice.id, bob.id, fixture.carol.id].sort());
        } finally {
          storing.mockRestore();
          tagging.mockRestore();
        }
        expect([app.sorter.failed(alice.id), app.sorter.failed(bob.id)]).toEqual([true, false]);
        expect(lines).toEqual([goalRunNotSaved, goalRunNotSaved, goalRunNotSaved, runNotSaved]);
        expect((await app.sortingReads.status(bob.id)).ranAt).toEqual(fakeNow());

        expect(await sync()).toMatchObject(complete);
        expect(app.sorter.failed(alice.id)).toBe(false);
        expect((await rowsOf(fixture, alice)).suggested).toHaveLength(3);
      },
      { log: (line) => lines.push(line) },
    );
  });

  test('a sync whose newest run before it is unknown only suggests', async () => {
    await withJointAccount(async (fixture) => {
      const { harness, alice, older, sync } = fixture;
      const { app, sql } = harness.server;
      const food = await seedCategory(sql, alice.id, 'Food');
      await seedAssigned(sql, alice.id, older[0], food, 'user');
      const reading = spyOn(app.sortingReads, 'newestRun').mockRejectedValue(new Error('unreadable'));
      try {
        expect(await sync()).toMatchObject(complete);
      } finally {
        reading.mockRestore();
      }
      const { automatic, suggested } = await rowsOf(fixture, alice);
      expect(automatic).toEqual([]);
      expect(suggested).toHaveLength(3);
    });
  });

  test('a run whose user is locked fails with its line instead of holding up the runs of the others', async () => {
    const lines: string[] = [];
    await withJointAccount(async ({ harness, alice, bob }) => {
      const { app, sql } = harness.server;
      const sorter = new CategorySorter({
        reads: app.sortingReads,
        writes: new PostgresSortingWrites(app.db, { lockTimeoutMs: 100 }),
        model: heldModel().model,
        queue: new RunQueue(),
        clock: fakeNow,
        log: (line) => lines.push(line),
      });
      await sql.begin(async (holder) => {
        await holder`select 1 from users where id = ${alice.id} for update`;
        for (const user of [alice, bob]) sorter.sortOlder(user.id);
        await ended(() => sorter.running(alice.id) || sorter.running(bob.id));
      });
      expect([sorter.failed(alice.id), sorter.failed(bob.id), lines]).toEqual([true, false, [runNotSaved]]);
      const ranAt = async (user: Member) => (await app.sortingReads.status(user.id)).ranAt;
      expect([await ranAt(alice), await ranAt(bob)]).toEqual([null, fakeNow()]);
    });
  });
});
