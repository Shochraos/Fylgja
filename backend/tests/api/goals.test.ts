import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ApiServer } from '../fixtures/api-server';
import { seedUser } from '../fixtures/auth-users';
import { waitingForLocks } from '../fixtures/held-transaction-race';
import { lockWaits } from '../fixtures/lock-waits';
import { call, createdId, expectAnswer, missing, newAccount, putEntry, today, tomorrow } from '../fixtures/manual-api';
import { type Member, member, seedBankAccount, seedBankRead, seedLogin } from '../fixtures/net-worth-data';
import { grantViewer, type SeededBooking, seedBookings, signedIn } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

interface GoalJson {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly [key: string]: unknown;
}

const noFigures = {
  savedMinor: null,
  remainingMinor: null,
  thisMonthMinor: null,
  neededPerMonthMinor: null,
  paceMinor: null,
  shortfallMinor: null,
  reachMonth: null,
  planMinor: null,
};

const fund = { kind: 'elsewhere', currency: 'EUR', name: 'Fund', targetMinor: '100000', targetDay: null, startingMinor: '0' };

const savedMonthly: readonly SeededBooking[] = [
  { bookingDate: '2026-09-15', amountMinor: 10_000n },
  { bookingDate: '2026-10-15', amountMinor: 10_000n },
  { bookingDate: '2026-11-15', amountMinor: 10_000n },
  { bookingDate: '2026-12-02', amountMinor: 5_000n },
];

function onBalance(accountId: string, change: Record<string, unknown> = {}) {
  return { kind: 'balance', accountId, name: 'Buffer', targetMinor: '200000', targetDay: null, ...change };
}

function onAccount(accountId: string, change: Record<string, unknown> = {}) {
  return { kind: 'account', accountId, name: 'Holiday', targetMinor: '50000', targetDay: null, startingMinor: '5000', ...change };
}

async function created(server: ApiServer, user: Member, body: unknown): Promise<string> {
  return createdId(await call(server, 'POST', '/api/goals', user.cookie, body));
}

async function listed(server: ApiServer, user: Member): Promise<GoalJson[]> {
  const response = await call(server, 'GET', '/api/goals', user.cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { goals: GoalJson[] }).goals;
}

async function changed(server: ApiServer, user: Member, id: string, change: unknown): Promise<void> {
  await expectAnswer(await call(server, 'PATCH', `/api/goals/${id}`, user.cookie, change), 204);
}

async function refused(server: ApiServer, user: Member, id: string, change: unknown, status: number, reason: string): Promise<void> {
  await expectAnswer(await call(server, 'PATCH', `/api/goals/${id}`, user.cookie, change), status, reason);
}

/** A bank account read from 1 August to 3 December 2026 that closes at 1,000.00. */
async function seedSavings(sql: SQL, userId: string, key: string, currency = 'EUR'): Promise<string> {
  const loginId = await seedLogin(sql, userId, `${key}-login`);
  const accountId = await seedBankAccount(sql, userId, { loginId, key, currency });
  await seedBankRead(sql, accountId, {
    from: '2026-08-01',
    to: '2026-12-03',
    closingMinor: 100_000n,
    currentMinor: 100_000n,
    finishedAt: '2026-12-04T06:00:00Z',
  });
  return accountId;
}

async function tag(sql: SQL, user: Member, goalId: string, bookingId: string | undefined, source: 'user' | 'rule' = 'user'): Promise<void> {
  if (bookingId === undefined) throw new Error('no booking');
  await sql`insert into goal_bookings (user_id, booking_id, goal_id, source) values (${user.userId}, ${bookingId}, ${goalId}, ${source})`;
}

async function goalCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from savings_goals where user_id = ${userId}`;
  return row?.n ?? -1;
}

async function seedGoals(sql: SQL, userId: string, count: number): Promise<void> {
  await sql`
    insert into savings_goals (user_id, name, target_minor, currency, kind, starting_minor, created_day, created_at)
    select ${userId}, 'Seeded ' || g, 100, 'EUR', 'elsewhere', 0, ${today}, now() from generate_series(1, ${count}) as g`;
}

describe.skipIf(!databaseAvailable)('savings goals', () => {
  const shared = sharedServer();

  test('a goal on a bank balance and one on a manual balance answer their figures', async () => {
    const server = shared();
    const alice = await member(server, 'balance-alice');
    const bank = await seedSavings(server.sql, alice.userId, 'balance-savings');
    await seedBookings(server.sql, bank, savedMonthly);
    const cash = await newAccount(server, alice.cookie, { displayName: 'Jar' });
    for (const [day, amountMinor] of [
      ['2026-11-30', '40000'],
      ['2026-12-01', '50000'],
    ] as const)
      await expectAnswer(await putEntry(server, alice.cookie, cash, day, { amountMinor }), 204);
    const buffer = await created(server, alice, onBalance(bank.toUpperCase(), { targetDay: '2027-03-31' }));
    const jar = await created(server, alice, onBalance(cash.toUpperCase(), { name: ' Jar goal ', targetMinor: '45000' }));
    await server.sql`update savings_goals set created_day = '2026-08-15' where id = ${buffer}`;

    // 65,000 on 14 August; 108 of the 229 days to 31 March have passed on 30 November, where the balance was 95,000.
    expect(await listed(server, alice)).toEqual([
      {
        id: buffer,
        name: 'Buffer',
        kind: 'balance',
        currency: 'EUR',
        targetMinor: '200000',
        targetDay: '2027-03-31',
        startingMinor: '0',
        createdDay: '2026-08-15',
        archived: false,
        account: { id: bank, displayName: 'balance-savings', source: 'bank' },
        status: 'behind',
        savedMinor: '100000',
        remainingMinor: '100000',
        thisMonthMinor: '5000',
        neededPerMonthMinor: '26250',
        paceMinor: '10000',
        shortfallMinor: '65000',
        reachMonth: null,
        planMinor: '128668',
        tags: null,
        rule: null,
      },
      {
        id: jar,
        name: 'Jar goal',
        kind: 'balance',
        currency: 'EUR',
        targetMinor: '45000',
        targetDay: null,
        startingMinor: '0',
        createdDay: today,
        archived: false,
        account: { id: cash, displayName: 'Jar', source: 'manual' },
        ...noFigures,
        status: 'reached',
        savedMinor: '50000',
        remainingMinor: '0',
        thisMonthMinor: '10000',
        tags: null,
        rule: null,
      },
    ]);
  });

  test('tagged bookings count with their sign on an account and as payments for money kept elsewhere', async () => {
    const server = shared();
    const alice = await member(server, 'tagged-alice');
    const savings = await seedSavings(server.sql, alice.userId, 'tagged-savings');
    const checking = await seedSavings(server.sql, alice.userId, 'tagged-checking');
    const incoming = await seedBookings(server.sql, savings, savedMonthly);
    const outgoing = await seedBookings(server.sql, checking, [
      { bookingDate: '2026-10-20', amountMinor: -10_000n },
      { bookingDate: '2026-11-15', amountMinor: -10_000n },
      { bookingDate: '2026-11-20', amountMinor: -20_000n },
    ]);
    const holiday = await created(server, alice, onAccount(savings));
    await tag(server.sql, alice, holiday, incoming[2]);
    await tag(server.sql, alice, holiday, incoming[3], 'rule');
    const invested = await created(server, alice, { ...fund, name: 'Invested', targetDay: '2026-12-31' });
    // Both sides of one transfer between the user's own accounts cancel out.
    for (const booking of [incoming[1], outgoing[0], outgoing[2]]) await tag(server.sql, alice, invested, booking);

    const [first, second] = await listed(server, alice);
    expect(first).toMatchObject({
      id: holiday,
      account: { id: savings, displayName: 'tagged-savings', source: 'bank' },
      ...noFigures,
      status: 'open',
      savedMinor: '20000',
      remainingMinor: '30000',
      thisMonthMinor: '5000',
      paceMinor: '10000',
      reachMonth: '2027-03',
      tags: { user: 1, rule: 1 },
      rule: 'notEnoughTags',
    });
    // The first tag is in October, so the pace takes October and November.
    expect(second).toMatchObject({
      id: invested,
      account: null,
      ...noFigures,
      status: 'onTrack',
      savedMinor: '20000',
      remainingMinor: '80000',
      thisMonthMinor: '0',
      neededPerMonthMinor: '80000',
      paceMinor: '10000',
      tags: { user: 3, rule: 0 },
      rule: 'active',
    });
  });

  test('lists active goals before archived ones by name, and changes, archives, restores and deletes with uppercase ids', async () => {
    const server = shared();
    const alice = await member(server, 'edit-alice');
    const beta = await created(server, alice, { ...fund, name: 'beta' });
    const alpha = await created(server, alice, { ...fund, name: 'Alpha' });
    const gamma = await created(server, alice, { ...fund, name: 'Gamma' });
    await changed(server, alice, alpha.toUpperCase(), { archived: true });
    const names = async () => (await listed(server, alice)).map(({ name, archived }) => `${name} ${archived}`);
    expect(await names()).toEqual(['beta false', 'Gamma false', 'Alpha true']);
    await changed(server, alice, alpha, { archived: false });
    await changed(server, alice, beta, { name: 'Beta', targetMinor: '1000000000000', targetDay: today, startingMinor: '250' });
    const [, renamed] = await listed(server, alice);
    expect(renamed).toMatchObject({
      name: 'Beta',
      targetMinor: '1000000000000',
      targetDay: today,
      startingMinor: '250',
      savedMinor: '250',
    });
    await expectAnswer(await call(server, 'DELETE', `/api/goals/${gamma.toUpperCase()}`, alice.cookie), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/goals/${gamma}`, alice.cookie), 404, 'notFound');
    expect(await names()).toEqual(['Alpha false', 'Beta false']);
  });

  test('a passed target day stays only while it is unchanged', async () => {
    const server = shared();
    const alice = await member(server, 'day-alice');
    const goal = await created(server, alice, { ...fund, targetDay: tomorrow });
    await server.sql`update savings_goals set target_day = '2026-12-03' where id = ${goal}`;
    expect((await listed(server, alice))[0]).toMatchObject({ status: 'overdue', neededPerMonthMinor: null });
    await changed(server, alice, goal, { name: 'Later', targetDay: '2026-12-03' });
    await refused(server, alice, goal, { targetDay: '2026-12-02' }, 400, 'dayInvalid');
    await changed(server, alice, goal, { targetDay: null });
    await refused(server, alice, goal, { targetDay: '2026-12-03' }, 400, 'dayInvalid');
    expect((await listed(server, alice))[0]).toMatchObject({ name: 'Later', targetDay: null, status: 'open' });
  });

  test('each invalid field answers its reason and stores nothing', async () => {
    const server = shared();
    const alice = await member(server, 'invalid-alice');
    const bob = await member(server, 'invalid-bob');
    const foreign = await seedSavings(server.sql, bob.userId, 'invalid-foreign');
    const viewed = await seedSavings(server.sql, bob.userId, 'invalid-viewed');
    await grantViewer(server.sql, alice.userId, { accountId: viewed });
    const cash = await newAccount(server, alice.cookie, {});
    const cases: [unknown, number, string][] = [
      [{ ...fund, name: ' ' }, 400, 'nameInvalid'],
      [{ ...fund, targetMinor: '0' }, 400, 'amountInvalid'],
      [{ ...fund, targetMinor: '1000000000001' }, 400, 'amountInvalid'],
      [{ ...fund, targetMinor: 100 }, 400, 'amountInvalid'],
      [{ ...fund, startingMinor: '-1' }, 400, 'amountInvalid'],
      [{ ...fund, startingMinor: undefined }, 400, 'amountInvalid'],
      [{ ...fund, targetDay: '2026-12-03' }, 400, 'dayInvalid'],
      [{ ...fund, targetDay: '2027-02-29' }, 400, 'dayInvalid'],
      [{ ...fund, targetDay: '2100-01-01' }, 400, 'dayInvalid'],
      [{ ...fund, targetDay: undefined }, 400, 'dayInvalid'],
      [{ ...fund, currency: 'eur' }, 400, 'currencyInvalid'],
      [{ ...fund, kind: 'other' }, 400, 'invalidRequest'],
      [{ ...fund, accountId: cash }, 400, 'invalidRequest'],
      [onBalance(cash, { startingMinor: '1' }), 400, 'invalidRequest'],
      [onBalance('not-an-id'), 400, 'invalidRequest'],
      [onBalance(missing), 404, 'notFound'],
      [onBalance(foreign), 404, 'notFound'],
      [onBalance(viewed), 404, 'notFound'],
      [onAccount(cash), 404, 'notFound'],
    ];
    for (const [body, status, reason] of cases)
      await expectAnswer(await call(server, 'POST', '/api/goals', alice.cookie, body), status, reason);
    expect(await goalCount(server.sql, alice.userId)).toBe(0);

    const goal = await created(server, alice, onBalance(cash));
    const before = await listed(server, alice);
    await refused(server, alice, goal, {}, 400, 'invalidRequest');
    await refused(server, alice, goal, { kind: 'elsewhere' }, 400, 'invalidRequest');
    await refused(server, alice, goal, { startingMinor: '1' }, 400, 'invalidRequest');
    await refused(server, alice, goal, { name: 'Fine', targetMinor: '0' }, 400, 'amountInvalid');
    await refused(server, alice, goal, { accountId: viewed }, 404, 'notFound');
    expect(await listed(server, alice)).toEqual(before);
  });

  test("another user's, an unknown or a malformed goal answers notFound, also to a co-owner of its account", async () => {
    const server = shared();
    const alice = await member(server, 'foreign-alice');
    const bob = await member(server, 'foreign-bob');
    const joint = await seedSavings(server.sql, alice.userId, 'foreign-joint');
    await server.sql`insert into account_access (account_id, user_id, role) values (${joint}, ${bob.userId}, 'owner')`;
    const goal = await created(server, alice, onAccount(joint));
    const before = await listed(server, alice);
    expect(await listed(server, bob)).toEqual([]);
    for (const id of [goal, goal.toUpperCase(), missing, 'not-an-id']) {
      await refused(server, bob, id, { name: 'Mine' }, 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/goals/${id}`, bob.cookie), 404, 'notFound');
    }
    expect(await listed(server, alice)).toEqual(before);
  });

  test('a goal whose account is gone is unavailable until it gets another one in its currency', async () => {
    const server = shared();
    const alice = await member(server, 'gone-alice');
    const removed = await seedSavings(server.sql, alice.userId, 'gone-removed');
    const next = await seedSavings(server.sql, alice.userId, 'gone-next');
    const dollars = await seedSavings(server.sql, alice.userId, 'gone-dollars', 'USD');
    const cash = await newAccount(server, alice.cookie, { displayName: 'Jar' });
    const balance = await created(server, alice, onBalance(cash, { name: 'A balance' }));
    const account = await created(server, alice, onAccount(removed, { name: 'B account' }));
    const elsewhere = await created(server, alice, { ...fund, name: 'C elsewhere' });
    expect((await listed(server, alice))[0]).toMatchObject({ status: 'unavailable', account: { id: cash }, ...noFigures });

    await refused(server, alice, account, { accountId: next }, 400, 'invalidRequest');
    await changed(server, alice, account, { accountId: removed.toUpperCase() });
    await refused(server, alice, elsewhere, { accountId: next }, 400, 'invalidRequest');
    await expectAnswer(await call(server, 'DELETE', `/api/accounts/${removed}`, alice.cookie), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/manual-accounts/${cash}`, alice.cookie), 204);
    const [goneBalance, goneAccount] = await listed(server, alice);
    expect(goneBalance).toMatchObject({ status: 'unavailable', account: null, ...noFigures, tags: null, rule: null });
    expect(goneAccount).toMatchObject({
      status: 'unavailable',
      account: null,
      ...noFigures,
      tags: { user: 0, rule: 0 },
      rule: 'notEnoughTags',
    });

    const jar = await newAccount(server, alice.cookie, { displayName: 'Jar 2' });
    await refused(server, alice, account, { accountId: jar }, 404, 'notFound');
    for (const goal of [balance, account]) {
      await refused(server, alice, goal, { accountId: dollars }, 400, 'currencyInvalid');
      await changed(server, alice, goal, { accountId: next.toUpperCase() });
    }
    const repaired = await listed(server, alice);
    expect(repaired.slice(0, 2).map(({ status, savedMinor }) => [status, savedMinor])).toEqual([
      ['open', '100000'],
      ['open', '5000'],
    ]);
    await changed(server, alice, balance, { accountId: jar });
    expect((await listed(server, alice))[0]).toMatchObject({ account: { id: jar, displayName: 'Jar 2', source: 'manual' } });
  });

  test('a goal on an account the user no longer owns is unavailable, and its bookings no longer count', async () => {
    const server = shared();
    const alice = await member(server, 'demoted-alice');
    const bob = await member(server, 'demoted-bob');
    const joint = await seedSavings(server.sql, bob.userId, 'demoted-joint');
    const next = await seedSavings(server.sql, alice.userId, 'demoted-next');
    await server.sql`insert into account_access (account_id, user_id, role) values (${joint}, ${alice.userId}, 'owner')`;
    const bookings = await seedBookings(server.sql, joint, savedMonthly);
    const balance = await created(server, alice, onBalance(joint, { name: 'A balance' }));
    const account = await created(server, alice, onAccount(joint, { name: 'B account' }));
    const elsewhere = await created(server, alice, { ...fund, name: 'C elsewhere' });
    await tag(server.sql, alice, account, bookings[0]);
    await tag(server.sql, alice, elsewhere, bookings[1]);
    await server.sql`update account_access set role = 'viewer' where account_id = ${joint} and user_id = ${alice.userId}`;

    const [first, second, third] = await listed(server, alice);
    for (const goal of [first, second]) expect(goal).toMatchObject({ status: 'unavailable', account: null, ...noFigures });
    expect(second).toMatchObject({ tags: { user: 0, rule: 0 } });
    expect(third).toMatchObject({ status: 'open', savedMinor: '0', tags: { user: 0, rule: 0 } });
    for (const goal of [balance, account]) {
      await refused(server, alice, goal, { accountId: joint }, 404, 'notFound');
      await changed(server, alice, goal, { accountId: next });
    }
  });

  test('a user holds at most 50 goals: of two parallel creates at 49, both waiting on the user row, one is stored', async () => {
    const server = shared();
    const alice = await member(server, 'race-alice');
    const second = await signedIn(server.app, alice.userId);
    await seedGoals(server.sql, alice.userId, 49);
    const holder = await server.sql.reserve();
    let racing: Promise<Response[]> | undefined;
    try {
      await holder`begin`;
      await holder`select id from users where id = ${alice.userId} for no key update`;
      racing = Promise.all([
        call(server, 'POST', '/api/goals', alice.cookie, fund),
        call(server, 'POST', '/api/goals', second, { ...fund, name: 'Other' }),
      ]);
      await waitingForLocks(server.sql, 2);
      expect((await lockWaits(server.sql)).map((wait) => wait.split(' (')[0])).toEqual([
        'select users for no key update',
        'select users for no key update',
      ]);
      await holder`commit`;
      const statuses = await Promise.all(
        (await racing).map(async (response) => `${response.status} ${((await response.json()) as { error?: string }).error ?? ''}`),
      );
      expect(statuses.sort()).toEqual(['201 ', '409 goalLimitReached']);
    } finally {
      await holder`rollback`;
      await racing?.catch(() => undefined);
      holder.release();
    }
    expect(await goalCount(server.sql, alice.userId)).toBe(50);
  });

  test("deleting a user deletes their goals and keeps a co-owner's, and the stores then report the user missing", async () => {
    const server = shared();
    const root = await seedUser(server.app, 'deleted-root', null, true);
    const alice = await member(server, 'deleted-alice');
    const bob = await member(server, 'deleted-bob');
    const joint = await seedSavings(server.sql, alice.userId, 'deleted-joint');
    await server.sql`insert into account_access (account_id, user_id, role) values (${joint}, ${bob.userId}, 'owner')`;
    const goal = await created(server, alice, onAccount(joint));
    const kept = await created(server, bob, onAccount(joint));
    const [booking] = await seedBookings(server.sql, joint, savedMonthly);
    await tag(server.sql, alice, goal, booking);
    await tag(server.sql, bob, kept, booking);
    await expectAnswer(await call(server, 'DELETE', `/api/admin/users/${alice.userId}`, await signedIn(server.app, root.id)), 204);
    expect(await goalCount(server.sql, alice.userId)).toBe(0);
    expect(await listed(server, bob)).toMatchObject([{ id: kept, savedMinor: '15000', tags: { user: 1, rule: 0 } }]);
    const { goals } = server.app;
    const input = { ...fund, kind: 'elsewhere', targetMinor: 1n, startingMinor: 0n } as const;
    expect(await goals.create(alice.userId, input, new Date())).toBe('userMissing');
    expect(await goals.change(alice.userId, goal, { name: 'Gone' }, new Date())).toBe('userMissing');
    expect(await goals.remove(alice.userId, goal)).toBe('userMissing');
  });
});
