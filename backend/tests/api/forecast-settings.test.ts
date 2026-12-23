import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { ApiServer } from '../fixtures/api-server';
import { seedUser } from '../fixtures/auth-users';
import { waitingForLocks } from '../fixtures/held-transaction-race';
import { lockWaits } from '../fixtures/lock-waits';
import { type Reader, seedReader, signedIn } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface PlannedEventJson {
  readonly id: string;
  readonly name: string;
  readonly day: string;
  readonly amountMinor: string;
  readonly currency: string;
  readonly repeat: string;
}

const missing = '00000000-0000-4000-8000-000000000000';
const rent = { name: ' Rent ', day: '2027-03-01', amountMinor: '-120000', currency: 'EUR', repeat: 'once' };
const defaults = { spendingBasis: 'automatic', monthlyIncomeMinor: null, investmentReturn: '0', cashWarningMinor: null };
const assumptions = { spendingBasis: '12m', monthlyIncomeMinor: '350000', investmentReturn: '5.25', cashWarningMinor: '200000' };

async function call(server: ApiServer, method: Method, path: string, cookie?: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = cookie === undefined ? {} : { cookie };
  if (method !== 'GET') {
    headers.origin = server.origin;
    headers['content-type'] = 'application/json';
  }
  return fetch(`${server.base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

async function expectAnswer(response: Response, status: number, reason?: string): Promise<void> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toBe(`${status} ${reason === undefined ? text : `{"error":"${reason}"}`}`);
}

async function created(server: ApiServer, reader: Reader, body: unknown): Promise<PlannedEventJson> {
  const response = await call(server, 'POST', '/api/forecast/events', reader.cookie, body);
  expect(response.status).toBe(201);
  return ((await response.json()) as { event: PlannedEventJson }).event;
}

async function listed(server: ApiServer, reader: Reader): Promise<PlannedEventJson[]> {
  const response = await call(server, 'GET', '/api/forecast/events', reader.cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { events: PlannedEventJson[] }).events;
}

async function assumptionsOf(server: ApiServer, reader: Reader): Promise<unknown> {
  const response = await call(server, 'GET', '/api/forecast/assumptions', reader.cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { assumptions: unknown }).assumptions;
}

async function eventCount(sql: SQL, userId: string): Promise<number> {
  const [row]: { n: number }[] = await sql`select count(*)::int as n from planned_events where user_id = ${userId}`;
  return row?.n ?? -1;
}

async function seedEvents(sql: SQL, userId: string, count: number): Promise<void> {
  await sql`
    insert into planned_events (user_id, name, day, amount_minor, currency, repeat, created_at)
    select ${userId}, 'Seeded ' || g, date '2027-01-01' + g, -100, 'EUR', 'once', now() from generate_series(1, ${count}) as g`;
}

describe.skipIf(!databaseAvailable)('forecast settings', () => {
  const shared = sharedServer();

  test('creates, lists by day, name and id, changes and deletes planned events, with uppercase ids', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'events-alice');
    const first = await created(server, alice, rent);
    expect(first).toEqual({
      id: expect.any(String),
      name: 'Rent',
      day: '2027-03-01',
      amountMinor: '-120000',
      currency: 'EUR',
      repeat: 'once',
    });
    const bonus = await created(server, alice, {
      name: 'Bonus',
      day: '2027-01-15',
      amountMinor: '250000',
      currency: 'EUR',
      repeat: 'yearly',
    });
    const carA = await created(server, alice, { ...rent, name: 'Car' });
    const carB = await created(server, alice, { ...rent, name: 'Car' });
    const cars = [carA, carB].sort((left, right) => (left.id < right.id ? -1 : 1));
    expect(await listed(server, alice)).toEqual([bonus, ...cars, first]);

    const renamed = await call(server, 'PATCH', `/api/forecast/events/${first.id.toUpperCase()}`, alice.cookie, { name: 'Flat' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ event: { ...first, name: 'Flat' } });
    const moved = await call(server, 'PATCH', `/api/forecast/events/${bonus.id}`, alice.cookie, {
      day: '2028-02-29',
      amountMinor: '-1000000000000',
      currency: 'USD',
      repeat: 'once',
    });
    expect(await moved.json()).toEqual({
      event: { ...bonus, day: '2028-02-29', amountMinor: '-1000000000000', currency: 'USD', repeat: 'once' },
    });

    await expectAnswer(await call(server, 'DELETE', `/api/forecast/events/${carA.id.toUpperCase()}`, alice.cookie), 204);
    await expectAnswer(await call(server, 'DELETE', `/api/forecast/events/${carA.id}`, alice.cookie), 404, 'notFound');
    expect((await listed(server, alice)).map(({ id }) => id)).toEqual([carB.id, first.id, bonus.id]);
  });

  test("another user's, an unknown or a malformed event answers notFound and stays unchanged", async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'foreign-alice');
    const bob = await seedReader(server.app, server.sql, 'foreign-bob');
    const event = await created(server, alice, rent);
    expect(await listed(server, bob)).toEqual([]);
    for (const id of [event.id, event.id.toUpperCase(), missing, 'not-an-id']) {
      await expectAnswer(await call(server, 'PATCH', `/api/forecast/events/${id}`, bob.cookie, { name: 'Mine' }), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/forecast/events/${id}`, bob.cookie), 404, 'notFound');
    }
    expect(await listed(server, alice)).toEqual([event]);
  });

  test('each invalid field answers its reason and stores nothing', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'invalid-alice');
    const cases: [unknown, number, string][] = [
      [{ ...rent, name: '' }, 400, 'nameInvalid'],
      [{ ...rent, name: 'x'.repeat(101) }, 400, 'nameInvalid'],
      [{ ...rent, name: undefined }, 400, 'nameInvalid'],
      [{ ...rent, day: '2026-02-30' }, 400, 'dayInvalid'],
      [{ ...rent, amountMinor: '0' }, 400, 'amountInvalid'],
      [{ ...rent, amountMinor: '1.5' }, 400, 'amountInvalid'],
      [{ ...rent, amountMinor: 'abc' }, 400, 'amountInvalid'],
      [{ ...rent, amountMinor: -100 }, 400, 'amountInvalid'],
      [{ ...rent, amountMinor: '1000000000001' }, 400, 'amountInvalid'],
      [{ ...rent, currency: 'eur' }, 400, 'currencyInvalid'],
      [{ ...rent, repeat: 'monthly' }, 400, 'invalidRequest'],
      [{ ...rent, id: missing }, 400, 'invalidRequest'],
    ];
    for (const [body, status, reason] of cases)
      await expectAnswer(await call(server, 'POST', '/api/forecast/events', alice.cookie, body), status, reason);
    expect(await eventCount(server.sql, alice.userId)).toBe(0);
    const event = await created(server, alice, rent);
    const changes: [unknown, string][] = [
      [{}, 'invalidRequest'],
      [{ day: '2026-02-30' }, 'dayInvalid'],
      [{ name: 'Fine', amountMinor: '0' }, 'amountInvalid'],
      [{ name: 'Fine', amountMinor: '1.5' }, 'amountInvalid'],
      [{ name: 'Fine', amountMinor: 'abc' }, 'amountInvalid'],
      [{ userId: missing }, 'invalidRequest'],
    ];
    for (const [body, reason] of changes)
      await expectAnswer(await call(server, 'PATCH', `/api/forecast/events/${event.id}`, alice.cookie, body), 400, reason);
    expect(await listed(server, alice)).toEqual([event]);
  });

  test('a user holds at most 200 planned events', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'limit-alice');
    await seedEvents(server.sql, alice.userId, 200);
    await expectAnswer(await call(server, 'POST', '/api/forecast/events', alice.cookie, rent), 409, 'eventLimitReached');
    expect(await eventCount(server.sql, alice.userId)).toBe(200);
  });

  test('two parallel creates at 199 events, both waiting on the user row, store exactly one', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'race-alice');
    const second = await signedIn(server.app, alice.userId);
    await seedEvents(server.sql, alice.userId, 199);
    const holder = await server.sql.reserve();
    let racing: Promise<Response[]> | undefined;
    try {
      await holder`begin`;
      await holder`select id from users where id = ${alice.userId} for no key update`;
      racing = Promise.all([
        call(server, 'POST', '/api/forecast/events', alice.cookie, rent),
        call(server, 'POST', '/api/forecast/events', second, { ...rent, name: 'Other' }),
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
      expect(statuses.sort()).toEqual(['201 ', '409 eventLimitReached']);
    } finally {
      await holder`rollback`;
      await racing?.catch(() => undefined);
      holder.release();
    }
    expect(await eventCount(server.sql, alice.userId)).toBe(200);
  });

  test('assumptions answer the defaults until replaced, per user, and keep the return as its canonical decimal', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'assume-alice');
    const bob = await seedReader(server.app, server.sql, 'assume-bob');
    expect(await assumptionsOf(server, alice)).toEqual(defaults);
    const replaced = await call(server, 'PUT', '/api/forecast/assumptions', alice.cookie, assumptions);
    expect(replaced.status).toBe(200);
    expect(await replaced.json()).toEqual({ assumptions });
    expect(await assumptionsOf(server, alice)).toEqual(assumptions);
    expect(await assumptionsOf(server, bob)).toEqual(defaults);
    const [stored]: { r: string }[] =
      await server.sql`select investment_return::text as r from forecast_assumptions where user_id = ${alice.userId}`;
    expect(stored?.r).toBe('5.25');
    for (const investmentReturn of ['5', '-50', '50', '0.5', '-0.05']) {
      const body = { ...defaults, investmentReturn };
      const response = await call(server, 'PUT', '/api/forecast/assumptions', alice.cookie, body);
      expect(await response.json()).toEqual({ assumptions: body });
      expect(await assumptionsOf(server, alice)).toEqual(body);
    }
  });

  test('refuses assumptions outside their rules and keeps the stored ones', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'refuse-alice');
    const cases: [unknown, string][] = [
      ...['5.255', '51', '-50.01', '5.0', '05', '-0', '5.', 5].map((investmentReturn): [unknown, string] => [
        { ...assumptions, investmentReturn },
        'invalidRequest',
      ]),
      [{ ...assumptions, spendingBasis: '6m' }, 'invalidRequest'],
      [{ ...assumptions, monthlyIncomeMinor: '-1' }, 'amountInvalid'],
      [{ ...assumptions, monthlyIncomeMinor: '1.5' }, 'amountInvalid'],
      [{ ...assumptions, cashWarningMinor: 'abc' }, 'amountInvalid'],
      [{ ...assumptions, cashWarningMinor: '1000000000001' }, 'amountInvalid'],
      [{ ...assumptions, cashWarningMinor: undefined }, 'amountInvalid'],
      [{ ...assumptions, extra: true }, 'invalidRequest'],
    ];
    for (const [body, reason] of cases)
      await expectAnswer(await call(server, 'PUT', '/api/forecast/assumptions', alice.cookie, body), 400, reason);
    expect(await assumptionsOf(server, alice)).toEqual(defaults);
  });

  test("a deleted user's sessions answer signInRequired and the stores report the user missing", async () => {
    const server = shared();
    const root = await seedUser(server.app, 'gone-root', null, true);
    const alice = await seedReader(server.app, server.sql, 'gone-alice');
    await created(server, alice, rent);
    await expectAnswer(await call(server, 'PUT', '/api/forecast/assumptions', alice.cookie, assumptions), 200);
    await expectAnswer(await call(server, 'DELETE', `/api/admin/users/${alice.userId}`, await signedIn(server.app, root.id)), 204);
    expect(await eventCount(server.sql, alice.userId)).toBe(0);
    const [left]: { n: number }[] = await server.sql`select count(*)::int as n from forecast_assumptions where user_id = ${alice.userId}`;
    expect(left?.n).toBe(0);
    await expectAnswer(await call(server, 'GET', '/api/forecast/events', alice.cookie), 401, 'signInRequired');
    await expectAnswer(await call(server, 'POST', '/api/forecast/events', alice.cookie, rent), 401, 'signInRequired');
    await expectAnswer(await call(server, 'PUT', '/api/forecast/assumptions', alice.cookie, assumptions), 401, 'signInRequired');
    const event = { name: 'Rent', day: '2027-03-01', amountMinor: -120000n, currency: 'EUR', repeat: 'once' } as const;
    expect(await server.app.forecastSettings.createEvent(alice.userId, event, new Date())).toBe('userMissing');
    const stored = { spendingBasis: '3m', monthlyIncomeMinor: null, investmentReturn: '1', cashWarningMinor: 5n } as const;
    expect(await server.app.forecastSettings.replaceAssumptions(alice.userId, stored)).toBe('userMissing');
  });
});
