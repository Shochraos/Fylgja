import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import { daysOfMonth } from '../../src/dates/calendar-month';
import type { AppContext } from '../../src/http/app-context';
import { createCashBalanceRoutes, createNetWorthRoutes, createOverviewRoutes } from '../../src/http/net-worth-routes';
import { PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { PostgresManualBanks } from '../../src/storage/postgres-manual-banks';
import { PostgresManualEntries } from '../../src/storage/postgres-manual-entries';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, withServer } from '../fixtures/api-server';
import {
  body,
  expectFailure,
  grantViewer,
  pinHeldTimes,
  type Reader,
  seedAccount,
  seedClosingRun,
  seedReader,
  seedSnapshot,
} from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const clock = () => new Date('2026-02-10T09:00:00.000Z');
const heldAt = '2026-02-01T06:00:00.000Z';
const routes = ['/api/overview', '/api/net-worth/history', '/api/cash-balance'];

async function reader(app: AppContext, sql: SQL, name: string): Promise<Reader> {
  const seeded = await seedReader(app, sql, name);
  await pinHeldTimes(sql, seeded.held, heldAt);
  return seeded;
}

async function seedChecking(sql: SQL, owner: Reader): Promise<string> {
  const id = await seedAccount(sql, owner, 'checking');
  await sql`update accounts set kind = 'checking', display_name = 'Daily' where id = ${id}`;
  const run = { from: '2026-01-01', to: '2026-02-08', day: '2026-02-08', amountMinor: 10000n, finishedAt: heldAt };
  await seedSnapshot(sql, id, await seedClosingRun(sql, id, run), 10001n, heldAt);
  return id;
}

interface ManualSeed {
  readonly bankId: string;
  readonly broker: string;
  readonly wallet: string;
}

async function seedManual(app: AppContext, owner: Reader): Promise<ManualSeed> {
  const bank = await new PostgresManualBanks(app.db).create(owner.userId, 'Broker bank', clock());
  if (!('id' in bank)) throw new Error(bank.reason);
  const accounts = new PostgresManualAccounts(app.db);
  const broker = await accounts.create(
    owner.userId,
    { bankId: bank.id, displayName: 'Broker', kind: 'securities', currency: 'EUR' },
    clock(),
  );
  const wallet = await accounts.create(owner.userId, { bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR' }, clock());
  if (!('id' in broker) || !('id' in wallet)) throw new Error('not created');
  const entries = new PostgresManualEntries(app.db);
  await entries.put(owner.userId, broker.id, { day: '2026-01-20', amountMinor: 20000n, paidInMinor: 15000n }, clock());
  await entries.put(owner.userId, broker.id, { day: '2026-02-03', amountMinor: 21000n, paidInMinor: 15000n }, clock());
  await entries.put(owner.userId, wallet.id, { day: '2026-02-01', amountMinor: 3000n, paidInMinor: null }, clock());
  return { bankId: bank.id, broker: broker.id, wallet: wallet.id };
}

async function text(server: ApiServer, path: string, owner: Reader): Promise<string> {
  const response = await server.get(path, owner.cookie);
  expect(`${path} ${response.status}`).toBe(`${path} 200`);
  return response.text();
}

test('serves the overview, net worth and cash balance routes as GET routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createOverviewRoutes(context))).toEqual(['GET /']);
    expect(routeKeys(createNetWorthRoutes(context))).toEqual(['GET /history']);
    expect(routeKeys(createCashBalanceRoutes(context))).toEqual(['GET /']);
  });
});

describe.skipIf(!databaseAvailable)('net worth routes', () => {
  test('every route answers signInRequired without a session', async () => {
    await withServer(async (server) => {
      for (const path of routes) {
        const response = await server.get(path);
        expect(`${path} ${response.status} ${await response.text()}`).toBe(`${path} 401 {"error":"signInRequired"}`);
      }
    });
  });

  test('an account of another user answers the same notFound as a missing one', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const bob = await reader(server.app, server.sql, 'bob');
        await expectFailure(server, `/api/cash-balance?accounts=${bob.held.accountId}`, alice, 404, 'notFound');
        await expectFailure(server, `/api/cash-balance?accounts=${alice.held.accountId},${bob.held.accountId}`, alice, 404, 'notFound');
        await expectFailure(server, '/api/cash-balance?accounts=00000000-0000-4000-8000-000000000000', alice, 404, 'notFound');
      },
      { clock },
    );
  });

  test('an account ID in upper case finds the same readable account', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const id = alice.held.accountId;
        const upper = await body(server, `/api/cash-balance?accounts=${id.toUpperCase()}`, alice);
        expect(upper).toEqual(await body(server, `/api/cash-balance?accounts=${id}`, alice));
      },
      { clock },
    );
  });

  test('refuses invalid query values with invalidRequest', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const ids = (count: number) => Array.from({ length: count }, () => alice.held.accountId).join(',');
        for (const path of [
          '/api/net-worth/history?months=0',
          '/api/net-worth/history?months=37',
          '/api/net-worth/history?months=012',
          '/api/net-worth/history?investments=yes',
          '/api/overview?investments=yes',
          '/api/overview?liabilities=1',
          '/api/overview?investments=TRUE',
          '/api/cash-balance?month=2026-13',
          '/api/cash-balance?month=1999-12',
          '/api/cash-balance?month=2026-2',
          '/api/cash-balance?accounts=',
          '/api/cash-balance?accounts=not-a-guid',
          `/api/cash-balance?accounts=${alice.held.accountId},`,
          `/api/cash-balance?accounts=${ids(21)}`,
        ])
          await expectFailure(server, path, alice, 400, 'invalidRequest');
        await body(server, `/api/cash-balance?accounts=${ids(20)}`, alice);
      },
      { clock },
    );
  });

  test('a viewer reads the cash balance of an account shared with them', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const bob = await reader(server.app, server.sql, 'bob');
        await grantViewer(server.sql, alice.userId, { accountId: bob.held.accountId });
        expect(await body(server, `/api/cash-balance?month=2026-01&accounts=${bob.held.accountId}`, alice)).toMatchObject({
          month: '2026-01',
          currency: 'EUR',
          current: { amountMinor: '100000', observedAt: '2026-01-31T12:00:00.000Z' },
        });
      },
      { clock },
    );
  });

  test('a repeated query parameter uses its first value', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const history = (await body(server, '/api/net-worth/history?months=2&months=40', alice)) as { points: unknown[] };
        expect(history.points).toHaveLength(3);
        await expectFailure(server, '/api/net-worth/history?months=40&months=2', alice, 400, 'invalidRequest');
      },
      { clock },
    );
  });

  test('an owned item under a bank login the user does not hold forms a group per bank code without any login ID', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const bob = await reader(server.app, server.sql, 'bob');
        await server.sql`delete from depot_access where depot_id = ${alice.held.depotId}`;
        await server.sql`update account_access set user_id = ${bob.userId} where account_id = ${alice.held.accountId}`;
        await server.sql`update account_access set user_id = ${alice.userId} where account_id = ${bob.held.accountId}`;
        await server.sql`delete from depot_access where depot_id = ${bob.held.depotId}`;
        const response = await text(server, '/api/overview', alice);
        expect(response).not.toContain(bob.held.loginId);
        const overview = JSON.parse(response) as { banks: { id: string; login?: null }[]; shared: unknown[]; netWorth: unknown };
        expect(overview.banks).toEqual([
          expect.objectContaining({ id: alice.held.loginId, label: 'ING', lastCompleteSync: null, subtotals: [], items: [] }),
          {
            id: null,
            login: null,
            bankCode: '50010517',
            lastCompleteSync: heldAt,
            subtotals: [{ amountMinor: '100000', currency: 'EUR' }],
            items: [
              {
                kind: 'account',
                id: bob.held.accountId,
                accountKind: null,
                displayName: 'account-bob-login',
                iban: 'DE02500105170000000000',
                currency: 'EUR',
                role: 'owner',
                sharedBy: null,
                counted: true,
                balance: { amountMinor: '100000', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' },
                monthChange: { amountMinor: '500', currency: 'EUR' },
                through: '2026-01-31',
                lastCompleteSync: heldAt,
              },
            ],
          },
        ]);
        expect(overview.shared).toEqual([]);
        expect(overview.netWorth).toMatchObject({ totals: [{ currency: 'EUR', total: { amountMinor: '100000', currency: 'EUR' } }] });
      },
      { clock },
    );
  });

  test('a co-owner sees a joint account in its bank code group with its sharer, and no login ID of another holder', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const bob = await reader(server.app, server.sql, 'bob');
        await insertAccess(server.sql, 'account', bob.held.accountId, alice.userId, 'owner', bob.userId);
        await insertAccess(server.sql, 'depot', bob.held.depotId, alice.userId, 'viewer', bob.userId);
        const response = await text(server, '/api/overview', alice);
        expect(response).not.toContain(bob.held.loginId);
        const overview = JSON.parse(response) as {
          banks: { id: string | null; bankCode?: string; items: { id: string; sharedBy: unknown; counted: boolean }[] }[];
          shared: { sharedBy: unknown; items: { id: string; sharedBy: unknown; counted: boolean }[] }[];
          netWorth: { totals: { total: { amountMinor: string } }[] };
        };
        const bobAsSharer = { username: 'bob', displayName: 'bob' };
        expect(
          overview.banks.map((bank) => [
            bank.id,
            bank.bankCode ?? null,
            bank.items.map(({ id, sharedBy, counted }) => [id, sharedBy, counted]),
          ]),
        ).toEqual([
          [
            alice.held.loginId,
            null,
            [
              [alice.held.accountId, null, true],
              [alice.held.depotId, null, true],
            ],
          ],
          [null, '50010517', [[bob.held.accountId, bobAsSharer, true]]],
        ]);
        expect(overview.shared).toEqual([
          { sharedBy: bobAsSharer, items: [expect.objectContaining({ id: bob.held.depotId, sharedBy: bobAsSharer, counted: false })] },
        ]);
        expect(overview.netWorth.totals.map(({ total }) => total.amountMinor)).toEqual(['700000']);
      },
      { clock },
    );
  });

  test('a manual account ID answers the cash balance with notFound', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const { wallet } = await seedManual(server.app, alice);
        await expectFailure(server, `/api/cash-balance?accounts=${wallet}`, alice, 404, 'notFound');
      },
      { clock },
    );
  });

  test('GET /api/overview answers the manual groups and counts them in the net worth', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const { bankId, broker, wallet } = await seedManual(server.app, alice);
        const overview = JSON.parse(await text(server, '/api/overview', alice)) as { manual: unknown; netWorth: unknown };
        const item = (id: string, displayName: string, accountKind: string) => ({
          kind: 'manual',
          id,
          displayName,
          accountKind,
          currency: 'EUR',
          role: 'owner',
          sharedBy: null,
          counted: true,
        });
        expect(overview.manual).toEqual([
          {
            bank: { id: bankId, name: 'Broker bank' },
            lastEntryDay: '2026-02-03',
            subtotals: [{ amountMinor: '21000', currency: 'EUR' }],
            items: [
              {
                ...item(broker, 'Broker', 'securities'),
                balance: { amountMinor: '21000', currency: 'EUR', day: '2026-02-03' },
                paidIn: { amountMinor: '15000', currency: 'EUR' },
                gain: { amountMinor: '6000', currency: 'EUR' },
                monthChange: { amountMinor: '1000', currency: 'EUR' },
              },
            ],
          },
          {
            bank: null,
            lastEntryDay: '2026-02-01',
            subtotals: [{ amountMinor: '3000', currency: 'EUR' }],
            items: [
              {
                ...item(wallet, 'Wallet', 'cash'),
                balance: { amountMinor: '3000', currency: 'EUR', day: '2026-02-01' },
                paidIn: null,
                gain: null,
                monthChange: null,
              },
            ],
          },
        ]);
        expect(overview.netWorth).toMatchObject({
          totals: [{ currency: 'EUR', total: { amountMinor: '624000', currency: 'EUR' } }],
          missing: [],
          changeMissing: [wallet],
        });
      },
      { clock },
    );
  });

  test('a mixed-currency choice answers invalidRequest', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const dollars = await seedAccount(server.sql, alice, 'dollars');
        await server.sql`update accounts set currency = 'USD' where id = ${dollars}`;
        await expectFailure(server, `/api/cash-balance?accounts=${alice.held.accountId},${dollars}`, alice, 400, 'invalidRequest');
      },
      { clock },
    );
  });

  test('GET /api/overview answers banks with login state, shared items and the net worth', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const bob = await reader(server.app, server.sql, 'bob');
        await grantViewer(server.sql, alice.userId, { accountId: bob.held.accountId });
        await server.sql`update depot_holdings set acquisition_price = '450.125', acquisition_currency = 'EUR' where statement_id in (
        select id from depot_statements where depot_id = ${alice.held.depotId})`;
        const response = await text(server, '/api/overview?investments=true&liabilities=false', alice);
        const account = (id: string, role: string, counted: boolean, displayName: string) => ({
          kind: 'account',
          id,
          accountKind: null,
          displayName,
          iban: 'DE02500105170000000000',
          currency: 'EUR',
          role,
          sharedBy: null,
          counted,
          balance: { amountMinor: '100000', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' },
          monthChange: { amountMinor: '500', currency: 'EUR' },
          through: '2026-01-31',
          lastCompleteSync: heldAt,
        });
        expect(JSON.parse(response)).toEqual({
          banks: [
            {
              id: alice.held.loginId,
              bank: 'ing',
              label: 'ING',
              credentials: 'missing',
              authHalted: false,
              approvalNeededSince: null,
              webSignIn: { confirmedAt: null, dueAt: null, status: 'unknown' },
              interrupted: false,
              run: null,
              lastRun: null,
              lastCompleteSync: heldAt,
              subtotals: [{ amountMinor: '600000', currency: 'EUR' }],
              items: [
                account(alice.held.accountId, 'owner', true, 'account-alice-login'),
                {
                  kind: 'depot',
                  id: alice.held.depotId,
                  displayName: 'depot-alice-login',
                  depotNumber: '0000000045',
                  role: 'owner',
                  sharedBy: null,
                  counted: true,
                  value: { amountMinor: '500000', currency: 'EUR', statementDate: '2026-01-31' },
                  paidIn: { amountMinor: '450125', currency: 'EUR' },
                  gain: { amountMinor: '49875', currency: 'EUR' },
                  monthChange: { amountMinor: '0', currency: 'EUR' },
                  lastCompleteSync: heldAt,
                },
              ],
            },
          ],
          shared: [{ sharedBy: null, items: [account(bob.held.accountId, 'viewer', false, 'account-bob-login')] }],
          manual: [],
          netWorth: {
            totals: [
              {
                currency: 'EUR',
                total: { amountMinor: '600000', currency: 'EUR' },
                changeSinceMonthEnd: { amountMinor: '500', currency: 'EUR' },
                split: {
                  cash: null,
                  savings: null,
                  investments: { amountMinor: '500000', currency: 'EUR' },
                  liabilities: null,
                  other: { amountMinor: '100000', currency: 'EUR' },
                },
              },
            ],
            missing: [],
            changeMissing: [],
          },
        });
      },
      { clock },
    );
  });

  test('GET /api/net-worth/history answers month ends oldest first and today, twelve months by default', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        const response = await text(server, '/api/net-worth/history?months=2&investments=false', alice);
        expect(JSON.parse(response)).toEqual({
          points: [
            { day: '2025-12-31', totals: [], missing: [alice.held.accountId] },
            { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: '99500' }], missing: [] },
            { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: '100000' }], missing: [] },
          ],
        });
        const defaults = (await body(server, '/api/net-worth/history', alice)) as { points: { day: string }[] };
        expect(defaults.points.map((point) => point.day)).toEqual([
          '2025-02-28',
          '2025-03-31',
          '2025-04-30',
          '2025-05-31',
          '2025-06-30',
          '2025-07-31',
          '2025-08-31',
          '2025-09-30',
          '2025-10-31',
          '2025-11-30',
          '2025-12-31',
          '2026-01-31',
          '2026-02-10',
        ]);
      },
      { clock },
    );
  });

  test('GET /api/cash-balance answers the daily cash of the owned checking accounts', async () => {
    await withServer(
      async (server) => {
        const alice = await reader(server.app, server.sql, 'alice');
        await seedChecking(server.sql, alice);
        const response = await text(server, '/api/cash-balance', alice);
        expect(JSON.parse(response)).toEqual({
          month: '2026-02',
          currency: 'EUR',
          days: daysOfMonth('2026-02').map((day) => ({ day, amountMinor: day <= '2026-02-08' ? '10000' : null })),
          previousDays: daysOfMonth('2026-01').map((day) => ({ day, amountMinor: '10000' })),
          current: { amountMinor: '10001', observedAt: heldAt },
        });
        const empty = await reader(server.app, server.sql, 'carol');
        expect(await body(server, '/api/cash-balance?month=2025-12', empty)).toEqual({
          month: '2025-12',
          currency: null,
          days: daysOfMonth('2025-12').map((day) => ({ day, amountMinor: null })),
          previousDays: daysOfMonth('2025-11').map((day) => ({ day, amountMinor: null })),
          current: null,
        });
      },
      { clock },
    );
  });
});
