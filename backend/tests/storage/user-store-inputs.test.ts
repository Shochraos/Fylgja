import { describe, expect, test } from 'bun:test';
import { defaultPreferences, type Preferences } from '../../src/preferences/preference-values';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresUserPhotos } from '../../src/storage/postgres-user-photos';
import { PostgresUserPreferences } from '../../src/storage/postgres-user-preferences';
import { PostgresViewOptions } from '../../src/storage/postgres-view-options';
import { seedBareUser } from '../fixtures/held-data';
import { seedBookings, seedReader } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const missing = '00000000-0000-4000-8000-000000000000';
const now = new Date('2026-12-07T10:00:00.000Z');
const later = new Date('2026-12-07T11:00:00.000Z');
const png = { contentType: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]) } as const;
const dashboard = { panelOpen: false, trendAccounts: null, history: '24m', sections: { recentTransactions: false, comingUp: true } };

// Routes take the user ID from the session row and check every other ID with a GUID schema first,
// so these store inputs come from no route; each store still has to refuse or normalise them.
describe.skipIf(!databaseAvailable)('user store inputs no route sends', () => {
  const shared = sharedServer();

  test('the category store answers a non-UUID or unknown user and a non-UUID category with nothing and writes nothing', async () => {
    const server = shared();
    const categories = new PostgresCategories(server.app.db);
    const alice = await seedReader(server.app, server.sql, 'uuid-alice');
    const [booking = ''] = await seedBookings(server.sql, alice.held.accountId, [{ bookingDate: '2026-01-05', amountMinor: -100n }]);
    const food = await categories.create(alice.userId, { name: 'Food', colour: '#1a99bf' });
    if (typeof food === 'string') throw new Error(food);
    expect(await categories.list('not-a-uuid')).toEqual([]);
    expect(await categories.list(missing)).toEqual([]);
    expect(await categories.update('not-a-uuid', food.id, { name: 'Mine' })).toBe('notFound');
    expect(await categories.remove('not-a-uuid', food.id)).toBe('notFound');
    expect(await categories.assign('not-a-uuid', [booking], food.id)).toBe('notFound');
    expect(await categories.update(alice.userId, 'not-a-uuid', { name: 'Mine' })).toBe('notFound');
    expect(await categories.remove(alice.userId, 'not-a-uuid')).toBe('notFound');
    expect(await categories.assign(alice.userId, [booking], 'not-a-uuid')).toBe('notFound');
    expect(await server.sql`select user_id, name from categories order by name`).toEqual([
      { user_id: alice.userId, name: 'Food' },
      { user_id: alice.userId, name: 'Transfer' },
    ]);
    expect(await server.sql`select count(*)::int as n from booking_categories`).toEqual([{ n: 0 }]);
  });

  test('the category store answers an assignment of no bookings with notFound and a change of nothing with done', async () => {
    const server = shared();
    const categories = new PostgresCategories(server.app.db);
    const userId = await seedBareUser(server.sql, 'empty-alice');
    const rent = await categories.create(userId, { name: 'Rent', colour: '#e58f6e' });
    if (typeof rent === 'string') throw new Error(rent);
    expect(await categories.assign(userId, [], rent.id)).toBe('notFound');
    expect(await categories.assign(userId, [], null)).toBe('notFound');
    expect(await categories.update(userId, rent.id, {})).toBe('done');
    expect(await server.sql`select name, colour from categories where id = ${rent.id}`).toEqual([{ name: 'Rent', colour: '#e58f6e' }]);
    expect(await server.sql`select count(*)::int as n from booking_categories where user_id = ${userId}`).toEqual([{ n: 0 }]);
  });

  test('an uppercase user ID reaches the same photo, preference and view options row', async () => {
    const server = shared();
    const userId = await seedBareUser(server.sql, 'upper-alice');
    const upper = userId.toUpperCase();
    expect(upper).not.toBe(userId);
    const photos = new PostgresUserPhotos(server.app.db);
    expect(await photos.replace(upper, png, now)).toBe('saved');
    expect([await photos.exists(userId), await photos.exists(upper)]).toEqual([true, true]);
    expect((await photos.read(upper))?.contentType).toBe('image/png');
    await photos.remove(upper);
    expect(await photos.exists(userId)).toBe(false);
    const preferences = new PostgresUserPreferences(server.app.db);
    await preferences.change(upper, { colourScheme: 'nord' }, now);
    expect(await preferences.read(userId)).toEqual({ ...defaultPreferences, colourScheme: 'nord' });
    expect(await preferences.read(upper)).toEqual({ ...defaultPreferences, colourScheme: 'nord' });
    expect(await server.sql`select user_id from user_preferences where user_id = ${userId}`).toEqual([{ user_id: userId }]);
    const viewOptions = new PostgresViewOptions(server.app.db);
    expect(await viewOptions.replace(upper, 'dashboard', dashboard, now)).toBe('saved');
    expect(await viewOptions.read(userId, 'dashboard')).toEqual(dashboard);
    expect(await viewOptions.read(upper, 'dashboard')).toEqual(dashboard);
    await viewOptions.reset(upper, 'dashboard');
    expect(await viewOptions.read(userId, 'dashboard')).toBeUndefined();
  });

  test('a preference change carrying a userId key stays on the caller row, first and later', async () => {
    const server = shared();
    const preferences = new PostgresUserPreferences(server.app.db);
    const alice = await seedBareUser(server.sql, 'smuggle-alice');
    const bob = await seedBareUser(server.sql, 'smuggle-bob');
    const smuggled = (change: object) => ({ ...change, userId: bob }) as unknown as Partial<Preferences>;
    await preferences.change(alice, smuggled({ theme: 'dark' }), now);
    expect(await preferences.change(alice, smuggled({ locale: 'en-GB' }), later)).toEqual({
      ...defaultPreferences,
      theme: 'dark',
      locale: 'en-GB',
    });
    expect(await server.sql`select user_id, theme, locale from user_preferences where user_id in ${server.sql([alice, bob])}`).toEqual([
      { user_id: alice, theme: 'dark', locale: 'en-GB' },
    ]);
  });
});
