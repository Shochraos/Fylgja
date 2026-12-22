import { describe, expect, test } from 'bun:test';
import type { ApiServer } from '../fixtures/api-server';
import { call, expectAnswer } from '../fixtures/manual-api';
import { body, type Reader, seedAccount, seedBookings, seedReader } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { refusalsOf, seedAssigned, seedCategory, seedRefusal, seedSuggestion } from '../fixtures/sorting-data';
import { databaseAvailable } from '../fixtures/test-database';

const days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'].map((bookingDate) => ({ bookingDate, amountMinor: -100n }));

interface Choice {
  readonly bookings: readonly string[];
  readonly categoryId: string | null;
  readonly source?: string;
}

interface Fixture {
  readonly server: ApiServer;
  readonly alice: Reader;
  readonly ids: readonly [string, string, string, string];
  readonly food: string;
  readonly rent: string;
}

/** What is stored on a booking, and what the transactions read shows of it. */
interface State {
  readonly stored: { readonly category_id: string; readonly source: string } | null;
  readonly refused: boolean;
  readonly suggested: string | null;
  readonly shown: {
    readonly categoryId: string | null;
    readonly categorySource: string | null;
    readonly suggestedCategoryId: string | null;
  };
}

const nothing = { categoryId: null, categorySource: null, suggestedCategoryId: null };

async function stateOf({ server, alice }: Fixture, id: string): Promise<State> {
  const { sql } = server;
  const own = sql`user_id = ${alice.userId} and booking_id = ${id}`;
  const [stored]: { category_id: string; source: string }[] = await sql`select category_id, source from booking_categories where ${own}`;
  const refused = await sql`select 1 from category_refusals where ${own}`;
  const [suggestion]: { category_id: string }[] = await sql`select category_id from category_suggestions where ${own}`;
  const { transactions } = (await body(server, '/api/transactions?limit=50', alice)) as {
    transactions: readonly ({ readonly id?: string } & State['shown'])[];
  };
  const entry = transactions.find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error('no entry');
  const { categoryId, categorySource, suggestedCategoryId } = entry;
  return {
    stored: stored ?? null,
    refused: refused.length === 1,
    suggested: suggestion?.category_id ?? null,
    shown: { categoryId, categorySource, suggestedCategoryId },
  };
}

function put({ server, alice }: Fixture, choice: Choice): Promise<Response> {
  return call(server, 'PUT', '/api/categories/assignments', alice.cookie, choice);
}

async function choose(fixture: Fixture, choice: Choice): Promise<void> {
  await expectAnswer(await put(fixture, choice), 204);
}

function sorted(categoryId: string, source: string, change: Partial<State> = {}): State {
  return {
    stored: { category_id: categoryId, source },
    refused: false,
    suggested: null,
    shown: { categoryId, categorySource: source, suggestedCategoryId: null },
    ...change,
  };
}

describe.skipIf(!databaseAvailable)('a choice by hand on an automatic category', () => {
  const shared = sharedServer();

  async function fixtureOf(tag: string): Promise<Fixture> {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, `${tag}-alice`);
    const [a = '', b = '', c = '', d = ''] = await seedBookings(server.sql, await seedAccount(server.sql, alice, `${tag}-account`), days);
    const [food, rent] = [await seedCategory(server.sql, alice.userId, 'Food'), await seedCategory(server.sql, alice.userId, 'Rent')];
    return { server, alice, ids: [a, b, c, d], food, rent };
  }

  test("picking a category or accepting a suggestion makes it the user's, hides the suggestion and keeps a refusal", async () => {
    const fixture = await fixtureOf('pick');
    const { server, alice, ids, food } = fixture;
    const [suggested, refused] = ids;
    await seedSuggestion(server.sql, alice.userId, suggested, food);
    await seedRefusal(server.sql, alice.userId, refused);
    expect(await stateOf(fixture, suggested)).toEqual({
      stored: null,
      refused: false,
      suggested: food,
      shown: { ...nothing, suggestedCategoryId: food },
    });
    await choose(fixture, { bookings: [suggested, refused], categoryId: food });
    expect(await stateOf(fixture, suggested)).toEqual(sorted(food, 'user', { suggested: food }));
    expect(await stateOf(fixture, refused)).toEqual(sorted(food, 'user', { refused: true }));
  });

  test("confirming an automatic category makes it the user's and refuses nothing, also with an uppercase ID", async () => {
    const fixture = await fixtureOf('confirm');
    const { server, alice, ids, food } = fixture;
    const [first, second] = ids;
    await seedAssigned(server.sql, alice.userId, first, food, 'payee');
    await seedAssigned(server.sql, alice.userId, second, food, 'model');
    await choose(fixture, { bookings: [first], categoryId: food });
    await choose(fixture, { bookings: [second], categoryId: food.toUpperCase() });
    for (const id of [first, second]) expect(await stateOf(fixture, id)).toEqual(sorted(food, 'user'));
  });

  test('replacing an automatic category refuses it, and undoing that brings it back with its source', async () => {
    const fixture = await fixtureOf('replace');
    const { server, alice, ids, food, rent } = fixture;
    const [byPayee, byModel] = ids;
    await seedAssigned(server.sql, alice.userId, byPayee, food, 'payee');
    await seedAssigned(server.sql, alice.userId, byModel, food, 'model');
    await choose(fixture, { bookings: [byPayee, byModel], categoryId: rent });
    for (const id of [byPayee, byModel]) expect(await stateOf(fixture, id)).toEqual(sorted(rent, 'user', { refused: true }));
    await choose(fixture, { bookings: [byPayee], categoryId: food, source: 'payee' });
    await choose(fixture, { bookings: [byModel], categoryId: food, source: 'model' });
    expect(await stateOf(fixture, byPayee)).toEqual(sorted(food, 'payee'));
    expect(await stateOf(fixture, byModel)).toEqual(sorted(food, 'model'));
  });

  test('removing an automatic category refuses it, and undoing that brings it back with its source', async () => {
    const fixture = await fixtureOf('remove');
    const { server, alice, ids, food } = fixture;
    const [id] = ids;
    await seedAssigned(server.sql, alice.userId, id, food, 'model');
    await choose(fixture, { bookings: [id], categoryId: null });
    expect(await stateOf(fixture, id)).toEqual({ stored: null, refused: true, suggested: null, shown: nothing });
    await choose(fixture, { bookings: [id], categoryId: food, source: 'model' });
    expect(await stateOf(fixture, id)).toEqual(sorted(food, 'model'));
  });

  test('removing a category the user chose, as undoing a pick does, refuses nothing and shows the suggestion again', async () => {
    const fixture = await fixtureOf('unpick');
    const { server, alice, ids, food, rent } = fixture;
    const [id] = ids;
    await seedSuggestion(server.sql, alice.userId, id, food);
    await seedAssigned(server.sql, alice.userId, id, rent, 'user');
    await choose(fixture, { bookings: [id], categoryId: null });
    expect(await stateOf(fixture, id)).toEqual({
      stored: null,
      refused: false,
      suggested: food,
      shown: { ...nothing, suggestedCategoryId: food },
    });
  });

  test("one choice for several bookings refuses only the automatic categories it changes, and leaves a co-owner's alone", async () => {
    const fixture = await fixtureOf('mixed');
    const { server, alice, ids, food, rent } = fixture;
    const [changed, confirmed, byHand, open] = ids;
    const bob = await seedReader(server.app, server.sql, 'mixed-bob');
    await server.sql`
      insert into account_access (account_id, user_id, role) select account_id, ${bob.userId}, 'owner' from bookings where id = ${changed}`;
    const bobsFood = await seedCategory(server.sql, bob.userId, 'Food');
    await seedAssigned(server.sql, bob.userId, changed, bobsFood, 'payee');
    await seedAssigned(server.sql, alice.userId, changed, food, 'payee');
    await seedAssigned(server.sql, alice.userId, confirmed, rent, 'model');
    await seedAssigned(server.sql, alice.userId, byHand, food, 'user');
    await choose(fixture, { bookings: ids, categoryId: rent });
    expect(await refusalsOf(server.sql, alice.userId)).toEqual([{ booking_id: changed }]);
    for (const id of [confirmed, byHand, open]) expect(await stateOf(fixture, id)).toEqual(sorted(rent, 'user'));
    expect(await refusalsOf(server.sql, bob.userId)).toEqual([]);
    expect(await server.sql`select category_id, source from booking_categories where user_id = ${bob.userId}`).toEqual([
      { category_id: bobsFood, source: 'payee' },
    ]);
  });

  test('refuses a source without a category, a source of the user and any other one with invalidRequest', async () => {
    const fixture = await fixtureOf('refused');
    const { ids, food } = fixture;
    const bookings = [ids[0]];
    for (const choice of [
      { bookings, categoryId: null, source: 'payee' },
      { bookings, categoryId: food, source: 'user' },
      { bookings, categoryId: food, source: 'rule' },
    ])
      await expectAnswer(await put(fixture, choice), 400, 'invalidRequest');
    expect(await stateOf(fixture, ids[0])).toEqual({ stored: null, refused: false, suggested: null, shown: nothing });
  });
});
