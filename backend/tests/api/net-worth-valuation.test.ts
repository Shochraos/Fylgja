import { describe, expect, test } from 'bun:test';
import { historyResponse } from '../../src/http/net-worth-schemas';
import type { ApiServer } from '../fixtures/api-server';
import {
  type Holding,
  heldAt,
  heldReader,
  member,
  netWorthClock,
  okJson,
  seedBankAccount,
  seedBankDepot,
  seedBankRead,
  seedDepotHoldings,
  seedDepotStatement,
  seedLogin,
  seedManualAccount,
  seedManualBank,
  sortedIds,
} from '../fixtures/net-worth-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

type Amount = { amountMinor: string; currency: string } | null;

interface Point {
  readonly day: string;
  readonly totals: { currency: string; amountMinor: string }[];
  readonly missing: string[];
}

interface Item {
  readonly id: string;
  readonly balance?: (Amount & { observedAt?: string; day?: string }) | null;
  readonly value?: (Amount & { statementDate: string }) | null;
  readonly paidIn?: Amount;
  readonly gain?: Amount;
  readonly monthChange: Amount;
  readonly lastCompleteSync?: string | null;
}

interface Overview {
  readonly banks: { items: Item[] }[];
  readonly manual: unknown[];
  readonly netWorth: {
    totals: { currency: string; total: Amount; changeSinceMonthEnd: Amount }[];
    missing: string[];
    changeMissing: string[];
  };
}

const eur = (amountMinor: string) => ({ amountMinor, currency: 'EUR' });
const usd = (amountMinor: string) => ({ amountMinor, currency: 'USD' });

async function history(server: ApiServer, cookie: string): Promise<Point[]> {
  return (await okJson<{ points: Point[] }>(server, '/api/net-worth/history?months=2', cookie)).points;
}

async function overview(server: ApiServer, cookie: string): Promise<Overview> {
  return okJson<Overview>(server, '/api/overview', cookie);
}

function bankItems(json: Overview): Item[] {
  return json.banks.flatMap((bank) => bank.items);
}

describe.skipIf(!databaseAvailable)('net worth valuation', () => {
  const shared = sharedServer({ clock: netWorthClock });

  test('an account is worth its newest closing balance by day, then by row, counted back over later bookings, and its newest bank-read balance now', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'v-alice');
    const login = await seedLogin(sql, alice.userId, 'v-alice-held');
    const account = (key: string) => seedBankAccount(sql, alice.userId, { loginId: login, key, kind: 'checking' });
    const anchored = await account('v-anchored');
    await seedBankRead(sql, anchored, {
      from: '2026-01-01',
      to: '2026-01-31',
      closingMinor: 2000n,
      finishedAt: '2026-02-05T06:00:00.000Z',
    });
    await seedBankRead(sql, anchored, {
      from: '2026-01-15',
      to: '2026-01-31',
      closingMinor: 2500n,
      currentMinor: 2501n,
      finishedAt: '2026-02-02T06:00:00.000Z',
    });
    await seedBankRead(sql, anchored, {
      from: '2025-12-01',
      to: '2025-12-31',
      closingMinor: 1000n,
      finishedAt: '2026-02-03T06:00:00.000Z',
    });
    const imported = await account('v-imported');
    const withImport = await account('v-with-import');
    await seedBankRead(sql, withImport, {
      from: '2026-01-01',
      to: '2026-01-31',
      closingMinor: 900n,
      currentMinor: 901n,
      finishedAt: heldAt,
    });
    for (const accountId of [withImport, imported])
      await sql`
        with run as (
          insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
          values (${accountId}, '2026-02-09T10:00:00Z', '2026-02-09T10:00:00Z', '2025-12-01', '2025-12-31', 'complete', null, 1)
          returning id
        )
        insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
        select ${accountId}, 'booked', 9999, 'EUR', '2026-02-09T10:00:00Z', id from run`;
    const fresh = await account('v-fresh');
    await seedBankRead(sql, fresh, { from: '2026-02-01', to: '2026-02-08', closingMinor: 700n, currentMinor: 701n, finishedAt: heldAt });
    const empty = await account('v-empty');
    expect(await history(server, alice.cookie)).toEqual([
      { day: '2025-12-31', totals: [{ currency: 'EUR', amountMinor: '2500' }], missing: sortedIds(imported, withImport, fresh, empty) },
      { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: '3400' }], missing: sortedIds(imported, fresh, empty) },
      { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: '4103' }], missing: sortedIds(imported, empty) },
    ]);
    const json = await overview(server, alice.cookie);
    expect(
      bankItems(json).map(({ id, balance, monthChange, lastCompleteSync }): unknown[] => [
        id,
        balance ?? null,
        monthChange,
        lastCompleteSync,
      ]),
    ).toEqual([
      [anchored, { ...eur('2501'), observedAt: '2026-02-02T06:00:00.000Z' }, eur('1'), '2026-02-05T06:00:00.000Z'],
      [imported, null, null, null],
      [withImport, { ...eur('901'), observedAt: heldAt }, eur('1'), heldAt],
      [fresh, { ...eur('701'), observedAt: heldAt }, null, heldAt],
      [empty, null, null, null],
    ]);
    expect(json.netWorth).toMatchObject({
      totals: [{ currency: 'EUR', total: eur('4103'), changeSinceMonthEnd: eur('2') }],
      missing: sortedIds(imported, empty),
      changeMissing: sortedIds(imported, fresh, empty),
    });
  });

  test('a depot is worth its statement total or the sum of its holdings, and its paid-in is rounded once, half away from zero, in exact figures', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'p-alice');
    const login = await seedLogin(sql, alice.userId, 'p-alice-held');
    const holding = (overrides: Partial<Holding> = {}): Holding => ({
      quantity: '10',
      valueMinor: 15_000n,
      acquisitionPrice: '12.345',
      ...overrides,
    });
    const halfCent = holding({ quantity: '1', valueMinor: 1n, acquisitionPrice: '0.005' });
    const shortHalfCent = holding({ quantity: '-1', valueMinor: 0n, acquisitionPrice: '0.005' });
    const cases: [string, bigint | null, string, Holding[], string | null, string | null, string | null][] = [
      ['p-total', 99_000n, 'EUR', [holding()], '99000', '12345', '86655'],
      [
        'p-summed',
        null,
        'EUR',
        [holding(), holding({ quantity: '0.5', valueMinor: 2_500n, acquisitionPrice: '0.01' })],
        '17500',
        '12346',
        '5154',
      ],
      ['p-once', null, 'EUR', [halfCent, halfCent], '2', '1', '1'],
      ['p-half', null, 'EUR', [halfCent], '1', '1', '0'],
      ['p-short', null, 'EUR', [shortHalfCent], '0', '-1', '1'],
      ['p-shorts', null, 'EUR', [shortHalfCent, shortHalfCent, shortHalfCent], '0', '-2', '2'],
      ['p-foreign-total', 1n, 'USD', [holding()], '15000', '12345', '2655'],
      ['p-unvalued', null, 'EUR', [holding(), holding({ valueMinor: null })], null, '24690', null],
      ['p-dollar-value', null, 'EUR', [holding({ valueCurrency: 'USD' })], null, '12345', null],
      ['p-empty', null, 'EUR', [], '0', '0', '0'],
      ['p-empty-foreign', 5n, 'USD', [], null, '0', null],
      ['p-no-price', null, 'EUR', [holding(), holding({ acquisitionPrice: null })], '30000', null, null],
      ['p-nominal', null, 'EUR', [holding({ quantityKind: 'nominal' })], '15000', null, null],
      ['p-dollar-price', null, 'EUR', [holding({ acquisitionCurrency: 'USD' })], '15000', null, null],
      [
        'p-exact',
        null,
        'EUR',
        [
          { quantity: '0.000001', valueMinor: 9_007_199_254_740_993n, acquisitionPrice: '0.1', acquisitionCurrency: 'USD' },
          { quantity: '1000.5', quantityKind: 'nominal', valueMinor: -1n, acquisitionPrice: null },
        ],
        '9007199254740992',
        null,
        null,
      ],
    ];
    const ids = new Map<string, string>();
    for (const [key, total, currency, holdings] of cases) {
      const depotId = await seedBankDepot(sql, alice.userId, { loginId: login, key });
      ids.set(key, depotId);
      await seedDepotHoldings(sql, await seedDepotStatement(sql, depotId, '2026-02-05', total, '2026-02-05T18:00:00Z', currency), holdings);
    }
    const json = await overview(server, alice.cookie);
    const amount = (minor: string | null) => (minor === null ? null : eur(minor));
    expect(bankItems(json).map(({ id, value, paidIn, gain }): unknown[] => [id, value, paidIn, gain])).toEqual(
      cases.map(([key, , , , value, paid, gain]) => [
        ids.get(key),
        value === null ? null : { ...eur(value), statementDate: '2026-02-05' },
        amount(paid),
        amount(gain),
      ]),
    );
    expect(json.netWorth.totals.map(({ currency, total }) => [currency, total])).toEqual([['EUR', eur('9007199254932495')]]);
    expect(json.netWorth.missing).toEqual(
      sortedIds(...['p-unvalued', 'p-dollar-value', 'p-empty-foreign'].map((key) => ids.get(key) ?? '')),
    );
  });

  test('a depot statement counts at a day when it is from that day or the 6 days before, the newest statement and then the newest observation winning', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'l-alice');
    const login = await seedLogin(sql, alice.userId, 'l-alice-held');
    const depot = (key: string) => seedBankDepot(sql, alice.userId, { loginId: login, key });
    const sixDays = await depot('l-six-days');
    await seedDepotStatement(sql, sixDays, '2026-01-25', 600n);
    const sevenDays = await depot('l-seven-days');
    await seedDepotStatement(sql, sevenDays, '2026-01-24', 700n);
    const newest = await depot('l-newest');
    await seedDepotStatement(sql, newest, '2026-01-30', 300n);
    await seedDepotStatement(sql, newest, '2026-01-27', 270n);
    await seedDepotStatement(sql, newest, '2026-01-30', 310n, '2026-02-02T06:00:00Z');
    await seedDepotStatement(sql, newest, '2026-01-30', 290n, '2026-01-30T12:00:00Z');
    const later = await depot('l-later');
    await seedDepotStatement(sql, later, '2026-02-01', 400n);
    const firstOfMonth = await depot('l-first-of-month');
    await seedDepotStatement(sql, firstOfMonth, '2026-01-30', 800n, '2026-02-01T06:00:00Z');
    const windowStart = await depot('l-window-start');
    await seedDepotStatement(sql, windowStart, '2025-12-25', 625n);
    await seedDepotStatement(sql, windowStart, '2025-12-24', 624n);
    const monthEnd = await depot('l-month-end');
    await seedDepotStatement(sql, monthEnd, '2026-01-31', 900n, '2026-01-31T18:00:00Z');
    expect(await history(server, alice.cookie)).toEqual([
      {
        day: '2025-12-31',
        totals: [{ currency: 'EUR', amountMinor: '625' }],
        missing: sortedIds(sixDays, sevenDays, newest, later, firstOfMonth, monthEnd),
      },
      { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: '2610' }], missing: sortedIds(sevenDays, later, windowStart) },
      { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: '4335' }], missing: [] },
    ]);
    const json = await overview(server, alice.cookie);
    expect(bankItems(json).map(({ id, value, monthChange }): unknown[] => [id, value, monthChange])).toEqual([
      [sixDays, { ...eur('600'), statementDate: '2026-01-25' }, null],
      [sevenDays, { ...eur('700'), statementDate: '2026-01-24' }, null],
      [newest, { ...eur('310'), statementDate: '2026-01-30' }, eur('0')],
      [later, { ...eur('400'), statementDate: '2026-02-01' }, null],
      [firstOfMonth, { ...eur('800'), statementDate: '2026-01-30' }, eur('0')],
      [windowStart, { ...eur('625'), statementDate: '2025-12-25' }, null],
      [monthEnd, { ...eur('900'), statementDate: '2026-01-31' }, null],
    ]);
    expect(json.netWorth).toMatchObject({
      totals: [{ currency: 'EUR', total: eur('4335'), changeSinceMonthEnd: eur('0') }],
      missing: [],
      changeMissing: sortedIds(sixDays, sevenDays, later, windowStart, monthEnd),
    });
  });

  test('a manual account is worth its newest entry now and the newest entry on or before a day, and is missing before its first entry', async () => {
    const server = shared();
    const alice = await member(server, 'm-alice');
    const bankId = await seedManualBank(server, alice.userId, 'Broker bank');
    const broker = await seedManualAccount(server, alice.userId, {
      bankId,
      displayName: 'Broker',
      kind: 'securities',
      currency: 'USD',
      entries: [
        ['2026-02-05', 400n, 300n],
        ['2026-01-10', 100n],
        ['2026-01-31', 200n, 150n],
        ['2026-02-01', 300n],
        ['2025-12-31', 50n, 40n],
      ],
    });
    const fresh = await seedManualAccount(server, alice.userId, {
      bankId: null,
      displayName: 'Fresh',
      kind: 'cash',
      entries: [['2026-02-01', 150n]],
    });
    const giro = await seedManualAccount(server, alice.userId, {
      bankId: null,
      displayName: 'Giro',
      kind: 'checking',
      entries: [['2026-01-20', 150n]],
    });
    const depot = await seedManualAccount(server, alice.userId, {
      bankId: null,
      displayName: 'Depot',
      kind: 'securities',
      entries: [['2026-01-20', 100n]],
    });
    const empty = await seedManualAccount(server, alice.userId, { bankId: null, displayName: 'Empty', kind: 'savings' });
    expect(await history(server, alice.cookie)).toEqual([
      { day: '2025-12-31', totals: [{ currency: 'USD', amountMinor: '50' }], missing: sortedIds(fresh, giro, depot, empty) },
      {
        day: '2026-01-31',
        totals: [
          { currency: 'EUR', amountMinor: '250' },
          { currency: 'USD', amountMinor: '200' },
        ],
        missing: sortedIds(fresh, empty),
      },
      {
        day: '2026-02-10',
        totals: [
          { currency: 'EUR', amountMinor: '400' },
          { currency: 'USD', amountMinor: '400' },
        ],
        missing: [empty],
      },
    ]);
    const json = await overview(server, alice.cookie);
    const item = (id: string, displayName: string, accountKind: string, currency: string) => ({
      kind: 'manual',
      id,
      displayName,
      accountKind,
      currency,
      role: 'owner',
      sharedBy: null,
      counted: true,
    });
    expect(json.banks).toEqual([]);
    expect(json.manual).toEqual([
      {
        bank: { id: bankId, name: 'Broker bank' },
        lastEntryDay: '2026-02-05',
        subtotals: [usd('400')],
        items: [
          {
            ...item(broker, 'Broker', 'securities', 'USD'),
            balance: { ...usd('400'), day: '2026-02-05' },
            paidIn: usd('300'),
            gain: usd('100'),
            monthChange: usd('200'),
          },
        ],
      },
      {
        bank: null,
        lastEntryDay: '2026-02-01',
        subtotals: [eur('400')],
        items: [
          {
            ...item(fresh, 'Fresh', 'cash', 'EUR'),
            balance: { ...eur('150'), day: '2026-02-01' },
            paidIn: null,
            gain: null,
            monthChange: null,
          },
          {
            ...item(giro, 'Giro', 'checking', 'EUR'),
            balance: { ...eur('150'), day: '2026-01-20' },
            paidIn: null,
            gain: null,
            monthChange: eur('0'),
          },
          {
            ...item(depot, 'Depot', 'securities', 'EUR'),
            balance: { ...eur('100'), day: '2026-01-20' },
            paidIn: null,
            gain: null,
            monthChange: eur('0'),
          },
          { ...item(empty, 'Empty', 'savings', 'EUR'), balance: null, paidIn: null, gain: null, monthChange: null },
        ],
      },
    ]);
    expect(json.netWorth).toMatchObject({
      totals: [
        { currency: 'EUR', total: eur('400'), changeSinceMonthEnd: eur('0') },
        { currency: 'USD', total: usd('400'), changeSinceMonthEnd: usd('200') },
      ],
      missing: [empty],
      changeMissing: sortedIds(fresh, empty),
    });
  });

  test('GET /api/net-worth/history answers each month end oldest first and today, twelve months by default', async () => {
    const server = shared();
    const alice = await heldReader(server, 'h-alice');
    const history = async (query: string) => {
      const json = await okJson<unknown>(server, `/api/net-worth/history${query}`, alice.cookie);
      expect(historyResponse.safeParse(json).success).toBe(true);
      return json;
    };
    expect(await history('?months=2&investments=false')).toEqual({
      points: [
        { day: '2025-12-31', totals: [], missing: [alice.held.accountId] },
        { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: '99500' }], missing: [] },
        { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: '100000' }], missing: [] },
      ],
    });
    expect(await history('?months=2')).toEqual({
      points: [
        { day: '2025-12-31', totals: [], missing: sortedIds(alice.held.accountId, alice.held.depotId) },
        { day: '2026-01-31', totals: [{ currency: 'EUR', amountMinor: '599500' }], missing: [] },
        { day: '2026-02-10', totals: [{ currency: 'EUR', amountMinor: '600000' }], missing: [] },
      ],
    });
    const defaults = (await history('')) as { points: { day: string }[] };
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
  });
});
