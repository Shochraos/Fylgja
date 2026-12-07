import { describe, expect, test } from 'bun:test';
import type { SQL } from 'bun';
import type { AppContext } from '../src/http/app-context';
import { BankLoginReads } from '../src/read-api/bank-login-reads';
import type { CashBalance } from '../src/read-api/cash-balance';
import { NetWorthReads } from '../src/read-api/net-worth-reads';
import type { Overview, OverviewEntry } from '../src/read-api/overview-groups';
import { PostgresManualAccounts } from '../src/storage/postgres-manual-accounts';
import { PostgresManualEntries } from '../src/storage/postgres-manual-entries';
import { withServer } from './fixtures/api-server';
import {
  grantViewer,
  pinHeldTimes,
  type Reader,
  seedAccount,
  seedBookings,
  seedClosingRun,
  seedReader,
  seedSnapshot,
} from './fixtures/read-api-data';
import { databaseAvailable } from './fixtures/test-database';

const clock = () => new Date('2026-02-10T09:00:00.000Z');
const all = { investments: true, liabilities: true };
const heldAt = '2026-02-01T06:00:00.000Z';

interface ReadRun {
  readonly from: string;
  readonly amountMinor: bigint;
  readonly finishedAt: string;
}

function reads(app: AppContext): NetWorthReads {
  return new NetWorthReads(app.netWorthReads, app.manualReads, new BankLoginReads(app.bankLogins, app.runner, clock), clock);
}

function idOf(entry: OverviewEntry): string {
  return entry.kind === 'account' ? entry.account.id : entry.depot.id;
}

function entryOf(overview: Overview, id: string): OverviewEntry {
  const entry = [...overview.banks, ...overview.shared].flatMap((group) => group.entries).find((candidate) => idOf(candidate) === id);
  if (entry === undefined) throw new Error('missing entry');
  return entry;
}

function subtotalSums(overview: Overview): Record<string, bigint> {
  const sums: Record<string, bigint> = {};
  for (const bank of overview.banks)
    for (const { currency, amountMinor } of bank.subtotals) sums[currency] = (sums[currency] ?? 0n) + amountMinor;
  return sums;
}

function totals(overview: Overview): Record<string, bigint> {
  return Object.fromEntries(overview.netWorth.totals.map(({ currency, totalMinor }) => [currency, totalMinor]));
}

async function seedManualCash(app: AppContext, userId: string, entries: readonly { day: string; amountMinor: bigint }[]): Promise<string> {
  const created = await new PostgresManualAccounts(app.db).create(
    userId,
    { bankId: null, displayName: 'Wallet', kind: 'cash', currency: 'EUR' },
    clock(),
  );
  if (!('id' in created)) throw new Error(created.reason);
  for (const entry of entries) await new PostgresManualEntries(app.db).put(userId, created.id, { ...entry, paidInMinor: null }, clock());
  return created.id;
}

async function aliceWithHeldTimes(app: AppContext, sql: SQL): Promise<Reader> {
  const alice = await seedReader(app, sql, 'alice');
  await pinHeldTimes(sql, alice.held, heldAt);
  return alice;
}

async function seedReadAccount(sql: SQL, reader: Reader, key: string, kind: string | null, run: ReadRun): Promise<string> {
  const id = await seedAccount(sql, reader, key);
  await sql`update accounts set kind = ${kind} where id = ${id}`;
  const closing = { from: run.from, to: '2026-02-08', day: '2026-02-08', amountMinor: run.amountMinor, finishedAt: run.finishedAt };
  await seedSnapshot(sql, id, await seedClosingRun(sql, id, closing), run.amountMinor + 1n, run.finishedAt);
  return id;
}

function cashDays(cash: CashBalance | 'notFound' | 'invalidRequest'): Record<string, bigint | null> {
  if (typeof cash === 'string') throw new Error(cash);
  return Object.fromEntries([...cash.previousDays, ...cash.days].map(({ day, amountMinor }) => [day, amountMinor]));
}

describe.skipIf(!databaseAvailable)('NetWorthReads overview', () => {
  test('bank subtotals add up to the net worth with and without investments, and the split adds up to the total', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const savings = await seedReadAccount(sql, alice, 'savings', 'savings', {
          from: '2026-01-01',
          amountMinor: 2000n,
          finishedAt: heldAt,
        });
        const card = await seedReadAccount(sql, alice, 'card', 'creditCard', {
          from: '2026-01-01',
          amountMinor: -300n,
          finishedAt: heldAt,
        });
        const full = await reads(app).overview(alice.userId, all);
        expect(totals(full)).toEqual({ EUR: 601702n });
        expect(subtotalSums(full)).toEqual({ EUR: 601702n });
        expect(full.netWorth.totals[0]?.split).toEqual({
          cash: null,
          savings: 2001n,
          investments: 500000n,
          liabilities: -299n,
          other: 100000n,
        });
        expect(full.change).toEqual({ changes: [{ currency: 'EUR', amountMinor: 502n }], missing: [] });
        expect(entryOf(full, savings)).toMatchObject({ counted: true, monthChange: 1n });
        expect(entryOf(full, card)).toMatchObject({ counted: true, monthChange: 1n });
        expect(entryOf(full, alice.held.accountId)).toMatchObject({ counted: true, monthChange: 500n });
        expect(entryOf(full, alice.held.depotId)).toMatchObject({
          counted: true,
          value: { amountMinor: 500000n, statementDate: '2026-01-31' },
          paidIn: null,
          gain: null,
          monthChange: 0n,
        });
        const withoutInvestments = await reads(app).overview(alice.userId, { investments: false, liabilities: true });
        expect(totals(withoutInvestments)).toEqual({ EUR: 101702n });
        expect(subtotalSums(withoutInvestments)).toEqual({ EUR: 101702n });
        expect(entryOf(withoutInvestments, alice.held.depotId)).toMatchObject({ counted: false, value: { amountMinor: 500000n } });
        const withoutLiabilities = await reads(app).overview(alice.userId, { investments: true, liabilities: false });
        expect(totals(withoutLiabilities)).toEqual({ EUR: 602001n });
        expect(subtotalSums(withoutLiabilities)).toEqual({ EUR: 602001n });
        expect(entryOf(withoutLiabilities, card).counted).toBe(false);
      },
      { clock },
    );
  });

  test('an account without a closing balance at the month end keeps its current balance and has no month change', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const fresh = await seedReadAccount(sql, alice, 'fresh', 'checking', { from: '2026-02-01', amountMinor: 700n, finishedAt: heldAt });
        const empty = await seedAccount(sql, alice, 'empty');
        const overview = await reads(app).overview(alice.userId, all);
        const entry = entryOf(overview, fresh);
        expect(entry.kind === 'account' && entry.account.current).toEqual({ amountMinor: 701n, observedAt: new Date(heldAt) });
        expect(entry.monthChange).toBeNull();
        expect(entryOf(overview, empty)).toMatchObject({ counted: true, monthChange: null });
        expect(totals(overview)).toEqual({ EUR: 600701n });
        expect(overview.netWorth.missing).toEqual([empty]);
        expect(overview.change).toEqual({ changes: [{ currency: 'EUR', amountMinor: 500n }], missing: [empty, fresh].sort() });
      },
      { clock },
    );
  });

  test('a viewer item appears under shared, grouped by bank code, and in no total', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const bob = await seedReader(app, sql, 'bob');
        await grantViewer(sql, alice.userId, { accountId: bob.held.accountId, depotId: bob.held.depotId });
        const overview = await reads(app).overview(alice.userId, all);
        expect(overview.shared.map((group) => [group.bankCode, group.entries.map(idOf)])).toEqual([
          ['50010517', [bob.held.accountId, bob.held.depotId]],
        ]);
        expect(overview.shared[0]?.entries.map((entry) => entry.counted)).toEqual([false, false]);
        expect(overview.banks.map((bank) => [bank.loginId, bank.entries.map(idOf)])).toEqual([
          [alice.held.loginId, [alice.held.accountId, alice.held.depotId]],
        ]);
        expect(totals(overview)).toEqual({ EUR: 600000n });
        expect(subtotalSums(overview)).toEqual({ EUR: 600000n });
        expect(overview.netWorth.missing).toEqual([]);
        expect(overview.change.missing).toEqual([]);
      },
      { clock },
    );
  });

  test('a failing account makes its bank lastCompleteSync the older value, and an item never synced makes it null', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        await seedReadAccount(sql, alice, 'current', 'checking', {
          from: '2026-01-01',
          amountMinor: 1n,
          finishedAt: '2026-02-09T06:00:00.000Z',
        });
        const failing = await seedAccount(sql, alice, 'failing');
        await seedClosingRun(sql, failing, {
          from: '2026-01-01',
          to: '2026-01-19',
          day: '2026-01-19',
          amountMinor: 5n,
          finishedAt: '2026-01-20T06:00:00.000Z',
        });
        const service = reads(app);
        expect((await service.overview(alice.userId, all)).banks[0]?.lastCompleteSync).toEqual(new Date('2026-01-20T06:00:00.000Z'));
        await sql`update depot_statements set observed_at = '2026-01-10T06:00:00Z' where depot_id = ${alice.held.depotId}`;
        expect((await service.overview(alice.userId, all)).banks[0]?.lastCompleteSync).toEqual(new Date('2026-01-10T06:00:00.000Z'));
        expect((await service.overview(alice.userId, { investments: false, liabilities: true })).banks[0]?.lastCompleteSync).toEqual(
          new Date('2026-01-10T06:00:00.000Z'),
        );
        await seedAccount(sql, alice, 'never');
        expect((await service.overview(alice.userId, all)).banks[0]?.lastCompleteSync).toBeNull();
      },
      { clock },
    );
  });
});

describe.skipIf(!databaseAvailable)('NetWorthReads overview with manual accounts', () => {
  test('a manual account sits in its own group, counts in the net worth and its change, and never in a bank group', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const wallet = await seedManualCash(app, alice.userId, [
          { day: '2026-01-15', amountMinor: 700n },
          { day: '2026-02-05', amountMinor: 900n },
        ]);
        const overview = await reads(app).overview(alice.userId, all);
        expect(overview.manual.map((group) => [group.bank, group.lastEntryDay, group.subtotals])).toEqual([
          [null, '2026-02-05', [{ currency: 'EUR', amountMinor: 900n }]],
        ]);
        expect(overview.manual[0]?.entries).toMatchObject([{ kind: 'manual', counted: true, monthChange: 200n, manual: { id: wallet } }]);
        expect(overview.banks.flatMap((bank) => bank.entries).map(idOf)).toEqual([alice.held.accountId, alice.held.depotId]);
        expect(totals(overview)).toEqual({ EUR: 600900n });
        expect(overview.change).toEqual({ changes: [{ currency: 'EUR', amountMinor: 700n }], missing: [] });
      },
      { clock },
    );
  });
});

describe.skipIf(!databaseAvailable)('NetWorthReads history', () => {
  test('answers one point per month end, oldest first, plus today, with no data before the first covered day', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const history = await reads(app).history(alice.userId, 2, all);
        expect(history).toEqual({
          points: [
            { day: '2025-12-31', totals: [], missing: [alice.held.accountId, alice.held.depotId].sort() },
            { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: 599500n }], missing: [] },
            { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: 600000n }], missing: [] },
          ],
        });
        const withoutInvestments = await reads(app).history(alice.userId, 1, { investments: false, liabilities: true });
        expect(withoutInvestments).toEqual({
          points: [
            { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: 99500n }], missing: [] },
            { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: 100000n }], missing: [] },
          ],
        });
      },
      { clock },
    );
  });

  test('a manual account is missing at a month end before its first entry and counts with the entry current at later points', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const wallet = await seedManualCash(app, alice.userId, [
          { day: '2026-01-15', amountMinor: 700n },
          { day: '2026-02-05', amountMinor: 900n },
        ]);
        expect(await reads(app).history(alice.userId, 2, all)).toEqual({
          points: [
            { day: '2025-12-31', totals: [], missing: [alice.held.accountId, alice.held.depotId, wallet].sort() },
            { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: 600200n }], missing: [] },
            { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: 600900n }], missing: [] },
          ],
        });
      },
      { clock },
    );
  });

  test('refuses a month count outside 1 to 36', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await seedReader(app, sql, 'alice');
        for (const months of [0, 37, 1.5]) expect(await reads(app).history(alice.userId, months, all)).toBe('invalidRequest');
        expect(await reads(app).history(alice.userId, 36, all)).toMatchObject({ points: expect.any(Array) });
      },
      { clock },
    );
  });
});

describe.skipIf(!databaseAvailable)('NetWorthReads cash balance', () => {
  test('defaults to the owned checking accounts and answers each day of the month and the previous month', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const checking = await seedReadAccount(sql, alice, 'checking', 'checking', {
          from: '2026-01-01',
          amountMinor: 10000n,
          finishedAt: heldAt,
        });
        await seedBookings(sql, checking, [
          { bookingDate: '2026-01-15', amountMinor: -500n },
          { bookingDate: '2026-02-03', amountMinor: 2000n },
        ]);
        const cash = await reads(app).cashBalance(alice.userId, undefined, undefined);
        if (typeof cash === 'string') throw new Error(cash);
        expect(cash.month).toBe('2026-02');
        expect(cash.currency).toBe('EUR');
        expect(cash.current).toEqual({ amountMinor: 10001n, observedAt: new Date(heldAt) });
        expect(cash.days.map((day) => day.day)).toEqual(
          Array.from({ length: 28 }, (_, index) => `2026-02-${String(index + 1).padStart(2, '0')}`),
        );
        expect(cash.previousDays).toHaveLength(31);
        const days = cashDays(cash);
        expect([days['2026-01-01'], days['2026-01-14'], days['2026-01-15'], days['2026-01-31']]).toEqual([8500n, 8500n, 8000n, 8000n]);
        expect([days['2026-02-02'], days['2026-02-03'], days['2026-02-08'], days['2026-02-09']]).toEqual([8000n, 10000n, 10000n, null]);
      },
      { clock },
    );
  });

  test('sums the chosen accounts, and a day is null when any chosen account has no data that day', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const checking = await seedReadAccount(sql, alice, 'checking', 'checking', {
          from: '2026-01-01',
          amountMinor: 10000n,
          finishedAt: heldAt,
        });
        const cash = await reads(app).cashBalance(alice.userId, '2026-01', [checking, alice.held.accountId]);
        if (typeof cash === 'string') throw new Error(cash);
        expect(cash.current).toEqual({ amountMinor: 110001n, observedAt: new Date('2026-01-31T12:00:00.000Z') });
        const days = cashDays(cash);
        expect([days['2025-12-31'], days['2026-01-04'], days['2026-01-05'], days['2026-01-31']]).toEqual([null, 110734n, 109500n, 109500n]);
      },
      { clock },
    );
  });

  test('answers notFound for an account the user cannot read and invalidRequest for mixed currencies or a bad month', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const bob = await seedReader(app, sql, 'bob');
        const service = reads(app);
        expect(await service.cashBalance(alice.userId, '2026-02', [alice.held.accountId, bob.held.accountId])).toBe('notFound');
        expect(await service.cashBalance(alice.userId, '2026-02', ['00000000-0000-4000-8000-000000000000'])).toBe('notFound');
        await grantViewer(sql, alice.userId, { accountId: bob.held.accountId });
        await sql`update accounts set currency = 'USD' where id = ${bob.held.accountId}`;
        expect(await service.cashBalance(alice.userId, '2026-02', [alice.held.accountId, bob.held.accountId])).toBe('invalidRequest');
        expect(await service.cashBalance(alice.userId, '2026-02', [bob.held.accountId])).toMatchObject({ currency: 'USD' });
        expect(await service.cashBalance(alice.userId, '2026-13', undefined)).toBe('invalidRequest');
      },
      { clock },
    );
  });

  test('without a chosen account answers no currency, null days and no current balance, never zero', async () => {
    await withServer(
      async ({ app, sql }) => {
        const alice = await aliceWithHeldTimes(app, sql);
        const cash = await reads(app).cashBalance(alice.userId, '2026-02', undefined);
        if (typeof cash === 'string') throw new Error(cash);
        expect(cash.currency).toBeNull();
        expect(cash.current).toBeNull();
        expect([...cash.days, ...cash.previousDays].every((day) => day.amountMinor === null)).toBe(true);
        expect(cash.days).toHaveLength(28);
      },
      { clock },
    );
  });
});
