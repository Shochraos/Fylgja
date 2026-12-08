import { describe, expect, test } from 'bun:test';
import { createExportRoutes } from '../../src/http/export-routes';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart, withServer } from '../fixtures/api-server';
import { type Reader, seedAccount, seedBookings, seedReader, signedIn } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

const header = '"account","iban","booking_date","value_date","amount","currency","description","bank_reference","category"';

const nextDayInBerlin = new Date('2026-12-04T23:30:00.000Z');

function exported(server: ApiServer, cookie?: string): Promise<Response> {
  return server.get('/api/export/bookings', cookie);
}

async function expectAnswer(response: Response, status: number, reason: string): Promise<void> {
  expect(`${response.status} ${await response.text()}`).toBe(`${status} {"error":"${reason}"}`);
}

async function member(server: ApiServer, username: string): Promise<{ readonly id: string; readonly cookie: string }> {
  const user = await server.app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, apiServerStart);
  if (user === 'usernameTaken') throw new Error('taken');
  return { id: user.id, cookie: await signedIn(server.app, user.id) };
}

async function seedTwoAccounts(server: ApiServer): Promise<Reader> {
  const { app, sql } = server;
  const alice = await seedReader(app, sql, 'alice');
  const giro = await seedAccount(sql, alice, 'alice-giro');
  await sql`update accounts set display_name = ${'Giro "main"'} where id = ${giro}`;
  const [rent = '', salary = ''] = await seedBookings(sql, giro, [
    { bookingDate: '2026-11-03', amountMinor: -123456n },
    { bookingDate: '2026-11-28', amountMinor: 250000n },
  ]);
  await sql`update bookings set description = ${'=HYPERLINK("x")'}, bank_reference = ${'R-7'} where id = ${rent}`;
  const home = await app.categories.create(alice.userId, { name: 'Home', colour: 2 });
  if (typeof home === 'string') throw new Error(home);
  expect(await app.categories.assign(alice.userId, [rent], home.id)).toBe('done');
  const transfer = (await app.categories.list(alice.userId)).find((entry) => entry.builtIn === 'transfer');
  if (transfer === undefined) throw new Error('no Transfer');
  expect(await app.categories.assign(alice.userId, [salary], transfer.id)).toBe('done');
  return alice;
}

test('serves the export routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createExportRoutes(context))).toEqual(['GET /bookings']);
  });
});

describe.skipIf(!databaseAvailable)('export routes', () => {
  test('GET /api/export/bookings answers signInRequired without a session', async () => {
    await withServer(async (server) => {
      await expectAnswer(await exported(server), 401, 'signInRequired');
    });
  });

  test('during a forced password change the export answers passwordChangeRequired', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await server.app.users.setPassword(alice.id, '$argon2id$x', true, apiServerStart);
      await expectAnswer(await exported(server, alice.cookie), 403, 'passwordChangeRequired');
    });
  });

  test('answers the CSV of two accounts as an attachment named after the Berlin day of the clock', async () => {
    await withServer(
      async (server) => {
        const alice = await seedTwoAccounts(server);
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
            '"Giro ""main""","DE89370400440532013000","2026-11-03","2026-11-03","-1234.56","EUR","\'=HYPERLINK(""x"")","R-7","Home"\r\n' +
            '"Giro ""main""","DE89370400440532013000","2026-11-28","2026-11-28","2500.00","EUR","text 1","","Transfer"\r\n',
        );
      },
      { clock: () => nextDayInBerlin },
    );
  });

  test('a user without owned accounts gets the header row only', async () => {
    await withServer(async (server) => {
      const carol = await member(server, 'carol');
      const response = await exported(server, carol.cookie);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe('attachment; filename="finance-tracker-bookings-2026-12-04.csv"');
      expect(await response.text()).toBe(`${header}\r\n`);
    });
  });
});
