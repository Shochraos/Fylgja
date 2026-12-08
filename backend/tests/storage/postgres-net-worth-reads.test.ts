import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { DepotStatementFigures } from '../../src/net-worth/figures';
import type { Database } from '../../src/storage/database';
import { type AccountFigures, type DepotFigures, PostgresNetWorthReads } from '../../src/storage/postgres-net-worth-reads';
import { withServer } from '../fixtures/api-server';
import {
  seedAccount,
  seedBookings,
  seedClosingRun,
  seedDepot,
  seedHoldings,
  seedReader,
  seedRun,
  seedSnapshot,
  seedStatement,
} from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { databaseAvailable } from '../fixtures/test-database';

const february = { from: '2026-02-01', to: '2026-02-28', day: '2026-02-28', amountMinor: 1000n, finishedAt: '2026-03-01T06:00:00Z' };
const march = { from: '2026-03-01', to: '2026-03-31', day: '2026-03-31', amountMinor: 2000n, finishedAt: '2026-04-01T06:00:00Z' };

function itemOf<T extends { readonly id: string }>(items: readonly T[], id: string): T {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error('missing item');
  return item;
}

async function grantViewer(sql: SQL, userId: string, accountId: string, depotId: string): Promise<void> {
  await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${userId}, 'viewer')`;
  await sql`insert into depot_access (depot_id, user_id, role) values (${depotId}, ${userId}, 'viewer')`;
}

describe('PostgresNetWorthReads snapshot', () => {
  test('reads each item kind inside one read-only repeatable-read transaction', async () => {
    const configs: unknown[] = [];
    const db = {
      transaction: (_: unknown, config: unknown) => {
        configs.push(config);
        return Promise.resolve([]);
      },
    } as unknown as Database;
    const reads = new PostgresNetWorthReads(db);
    expect(await reads.accounts('user', '2026-01-01')).toEqual([]);
    expect(await reads.depots('user', '2026-01-01')).toEqual([]);
    const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' };
    expect(configs).toEqual([snapshotRead, snapshotRead]);
  });
});

describe.skipIf(!databaseAvailable)('PostgresNetWorthReads', () => {
  test('a complete run without a closing row extends neither coverage nor current nor the last sync', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const read = await seedAccount(sql, alice, 'read');
      const imported = await seedAccount(sql, alice, 'imported');
      await seedSnapshot(sql, read, await seedClosingRun(sql, read, february), 1100n, '2026-03-01T06:00:00Z');
      await seedSnapshot(sql, read, await seedClosingRun(sql, read, march), 1300n, '2026-04-01T06:00:00Z');
      for (const accountId of [read, imported]) {
        const importRun = await seedRun(sql, accountId, '2026-04-05T10:00:00Z');
        await seedSnapshot(sql, accountId, importRun, 9999n, '2026-04-05T10:00:00Z');
      }
      const figures = await app.netWorthReads.accounts(alice.userId, '2026-01-01');
      expect(itemOf(figures, read)).toMatchObject({
        history: { closingDay: '2026-03-31', closingMinor: 2000n, coverageFrom: '2026-02-01' },
        current: { amountMinor: 1300n, observedAt: new Date('2026-04-01T06:00:00Z') },
        lastCompleteSync: new Date('2026-04-01T06:00:00Z'),
      });
      expect(itemOf(figures, imported)).toMatchObject({ history: null, current: null, lastCompleteSync: null });
    });
  });

  test('the closing row with the newest day anchors the history, ties going to the newest row', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const accountId = await seedAccount(sql, alice, 'anchor');
      await seedClosingRun(sql, accountId, { ...march, finishedAt: '2026-04-05T06:00:00Z' });
      await seedClosingRun(sql, accountId, { ...march, from: '2026-03-15', amountMinor: 2500n, finishedAt: '2026-04-02T06:00:00Z' });
      await seedClosingRun(sql, accountId, { ...february, finishedAt: '2026-04-03T06:00:00Z' });
      const figures = itemOf(await app.netWorthReads.accounts(alice.userId, '2026-01-01'), accountId);
      expect(figures.history).toEqual({ closingDay: '2026-03-31', closingMinor: 2500n, coverageFrom: '2026-02-01', dailySums: [] });
      expect(figures.lastCompleteSync).toEqual(new Date('2026-04-05T06:00:00Z'));
    });
  });

  test('a two-day gap between bank reads ends the coverage at the later window', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const accountId = await seedAccount(sql, alice, 'gap');
      await seedClosingRun(sql, accountId, { ...february, to: '2026-02-26', day: '2026-02-26' });
      await seedClosingRun(sql, accountId, march);
      const figures = itemOf(await app.netWorthReads.accounts(alice.userId, '2026-01-01'), accountId);
      expect(figures.history?.coverageFrom).toBe('2026-03-01');
    });
  });

  test('daily sums cover the days after since up to the closing day, and coverage starts no earlier than since', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const accountId = await seedAccount(sql, alice, 'sums');
      await seedClosingRun(sql, accountId, { ...march, to: '2026-03-20', day: '2026-03-20' });
      await seedBookings(sql, accountId, [
        { bookingDate: '2026-03-01', amountMinor: 7n },
        { bookingDate: '2026-03-05', amountMinor: -100n },
        { bookingDate: '2026-03-10', amountMinor: -200n },
        { bookingDate: '2026-03-10', amountMinor: -300n },
        { bookingDate: '2026-03-20', amountMinor: 50n },
        { bookingDate: '2026-03-21', amountMinor: 999n },
      ]);
      const figures = itemOf(await app.netWorthReads.accounts(alice.userId, '2026-03-05'), accountId);
      expect(figures.history?.dailySums).toEqual([
        { day: '2026-03-10', amountMinor: -500n },
        { day: '2026-03-20', amountMinor: 50n },
      ]);
      expect(figures.history?.coverageFrom).toBe('2026-03-05');
    });
  });

  test('lists viewer items with their role and never another user items', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const bob = await seedReader(app, sql, 'bob');
      const hiddenAccount = await seedAccount(sql, bob, 'hidden-account');
      const hiddenDepot = await seedDepot(sql, bob, 'hidden-depot');
      await grantViewer(sql, alice.userId, bob.held.accountId, bob.held.depotId);
      const accounts = await app.netWorthReads.accounts(alice.userId, '2025-12-31');
      const depots = await app.netWorthReads.depots(alice.userId, '2026-01-01');
      expect(accounts.map((account) => account.id).sort()).toEqual([alice.held.accountId, bob.held.accountId].sort());
      expect(depots.map((depot) => depot.id).sort()).toEqual([alice.held.depotId, bob.held.depotId].sort());
      expect([hiddenAccount, hiddenDepot].some((id) => [...accounts, ...depots].some((item) => item.id === id))).toBe(false);
      expect(itemOf(accounts, bob.held.accountId)).toEqual({
        id: bob.held.accountId,
        role: 'viewer',
        loginId: null,
        sharedBy: null,
        bankCode: '50010517',
        iban: 'DE02500105170000000000',
        currency: 'EUR',
        displayName: bob.held.accountKey,
        accountKind: null,
        through: '2026-01-31',
        current: { amountMinor: 100000n, observedAt: new Date('2026-01-31T12:00:00Z') },
        lastCompleteSync: expect.any(Date),
        history: {
          closingDay: '2026-01-31',
          closingMinor: 99500n,
          coverageFrom: '2026-01-01',
          dailySums: [{ day: '2026-01-05', amountMinor: -1234n }],
        },
      } satisfies AccountFigures);
      expect(itemOf(depots, bob.held.depotId)).toMatchObject({
        role: 'viewer',
        loginId: null,
        sharedBy: null,
        bankCode: '50010517',
        depotNumber: '0000000045',
        displayName: 'depot-bob-login',
      });
      expect(itemOf(accounts, alice.held.accountId).role).toBe('owner');
    });
  });

  test('figures carry the login ID only for its holder and sharedBy from the granter of the own row', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const bob = await seedReader(app, sql, 'bob');
      const detached = await seedAccount(sql, alice, 'detached');
      await sql`update accounts set login_id = null where id = ${detached}`;
      await insertAccess(sql, 'account', alice.held.accountId, bob.userId, 'owner', alice.userId);
      await insertAccess(sql, 'account', detached, bob.userId, 'owner', alice.userId);
      await insertAccess(sql, 'depot', alice.held.depotId, bob.userId, 'viewer', alice.userId);
      const aliceShares = { username: 'alice', displayName: 'alice' };
      const facts = (items: readonly (AccountFigures | DepotFigures)[]) =>
        items.map(({ id, role, loginId, sharedBy }) => ({ id, role, loginId, sharedBy }));
      expect(facts(await app.netWorthReads.accounts(bob.userId, '2026-01-01'))).toEqual([
        { id: alice.held.accountId, role: 'owner', loginId: null, sharedBy: aliceShares },
        { id: bob.held.accountId, role: 'owner', loginId: bob.held.loginId, sharedBy: null },
        { id: detached, role: 'owner', loginId: null, sharedBy: aliceShares },
      ]);
      expect(facts(await app.netWorthReads.depots(bob.userId, '2026-01-01'))).toEqual([
        { id: alice.held.depotId, role: 'viewer', loginId: null, sharedBy: aliceShares },
        { id: bob.held.depotId, role: 'owner', loginId: bob.held.loginId, sharedBy: null },
      ]);
      expect(facts(await app.netWorthReads.accounts(alice.userId, '2026-01-01'))).toEqual([
        { id: alice.held.accountId, role: 'owner', loginId: alice.held.loginId, sharedBy: null },
        { id: detached, role: 'owner', loginId: null, sharedBy: null },
      ]);
      await sql`update bank_logins set user_id = null where id = ${alice.held.loginId}`;
      expect((await app.netWorthReads.accounts(alice.userId, '2026-01-01')).map(({ loginId }) => loginId)).toEqual([null, null]);
      expect((await app.netWorthReads.depots(alice.userId, '2026-01-01')).map(({ loginId }) => loginId)).toEqual([null]);
    });
  });

  test('depot statements start six days before since while latest stays the newest', async () => {
    await withServer(async ({ app, sql }) => {
      const alice = await seedReader(app, sql, 'alice');
      const active = await seedDepot(sql, alice, 'active');
      const stale = await seedDepot(sql, alice, 'stale');
      const empty = await seedDepot(sql, alice, 'empty');
      for (const day of ['2026-02-22', '2026-02-23', '2026-02-28']) await seedStatement(sql, active, day, 5n);
      await seedHoldings(sql, await seedStatement(sql, active, '2026-03-10', null));
      await seedStatement(sql, stale, '2026-01-10', 7n);
      const depots = await app.netWorthReads.depots(alice.userId, '2026-03-01');
      const newest: DepotStatementFigures = {
        statementDate: '2026-03-10',
        observedAt: new Date('2026-03-10T18:00:00Z'),
        totalMinor: null,
        totalCurrency: null,
        holdings: [
          {
            quantity: '0.000001',
            quantityKind: 'units',
            valueMinor: 9007199254740993n,
            valueCurrency: 'EUR',
            acquisitionPrice: '0.1',
            acquisitionCurrency: 'USD',
          },
          {
            quantity: '1000.5',
            quantityKind: 'nominal',
            valueMinor: -1n,
            valueCurrency: 'EUR',
            acquisitionPrice: null,
            acquisitionCurrency: null,
          },
        ],
      };
      const activeFigures: DepotFigures = itemOf(depots, active);
      expect(activeFigures.statements.map((statement) => statement.statementDate)).toEqual(['2026-02-23', '2026-02-28', '2026-03-10']);
      expect(activeFigures.statements[0]).toMatchObject({ totalMinor: 5n, totalCurrency: 'EUR', holdings: [] });
      expect(activeFigures.statements.at(-1)).toEqual(newest);
      expect(activeFigures.latest).toEqual(newest);
      expect(activeFigures.lastCompleteSync).toEqual(new Date('2026-03-10T18:00:00Z'));
      expect(itemOf(depots, stale)).toMatchObject({ statements: [], latest: { statementDate: '2026-01-10', totalMinor: 7n } });
      expect(itemOf(depots, empty)).toMatchObject({ statements: [], latest: null, lastCompleteSync: null });
    });
  });
});
