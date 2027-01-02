import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ApiServer } from '../fixtures/api-server';
import { changed, created, fund, listed, onAccount, onBalance, savedMonthly, seedSavings, tag } from '../fixtures/goal-data';
import { call, expectAnswer, missing } from '../fixtures/manual-api';
import { expectRefusal, type Member, member, okJson } from '../fixtures/net-worth-data';
import { grantViewer, seedBookings } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

interface BookingPage {
  readonly bookings: readonly Record<string, unknown>[];
  readonly total: number;
}

function put(server: ApiServer, user: Member, bookings: readonly string[], goalId: string | null): Promise<Response> {
  return call(server, 'PUT', '/api/goals/tags', user.cookie, { bookings, goalId });
}

async function tagged(server: ApiServer, user: Member, bookings: readonly string[], goalId: string | null): Promise<void> {
  await expectAnswer(await put(server, user, bookings, goalId), 204);
}

/** The user's tags and rejections as `goal booking source` lines, with the given names for the IDs. */
async function marks(sql: SQL, user: Member, names: Readonly<Record<string, string>>): Promise<string[]> {
  const rows: { goal_id: string; booking_id: string; source: string }[] = await sql`
    select goal_id, booking_id, source from goal_bookings where user_id = ${user.userId}
    union all select goal_id, booking_id, 'rejected' from goal_rejections where user_id = ${user.userId}`;
  return rows.map((row) => `${names[row.goal_id]} ${names[row.booking_id]} ${row.source}`).sort();
}

async function coOwn(sql: SQL, accountId: string, user: Member): Promise<void> {
  await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${user.userId}, 'owner')`;
}

describe.skipIf(!databaseAvailable)('goal tags', () => {
  const shared = sharedServer();

  test('bookings are tagged, confirmed, moved and taken off a goal, and what leaves a goal is remembered as rejected', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'move-alice');
    const savings = await seedSavings(sql, alice.userId, 'move-savings');
    const [b0 = '', b1 = '', b2 = '', b3 = ''] = await seedBookings(sql, savings, savedMonthly);
    const holiday = await created(server, alice, onAccount(savings));
    const other = await created(server, alice, fund);
    const now = () => marks(sql, alice, { [holiday]: 'holiday', [other]: 'fund', [b0]: 'b0', [b1]: 'b1', [b2]: 'b2', [b3]: 'b3' });
    await tag(sql, alice, holiday, b2, 'rule');

    await tagged(server, alice, [b1, b0, b1], holiday.toUpperCase());
    expect(await now()).toEqual(['holiday b0 user', 'holiday b1 user', 'holiday b2 rule']);
    const goals = await listed(server, alice);
    expect(goals.find(({ id }) => id === holiday)).toMatchObject({ savedMinor: '35000', tags: { user: 2, rule: 1, model: 0 } });
    await tagged(server, alice, [b2], holiday);
    expect(await now()).toEqual(['holiday b0 user', 'holiday b1 user', 'holiday b2 user']);
    await tagged(server, alice, [b0, b3], other);
    expect(await now()).toEqual(['fund b0 user', 'fund b3 user', 'holiday b0 rejected', 'holiday b1 user', 'holiday b2 user']);
    await tagged(server, alice, [b0], holiday);
    expect(await now()).toEqual(['fund b0 rejected', 'fund b3 user', 'holiday b0 user', 'holiday b1 user', 'holiday b2 user']);
    await changed(server, alice, holiday, { archived: true });
    await tagged(server, alice, [b0, b1, b3], null);
    const left = ['fund b0 rejected', 'fund b3 rejected', 'holiday b0 rejected', 'holiday b1 rejected', 'holiday b2 user'];
    expect(await now()).toEqual(left);
    await tagged(server, alice, [b0, b3], null);
    expect(await now()).toEqual(left);
  });

  test('a write with one booking or goal that does not fit is refused and changes nothing', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'refuse-alice');
    const bob = await member(server, 'refuse-bob');
    const savings = await seedSavings(sql, alice.userId, 'refuse-savings');
    const joint = await seedSavings(sql, bob.userId, 'refuse-joint');
    const viewed = await seedSavings(sql, bob.userId, 'refuse-viewed');
    await coOwn(sql, joint, alice);
    await grantViewer(sql, alice.userId, { accountId: viewed });
    const [own = '', second = ''] = await seedBookings(sql, savings, savedMonthly);
    const [onJoint = ''] = await seedBookings(sql, joint, savedMonthly);
    const [foreign = ''] = await seedBookings(sql, viewed, savedMonthly);
    const holiday = await created(server, alice, onAccount(savings));
    const archived = await created(server, alice, { ...fund, name: 'Archived' });
    await changed(server, alice, archived, { archived: true });
    const cases: [readonly string[], string | null, string][] = [
      [[own, foreign], holiday, '404 notFound'],
      [[own, foreign], null, '404 notFound'],
      [[own, missing], holiday, '404 notFound'],
      [[second], missing, '404 notFound'],
      [[second], await created(server, bob, fund), '404 notFound'],
      [[second], archived, '400 goalMismatch'],
      [[second], await created(server, alice, onBalance(savings)), '400 goalMismatch'],
      [[second], await created(server, alice, { ...fund, currency: 'USD' }), '400 goalMismatch'],
      [[second, onJoint], holiday, '400 goalMismatch'],
      [[], holiday, '400 invalidRequest'],
      [Array.from({ length: 501 }, () => own), holiday, '400 invalidRequest'],
      [[second], 'not-an-id', '400 invalidRequest'],
    ];
    await tagged(server, alice, [own], holiday);
    for (const [bookings, goalId, answer] of cases) {
      const [status, reason] = answer.split(' ');
      await expectAnswer(await put(server, alice, bookings, goalId), Number(status), reason);
    }
    await expectAnswer(await call(server, 'PUT', '/api/goals/tags', alice.cookie, { bookings: [own] }), 400, 'invalidRequest');
    expect(await marks(sql, alice, { [holiday]: 'holiday', [own]: 'own' })).toEqual(['holiday own user']);
  });

  test("a goal's bookings are listed newest first in pages, with the caller's own category", async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'page-alice');
    const bob = await member(server, 'page-bob');
    const savings = await seedSavings(sql, alice.userId, 'page-savings');
    await coOwn(sql, savings, bob);
    const ids = await seedBookings(sql, savings, savedMonthly);
    const [b0 = '', b1 = '', b2 = '', b3 = ''] = ids;
    await sql`update bookings set booking_date = '2026-10-15' where id = ${b2}`;
    const goal = await created(server, alice, onAccount(savings));
    const bobs = await created(server, bob, fund);
    await tagged(server, alice, [b1, b2, b3], goal);
    await tag(sql, alice, goal, b0, 'rule');
    await tagged(server, bob, [b0], bobs);
    const food = await server.app.categories.create(alice.userId, { name: 'Food', colour: '#d67c98' });
    if (typeof food === 'string') throw new Error(food);
    await server.app.categories.assign(alice.userId, [b0], food.id);

    const all = await okJson<BookingPage>(server, `/api/goals/${goal.toUpperCase()}/bookings`, alice.cookie);
    expect(all.total).toBe(4);
    expect(all.bookings.map(({ id }) => id)).toEqual([b3, ...[b1, b2].sort().reverse(), b0]);
    expect(all.bookings[3]).toEqual({
      id: b0,
      account: { id: savings, displayName: 'page-savings' },
      bookingDate: '2026-09-15',
      valueDate: '2026-09-15',
      amountMinor: '10000',
      currency: 'EUR',
      description: 'text 0',
      categoryId: food.id,
      source: 'rule',
    });
    const second = await okJson<BookingPage>(server, `/api/goals/${goal}/bookings?page=2&limit=3`, alice.cookie);
    expect(second).toEqual({ bookings: all.bookings.slice(3), total: 4 });
    expect(await okJson<BookingPage>(server, `/api/goals/${goal}/bookings?page=3&limit=3`, alice.cookie)).toEqual({
      bookings: [],
      total: 4,
    });
    expect((await okJson<BookingPage>(server, `/api/goals/${bobs}/bookings`, bob.cookie)).bookings).toMatchObject([
      { id: b0, categoryId: null, source: 'user' },
    ]);
    const balance = await created(server, alice, onBalance(savings));
    expect(await okJson<BookingPage>(server, `/api/goals/${balance}/bookings`, alice.cookie)).toEqual({ bookings: [], total: 0 });
    for (const id of [bobs, missing, 'not-an-id']) await expectRefusal(server, `/api/goals/${id}/bookings`, alice.cookie, 404, 'notFound');
    for (const query of ['limit=51', 'limit=0', 'page=0'])
      await expectRefusal(server, `/api/goals/${goal}/bookings?${query}`, alice.cookie, 400, 'invalidRequest');
  });

  type LostOwnership = (server: ApiServer, holder: Member, coOwner: Member, account: string, loginId: string) => Promise<Response>;
  const lostByCoOwner: Readonly<Record<string, LostOwnership>> = {
    'a co-owner becomes a viewer': (server, holder, coOwner, account) =>
      call(server, 'PUT', `/api/accounts/${account}/shares/${coOwner.userId.toUpperCase()}`, holder.cookie, { role: 'viewer' }),
    "a co-owner's share is revoked": (server, holder, coOwner, account) =>
      call(server, 'DELETE', `/api/accounts/${account}/shares/${coOwner.userId.toUpperCase()}`, holder.cookie),
    'a co-owner removes the account for themselves': (server, _holder, coOwner, account) =>
      call(server, 'DELETE', `/api/accounts/${account.toUpperCase()}`, coOwner.cookie),
  };
  const lostByHolder: Readonly<Record<string, LostOwnership>> = {
    'the holder removes the account and detaches it': (server, holder, _coOwner, account) =>
      call(server, 'DELETE', `/api/accounts/${account.toUpperCase()}`, holder.cookie),
    'the holder deletes the bank login': (server, holder, _coOwner, _account, loginId) =>
      call(server, 'DELETE', `/api/bank-logins/${loginId}`, holder.cookie),
  };
  const paths = [
    ...Object.entries(lostByCoOwner).map(([name, end]) => [name, 'coOwner', end] as const),
    ...Object.entries(lostByHolder).map(([name, end]) => [name, 'holder', end] as const),
  ];

  test.each(paths)('when %s, exactly their goal data on that account goes', async (name, loser, end) => {
    const server = shared();
    const { sql } = server;
    const key = `lost-${paths.findIndex(([path]) => path === name)}`;
    const holder = await member(server, `${key}-holder`);
    const coOwner = await member(server, `${key}-co-owner`);
    const joint = await seedSavings(sql, holder.userId, `${key}-joint`);
    await coOwn(sql, joint, coOwner);
    const [here = '', rejected = ''] = await seedBookings(sql, joint, savedMonthly);
    const names: Record<string, string> = { [here]: 'here', [rejected]: 'rejected' };
    const seeded = async (user: Member) => {
      const own = await seedSavings(sql, user.userId, `${key}-${user.userId}`);
      const [there = '', apart = ''] = await seedBookings(sql, own, savedMonthly);
      const goal = await created(server, user, { ...fund, name: 'C' });
      Object.assign(names, { [goal]: 'fund', [there]: 'there', [apart]: 'apart' });
      await created(server, user, onBalance(joint, { name: 'A' }));
      await created(server, user, onAccount(joint, { name: 'B' }));
      await created(server, user, onBalance(own, { name: 'D' }));
      await tagged(server, user, [here, rejected, there, apart], goal);
      await tagged(server, user, [rejected, apart], null);
    };
    for (const user of [holder, coOwner]) await seeded(user);
    const [login] = await sql`select login_id from accounts where id = ${joint}`;
    const [gone, kept] = loser === 'holder' ? [holder, coOwner] : [coOwner, holder];

    expect((await end(server, holder, coOwner, joint, login.login_id)).status).toBe(204);
    expect(await marks(sql, gone, names)).toEqual(['fund apart rejected', 'fund there user']);
    const accountsOf = async (user: Member) => (await listed(server, user)).map(({ account }) => account !== null);
    expect(await accountsOf(gone)).toEqual([false, false, false, true]);
    expect(await sql`select name from savings_goals where user_id = ${gone.userId} and account_id is not null`).toEqual([{ name: 'D' }]);
    expect(await marks(sql, kept, names)).toEqual(['fund apart rejected', 'fund here user', 'fund rejected rejected', 'fund there user']);
    expect(await accountsOf(kept)).toEqual([true, true, false, true]);
  });
});
