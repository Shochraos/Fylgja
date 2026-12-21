import { describe, expect, test } from 'bun:test';
import { daysOfMonth } from '../../src/dates/calendar-month';
import { cashBalanceResponse } from '../../src/http/net-worth-schemas';
import type { ApiServer } from '../fixtures/api-server';
import {
  expectRefusal,
  heldAt,
  heldReader,
  member,
  netWorthClock,
  okJson,
  seedBankAccount,
  seedBankRead,
  seedLogin,
  seedManualAccount,
} from '../fixtures/net-worth-data';
import { grantViewer, seedAccount, seedBookings } from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

interface CashJson {
  readonly month: string;
  readonly currency: string | null;
  readonly days: { day: string; amountMinor: string | null }[];
  readonly previousDays: { day: string; amountMinor: string | null }[];
  readonly current: { amountMinor: string; observedAt: string; afterPendingMinor: string | null } | null;
}

async function cash(server: ApiServer, cookie: string, query = ''): Promise<CashJson> {
  const json = await okJson<CashJson>(server, `/api/cash-balance${query}`, cookie);
  expect(cashBalanceResponse.safeParse(json).success).toBe(true);
  return json;
}

function dayMap(json: CashJson): Record<string, string | null> {
  return Object.fromEntries([...json.previousDays, ...json.days].map(({ day, amountMinor }) => [day, amountMinor]));
}

function expected(month: string, amount: (day: string) => string | null): Record<string, string | null> {
  const [year = 0, number = 0] = month.split('-').map(Number);
  const previous = number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, '0')}`;
  return Object.fromEntries([...daysOfMonth(previous), ...daysOfMonth(month)].map((day) => [day, amount(day)]));
}

describe.skipIf(!databaseAvailable)('daily cash balance', () => {
  const shared = sharedServer({ clock: netWorthClock });

  test('GET /api/cash-balance answers each day of the month and the month before for the owned checking accounts by default', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 'k-alice');
    const bob = await heldReader(server, 'k-bob');
    const read = { from: '2026-01-01', to: '2026-02-08', closingMinor: 10_000n, currentMinor: 10_001n, finishedAt: heldAt };
    const checking = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'k-checking', kind: 'checking' });
    await seedBankRead(sql, checking, read);
    await seedBookings(sql, checking, [
      { bookingDate: '2026-01-15', amountMinor: -500n },
      { bookingDate: '2026-02-03', amountMinor: 2000n },
    ]);
    const savings = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'k-savings', kind: 'savings' });
    await seedBankRead(sql, savings, read);
    const bobsChecking = await seedBankAccount(sql, bob.userId, { loginId: bob.held.loginId, key: 'k-bob-checking', kind: 'checking' });
    await seedBankRead(sql, bobsChecking, read);
    await grantViewer(sql, alice.userId, { accountId: bobsChecking });
    expect(await cash(server, alice.cookie)).toEqual({
      month: '2026-02',
      currency: 'EUR',
      days: daysOfMonth('2026-02').map((day) => ({ day, amountMinor: day < '2026-02-03' ? '8000' : day <= '2026-02-08' ? '10000' : null })),
      previousDays: daysOfMonth('2026-01').map((day) => ({ day, amountMinor: day < '2026-01-15' ? '8500' : '8000' })),
      current: { amountMinor: '10001', observedAt: heldAt, afterPendingMinor: null },
    });
    const carol = await heldReader(server, 'k-carol');
    expect(await cash(server, carol.cookie, '?month=2025-12')).toEqual({
      month: '2025-12',
      currency: null,
      days: daysOfMonth('2025-12').map((day) => ({ day, amountMinor: null })),
      previousDays: daysOfMonth('2025-11').map((day) => ({ day, amountMinor: null })),
      current: null,
    });
  });

  test('a day balance counts back from the newest closing balance over later bookings, only within the joined bank-read windows', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'w-alice');
    const login = await seedLogin(sql, alice.userId, 'w-alice-held');
    const account = (key: string) => seedBankAccount(sql, alice.userId, { loginId: login, key, kind: 'checking' });
    const read = (from: string, to: string, closingMinor: bigint) => ({ from, to, closingMinor, finishedAt: heldAt });
    const adjacent = await account('w-adjacent');
    await seedBankRead(sql, adjacent, read('2025-12-05', '2025-12-31', 500n));
    await seedBankRead(sql, adjacent, { ...read('2026-01-01', '2026-01-31', 1000n), currentMinor: 1000n });
    await seedBookings(sql, adjacent, [
      { bookingDate: '2026-01-10', amountMinor: -200n },
      { bookingDate: '2026-01-10', amountMinor: -300n },
      { bookingDate: '2026-01-20', amountMinor: 50n },
      { bookingDate: '2026-02-05', amountMinor: 999n },
    ]);
    const gap = await account('w-gap');
    await seedBankRead(sql, gap, read('2025-12-01', '2025-12-30', 100n));
    await seedBankRead(sql, gap, read('2026-01-01', '2026-01-31', 200n));
    await seedBankRead(sql, gap, read('2026-01-05', '2026-01-20', 150n));
    const chained = await account('w-chained');
    await seedBankRead(sql, chained, read('2025-12-10', '2025-12-17', 1n));
    await seedBankRead(sql, chained, read('2026-01-01', '2026-01-31', 300n));
    await seedBankRead(sql, chained, read('2025-12-18', '2026-01-02', 2n));
    const days = async (accountId: string) => dayMap(await cash(server, alice.cookie, `?month=2026-01&accounts=${accountId}`));
    expect(await days(adjacent)).toEqual(
      expected('2026-01', (day) => {
        if (day < '2025-12-05') return null;
        if (day < '2026-01-10') return '1450';
        return day < '2026-01-20' ? '950' : '1000';
      }),
    );
    expect(await days(gap)).toEqual(expected('2026-01', (day) => (day < '2026-01-01' ? null : '200')));
    expect(await days(chained)).toEqual(expected('2026-01', (day) => (day < '2025-12-10' ? null : '300')));
    const february = await cash(server, alice.cookie, `?accounts=${adjacent}`);
    expect(february.days.every((day) => day.amountMinor === null)).toBe(true);
    expect(february.previousDays.at(-1)).toEqual({ day: '2026-01-31', amountMinor: '1000' });
  });

  test('chosen accounts are summed per day, a day is null when one has no data, and the current sum takes the oldest observation', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 's-alice');
    const checking = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 's-checking', kind: 'checking' });
    await seedBankRead(sql, checking, {
      from: '2026-01-01',
      to: '2026-02-08',
      closingMinor: 10_000n,
      currentMinor: 10_001n,
      finishedAt: heldAt,
    });
    const pair = `${checking},${alice.held.accountId}`;
    const summed = await cash(server, alice.cookie, `?month=2026-01&accounts=${pair}`);
    expect(summed.current).toEqual({ amountMinor: '110001', observedAt: '2026-01-31T12:00:00.000Z', afterPendingMinor: '109501' });
    const days = dayMap(summed);
    expect([days['2025-12-31'], days['2026-01-04'], days['2026-01-05'], days['2026-01-31']]).toEqual([null, '110734', '109500', '109500']);
    expect(await cash(server, alice.cookie, `?month=2026-01&accounts=${pair},${checking}`)).toEqual(summed);
    const none = await seedAccount(sql, alice, 's-none');
    const withNone = await cash(server, alice.cookie, `?month=2026-01&accounts=${pair},${none}`);
    expect(withNone.current).toBeNull();
    expect([...withNone.previousDays, ...withNone.days].every((day) => day.amountMinor === null)).toBe(true);
  });

  test('an account the user cannot read answers notFound before any currency check, and a mixed-currency choice answers invalidRequest', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 'r-alice');
    const bob = await heldReader(server, 'r-bob');
    const dollars = await seedAccount(sql, alice, 'r-dollars');
    await sql`update accounts set currency = 'USD' where id = ${dollars}`;
    const wallet = await seedManualAccount(server, alice.userId, { bankId: null, displayName: 'Wallet', kind: 'cash' });
    const own = alice.held.accountId;
    for (const accounts of [
      bob.held.accountId,
      `${own},${bob.held.accountId}`,
      `${dollars},${bob.held.accountId}`,
      wallet,
      '00000000-0000-4000-8000-000000000000',
    ])
      await expectRefusal(server, `/api/cash-balance?accounts=${accounts}`, alice.cookie, 404, 'notFound');
    await expectRefusal(server, `/api/cash-balance?accounts=${own},${dollars}`, alice.cookie, 400, 'invalidRequest');
    expect(await cash(server, alice.cookie, `?accounts=${own.toUpperCase()}`)).toEqual(
      await cash(server, alice.cookie, `?accounts=${own}`),
    );
    await grantViewer(sql, alice.userId, { accountId: bob.held.accountId });
    await sql`update accounts set currency = 'USD' where id = ${bob.held.accountId}`;
    expect(await cash(server, alice.cookie, `?month=2026-01&accounts=${bob.held.accountId}`)).toMatchObject({
      month: '2026-01',
      currency: 'USD',
      current: { amountMinor: '100000', observedAt: '2026-01-31T12:00:00.000Z' },
    });
    await expectRefusal(server, `/api/cash-balance?accounts=${own},${bob.held.accountId}`, alice.cookie, 400, 'invalidRequest');
  });

  test('invalid cash balance query values answer invalidRequest, and up to 20 accounts are taken', async () => {
    const server = shared();
    const alice = await heldReader(server, 'i-alice');
    const ids = (count: number) => Array.from({ length: count }, () => alice.held.accountId).join(',');
    for (const query of [
      'month=2026-13',
      'month=1999-12',
      'month=2026-2',
      'month=2026-02-01',
      'accounts=',
      'accounts=not-a-guid',
      `accounts=${alice.held.accountId},`,
      `accounts=${ids(21)}`,
    ])
      await expectRefusal(server, `/api/cash-balance?${query}`, alice.cookie, 400, 'invalidRequest');
    expect((await cash(server, alice.cookie, `?accounts=${ids(20)}`)).currency).toBe('EUR');
  });

  test('a viewer account and a viewer manual account change neither the history nor the default cash balance', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 'x-alice');
    const bob = await heldReader(server, 'x-bob');
    await seedManualAccount(server, alice.userId, { bankId: null, displayName: 'Wallet', kind: 'cash', entries: [['2026-01-15', 700n]] });
    const read = (amount: bigint) => ({
      from: '2026-01-01',
      to: '2026-02-08',
      closingMinor: amount,
      currentMinor: amount + 1n,
      finishedAt: heldAt,
    });
    const checking = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'x-checking', kind: 'checking' });
    await seedBankRead(sql, checking, read(10_000n));
    const bobsChecking = await seedBankAccount(sql, bob.userId, { loginId: bob.held.loginId, key: 'x-bob-checking', kind: 'checking' });
    await seedBankRead(sql, bobsChecking, read(5000n));
    const bobsWallet = await seedManualAccount(server, bob.userId, {
      bankId: null,
      displayName: 'Bob wallet',
      kind: 'cash',
      entries: [['2026-01-15', 300n]],
    });
    const reads = async () => ({
      history: await okJson<unknown>(server, '/api/net-worth/history?months=2', alice.cookie),
      cash: await cash(server, alice.cookie),
    });
    const before = await reads();
    await insertAccess(sql, 'account', bobsChecking, alice.userId, 'viewer', bob.userId);
    await insertAccess(sql, 'manualAccount', bobsWallet, alice.userId, 'viewer', bob.userId);
    const shares = await okJson<{ shared: { items: { id: string }[] }[] }>(server, '/api/overview', alice.cookie);
    expect(shares.shared.flatMap((group) => group.items.map((item) => item.id))).toEqual([bobsChecking, bobsWallet]);
    expect(await reads()).toEqual(before);
  });
});
