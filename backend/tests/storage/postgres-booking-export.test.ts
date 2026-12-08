import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';
import type { ExportRow } from '../../src/exports/bookings-csv';
import type { AppContext } from '../../src/http/app-context';
import { PostgresBookingExport } from '../../src/storage/postgres-booking-export';
import { apiServerStart, withServer } from '../fixtures/api-server';
import { grantViewer, type Reader, seedAccount, seedReader, seedRun } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

interface Booking {
  readonly id: string;
  readonly bookingDate: string;
  readonly amountMinor: bigint;
  readonly currency?: string;
  readonly description?: string | null;
  readonly bankReference?: string | null;
}

interface Seeded {
  readonly store: PostgresBookingExport;
  readonly alice: Reader;
  readonly bob: Reader;
  readonly emptyUser: string;
}

const heldIban = 'DE02500105170000000000';
const seededIban = 'DE89370400440532013000';

async function insertBookings(sql: SQL, accountId: string, rows: readonly Booking[]): Promise<void> {
  const runId = await seedRun(sql, accountId);
  for (const [index, row] of rows.entries())
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, bank_reference,
        match_key, occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${row.id}, ${accountId}, ${row.bookingDate}, ${row.bookingDate}, ${row.amountMinor.toString()}, ${row.currency ?? 'EUR'},
        'booked', ${row.description ?? null}, ${row.bankReference ?? null}, ${stateDigest(['export', row.id])}, ${index + 1},
        ${stateDigest(['text', row.id])}, null, ${runId}, ${runId}, now())`;
}

async function named(sql: SQL, reader: Reader, key: string, displayName: string): Promise<string> {
  const id = await seedAccount(sql, reader, key);
  await sql`update accounts set display_name = ${displayName} where id = ${id}`;
  return id;
}

async function category(app: AppContext, userId: string, name: string): Promise<string> {
  const created = await app.categories.create(userId, { name, colour: 1 });
  if (typeof created === 'string') throw new Error(created);
  return created.id;
}

async function transfer(app: AppContext, userId: string): Promise<string> {
  const stored = (await app.categories.list(userId)).find((entry) => entry.builtIn === 'transfer');
  if (stored === undefined) throw new Error('no Transfer');
  return stored.id;
}

async function assign(app: AppContext, userId: string, ids: readonly string[], categoryId: string): Promise<void> {
  expect(await app.categories.assign(userId, ids, categoryId)).toBe('done');
}

async function seedManual(app: AppContext, sql: SQL, userId: string): Promise<void> {
  const created = await app.manualAccounts.create(
    userId,
    { bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR' },
    apiServerStart,
  );
  if (!('id' in created)) throw new Error(created.reason);
  await sql`insert into manual_entries (account_id, day, amount_minor, entered_at) values (${created.id}, '2026-11-03', 777, now())`;
}

async function seedOthers(app: AppContext, sql: SQL, alice: Reader, bob: Reader): Promise<void> {
  const viewed = await named(sql, bob, 'bob-viewed', 'Viewed');
  await grantViewer(sql, alice.userId, { accountId: viewed });
  await insertBookings(sql, viewed, [{ id: 'viewed-1', bookingDate: '2026-11-03', amountMinor: -70n }]);
  const own = await named(sql, bob, 'bob-own', 'Bob own');
  await insertBookings(sql, own, [{ id: 'bob-own-1', bookingDate: '2026-11-03', amountMinor: -80n }]);
  await seedManual(app, sql, alice.userId);
}

async function seedCoOwned(app: AppContext, sql: SQL, alice: Reader, bob: Reader): Promise<void> {
  await sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
  await insertBookings(sql, bob.held.accountId, [
    { id: 'shared-1', bookingDate: '2026-11-04', amountMinor: -300n, description: 'Shop' },
    { id: 'shared-2', bookingDate: '2026-11-04', amountMinor: -400n, description: 'Bakery' },
  ]);
  await assign(app, bob.userId, ['shared-1', 'shared-2'], await category(app, bob.userId, 'Groceries'));
  await assign(app, alice.userId, ['shared-2'], await category(app, alice.userId, 'Food'));
}

function withExport(run: (seeded: Seeded) => Promise<void>): Promise<void> {
  return withServer(async ({ app, sql }) => {
    const alice = await seedReader(app, sql, 'alice');
    const bob = await seedReader(app, sql, 'bob');
    const zeta = await named(sql, alice, 'alice-zeta', 'Zeta');
    const alpha = await named(sql, alice, 'alice-alpha', 'Alpha');
    await insertBookings(sql, zeta, [
      { id: 'a-1', bookingDate: '2026-11-03', amountMinor: -100n, description: 'First', bankReference: 'R-1' },
    ]);
    await insertBookings(sql, alpha, [
      { id: 'z-2', bookingDate: '2026-11-03', amountMinor: 5n, currency: 'KWD' },
      { id: 'z-1', bookingDate: '2026-11-03', amountMinor: -200n, description: 'Moved' },
    ]);
    await assign(app, alice.userId, ['z-1'], await transfer(app, alice.userId));
    await seedCoOwned(app, sql, alice, bob);
    await seedOthers(app, sql, alice, bob);
    const empty = await app.users.create({ username: 'carol', displayName: 'carol', passwordHash: null, isAdmin: false }, apiServerStart);
    if (empty === 'usernameTaken') throw new Error('taken');
    await run({ store: new PostgresBookingExport(app.db), alice, bob, emptyUser: empty.id });
  });
}

function row(account: string, iban: string, booking: Booking, category: string | null): ExportRow {
  return {
    account,
    iban,
    bookingDate: booking.bookingDate,
    valueDate: booking.bookingDate,
    amountMinor: booking.amountMinor,
    currency: booking.currency ?? 'EUR',
    description: booking.description ?? null,
    bankReference: booking.bankReference ?? null,
    category,
  };
}

function held(reader: Reader): ExportRow {
  return row(reader.held.accountKey, heldIban, { id: '', bookingDate: '2026-01-05', amountMinor: -1234n, description: 'text' }, null);
}

describe.skipIf(!databaseAvailable)('PostgresBookingExport', () => {
  test('owned and co-owned bookings with only the caller own categories, by day, account name, then booking ID', async () => {
    await withExport(async ({ store, alice, bob }) => {
      expect(await store.rows(alice.userId)).toEqual([
        held(alice),
        held(bob),
        row('Alpha', seededIban, { id: 'z-1', bookingDate: '2026-11-03', amountMinor: -200n, description: 'Moved' }, 'Transfer'),
        row('Alpha', seededIban, { id: 'z-2', bookingDate: '2026-11-03', amountMinor: 5n, currency: 'KWD' }, null),
        row(
          'Zeta',
          seededIban,
          { id: 'a-1', bookingDate: '2026-11-03', amountMinor: -100n, description: 'First', bankReference: 'R-1' },
          null,
        ),
        row(bob.held.accountKey, heldIban, { id: 'shared-1', bookingDate: '2026-11-04', amountMinor: -300n, description: 'Shop' }, null),
        row(
          bob.held.accountKey,
          heldIban,
          { id: 'shared-2', bookingDate: '2026-11-04', amountMinor: -400n, description: 'Bakery' },
          'Food',
        ),
      ]);
    });
  });

  test('the co-owner sees their own categories on the shared account and none of the other owner accounts', async () => {
    await withExport(async ({ store, bob }) => {
      expect(await store.rows(bob.userId)).toEqual([
        held(bob),
        row('Bob own', seededIban, { id: 'bob-own-1', bookingDate: '2026-11-03', amountMinor: -80n }, null),
        row('Viewed', seededIban, { id: 'viewed-1', bookingDate: '2026-11-03', amountMinor: -70n }, null),
        row(
          bob.held.accountKey,
          heldIban,
          { id: 'shared-1', bookingDate: '2026-11-04', amountMinor: -300n, description: 'Shop' },
          'Groceries',
        ),
        row(
          bob.held.accountKey,
          heldIban,
          { id: 'shared-2', bookingDate: '2026-11-04', amountMinor: -400n, description: 'Bakery' },
          'Groceries',
        ),
      ]);
    });
  });

  test('a user without owned accounts gets no rows', async () => {
    await withExport(async ({ store, emptyUser }) => {
      expect(await store.rows(emptyUser)).toEqual([]);
    });
  });
});
