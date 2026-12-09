import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';
import { servedRoutes } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart } from '../fixtures/api-server';
import { seedUser } from '../fixtures/auth-users';
import { grantViewer, type Reader, seedAccount, seedReader, seedRun, signedIn } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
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
  readonly alice: Reader;
  readonly bob: Reader;
}

const header = '"account","iban","booking_date","value_date","amount","currency","description","bank_reference","category"';

const nextDayInBerlin = new Date('2026-12-04T23:30:00.000Z');

let now = apiServerStart;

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

async function category(server: ApiServer, reader: Reader, name: string): Promise<string> {
  const response = await server.post('/api/categories', { name, colour: 1 }, reader.cookie);
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function transfer(server: ApiServer, reader: Reader): Promise<string> {
  const stored = (await server.app.categories.list(reader.userId)).find((entry) => entry.builtIn === 'transfer');
  if (stored === undefined) throw new Error('no Transfer');
  return stored.id;
}

async function assign(server: ApiServer, reader: Reader, bookings: readonly string[], categoryId: string): Promise<void> {
  const response = await server.send('PUT', '/api/categories/assignments', { bookings, categoryId }, reader.cookie);
  expect(response.status).toBe(204);
}

async function seedExport(server: ApiServer): Promise<Seeded> {
  const { app, sql } = server;
  const alice = await seedReader(app, sql, 'alice');
  const bob = await seedReader(app, sql, 'bob');
  const zeta = await named(sql, alice, 'alice-zeta', 'Zeta');
  const alpha = await named(sql, alice, 'alice-alpha', 'Alpha');
  const giro = await named(sql, alice, 'alice-giro', 'Giro "main"');
  await insertBookings(sql, zeta, [
    { id: 'a-1', bookingDate: '2026-11-03', amountMinor: -100n, description: 'First', bankReference: 'R-1' },
  ]);
  await insertBookings(sql, alpha, [
    { id: 'z-2', bookingDate: '2026-11-03', amountMinor: 5n, currency: 'KWD', description: '＝SUM(A1)' },
    { id: 'z-1', bookingDate: '2026-11-03', amountMinor: -200n, description: 'Moved' },
  ]);
  await insertBookings(sql, giro, [
    { id: 'g-1', bookingDate: '2026-11-28', amountMinor: -9_007_199_254_740_993n, description: '=HYPERLINK("x")', bankReference: '-REF' },
    { id: 'g-2', bookingDate: '2026-11-29', amountMinor: 250000n, description: 'say "hi", then\r\nleave', bankReference: ' =1+1' },
  ]);
  await assign(server, alice, ['z-1', 'g-2'], await transfer(server, alice));
  await assign(server, alice, ['g-1'], await category(server, alice, '@Home'));
  await sql`insert into account_access (account_id, user_id, role) values (${bob.held.accountId}, ${alice.userId}, 'owner')`;
  await insertBookings(sql, bob.held.accountId, [
    { id: 'shared-1', bookingDate: '2026-11-04', amountMinor: -300n, description: 'Shop' },
    { id: 'shared-2', bookingDate: '2026-11-04', amountMinor: -400n, description: 'Bakery' },
  ]);
  await assign(server, bob, ['shared-1', 'shared-2'], await category(server, bob, 'Groceries'));
  await assign(server, alice, ['shared-2'], await category(server, alice, 'Food'));
  const viewed = await named(sql, bob, 'bob-viewed', 'Viewed');
  await grantViewer(sql, alice.userId, { accountId: viewed });
  await insertBookings(sql, viewed, [{ id: 'viewed-1', bookingDate: '2026-11-03', amountMinor: -70n }]);
  const own = await named(sql, bob, 'bob-own', 'Bob own');
  await insertBookings(sql, own, [{ id: 'bob-own-1', bookingDate: '2026-11-03', amountMinor: -80n }]);
  const wallet = await app.manualAccounts.create(
    alice.userId,
    { bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR' },
    apiServerStart,
  );
  if (!('id' in wallet)) throw new Error(wallet.reason);
  await sql`insert into manual_entries (account_id, day, amount_minor, entered_at) values (${wallet.id}, '2026-11-03', 777, now())`;
  return { alice, bob };
}

function exported(server: ApiServer, cookie?: string): Promise<Response> {
  return server.get('/api/export/bookings', cookie);
}

async function expectAnswer(response: Response, status: number, reason: string): Promise<void> {
  expect(`${response.status} ${await response.text()}`).toBe(`${status} {"error":"${reason}"}`);
}

describe.skipIf(!databaseAvailable)('booking export', () => {
  const shared = sharedServer({ clock: () => now });
  let seeding: Promise<Seeded> | undefined;
  const seeded = (): Promise<Seeded> => {
    seeding ??= seedExport(shared());
    return seeding;
  };

  test('the export is one GET route that needs a session and a changed password', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => route.includes('/api/export'));
    expect(routes).toEqual(['GET /api/export/bookings']);
    await expectAnswer(await exported(server), 401, 'signInRequired');
    const dave = await seedUser(server.app, 'dave', null);
    await server.app.users.setPassword(dave.id, '$argon2id$x', true, apiServerStart);
    await expectAnswer(await exported(server, await signedIn(server.app, dave.id)), 403, 'passwordChangeRequired');
  });

  test('answers the owned and co-owned bookings with only the caller own categories as a quoted, formula-safe CSV attachment named after the Berlin day of the clock', async () => {
    const server = shared();
    const { alice } = await seeded();
    now = nextDayInBerlin;
    try {
      const response = await exported(server, alice.cookie);
      expect(response.status).toBe(200);
      expect({
        contentType: response.headers.get('content-type'),
        disposition: response.headers.get('content-disposition'),
        cache: response.headers.get('cache-control'),
        sniff: response.headers.get('x-content-type-options'),
      }).toEqual({
        contentType: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="finance-tracker-bookings-2026-12-05.csv"',
        cache: 'no-store',
        sniff: 'nosniff',
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)).toBe(
        `\uFEFF${header}\r\n` +
          '"account-alice-login","DE02500105170000000000","2026-01-05","2026-01-05","-12.34","EUR","text","",""\r\n' +
          '"account-bob-login","DE02500105170000000000","2026-01-05","2026-01-05","-12.34","EUR","text","",""\r\n' +
          '"Alpha","DE89370400440532013000","2026-11-03","2026-11-03","-2.00","EUR","Moved","","Transfer"\r\n' +
          '"Alpha","DE89370400440532013000","2026-11-03","2026-11-03","0.005","KWD","\'＝SUM(A1)","",""\r\n' +
          '"Zeta","DE89370400440532013000","2026-11-03","2026-11-03","-1.00","EUR","First","R-1",""\r\n' +
          '"account-bob-login","DE02500105170000000000","2026-11-04","2026-11-04","-3.00","EUR","Shop","",""\r\n' +
          '"account-bob-login","DE02500105170000000000","2026-11-04","2026-11-04","-4.00","EUR","Bakery","","Food"\r\n' +
          '"Giro ""main""","DE89370400440532013000","2026-11-28","2026-11-28","-90071992547409.93","EUR","\'=HYPERLINK(""x"")","\'-REF","\'@Home"\r\n' +
          '"Giro ""main""","DE89370400440532013000","2026-11-29","2026-11-29","2500.00","EUR","say ""hi"", then\r\nleave","\' =1+1","Transfer"\r\n',
      );
    } finally {
      now = apiServerStart;
    }
  });

  test("a co-owner gets their own categories on the shared account and none of the other owner's accounts", async () => {
    const server = shared();
    const { bob } = await seeded();
    const response = await exported(server, bob.cookie);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="finance-tracker-bookings-2026-12-04.csv"');
    expect(await response.text()).toBe(
      `${header}\r\n` +
        '"account-bob-login","DE02500105170000000000","2026-01-05","2026-01-05","-12.34","EUR","text","",""\r\n' +
        '"Bob own","DE89370400440532013000","2026-11-03","2026-11-03","-0.80","EUR","","",""\r\n' +
        '"Viewed","DE89370400440532013000","2026-11-03","2026-11-03","-0.70","EUR","","",""\r\n' +
        '"account-bob-login","DE02500105170000000000","2026-11-04","2026-11-04","-3.00","EUR","Shop","","Groceries"\r\n' +
        '"account-bob-login","DE02500105170000000000","2026-11-04","2026-11-04","-4.00","EUR","Bakery","","Groceries"\r\n',
    );
  });

  test('a user without owned accounts gets the header row only', async () => {
    const server = shared();
    const carol = await seedUser(server.app, 'carol', null);
    const response = await exported(server, await signedIn(server.app, carol.id));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="finance-tracker-bookings-2026-12-04.csv"');
    expect(await response.text()).toBe(`${header}\r\n`);
  });
});
