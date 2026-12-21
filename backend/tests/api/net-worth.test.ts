import { describe, expect, test } from 'bun:test';
import { overviewResponse } from '../../src/http/net-worth-schemas';
import { servedRoutes } from '../fixtures/api-routes';
import type { ApiServer } from '../fixtures/api-server';
import {
  expectRefusal,
  heldAt,
  heldReader,
  member,
  netWorthClock,
  okJson,
  seedBankAccount,
  seedBankDepot,
  seedBankRead,
  seedDepotStatement,
  seedLogin,
  seedManualAccount,
  seedManualBank,
  seedPending,
  sortedIds,
} from '../fixtures/net-worth-data';
import { grantViewer, seedAccount, seedBookings, seedClosingRun } from '../fixtures/read-api-data';
import { insertAccess } from '../fixtures/share-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

type Amount = { amountMinor: string; currency: string } | null;

interface ItemJson {
  readonly kind: string;
  readonly id: string;
  readonly role: string;
  readonly sharedBy: { username: string; displayName: string } | null;
  readonly counted: boolean;
  readonly monthChange: Amount;
  readonly afterPending?: Amount;
}

interface GroupJson {
  readonly id: string | null;
  readonly bankCode?: string;
  readonly login: unknown;
  readonly lastCompleteSync: string | null;
  readonly subtotals: { amountMinor: string; currency: string }[];
  readonly items: ItemJson[];
}

interface OverviewJson {
  readonly banks: GroupJson[];
  readonly shared: { sharedBy: { username: string; displayName: string } | null; items: ItemJson[] }[];
  readonly manual: { bank: { id: string; name: string } | null; lastEntryDay: string | null; subtotals: unknown[]; items: ItemJson[] }[];
  readonly netWorth: {
    totals: { currency: string; total: Amount; afterPending: Amount; changeSinceMonthEnd: Amount; split: Record<string, Amount> }[];
    missing: string[];
    changeMissing: string[];
  };
}

const eur = (amountMinor: string) => ({ amountMinor, currency: 'EUR' });

async function overview(server: ApiServer, cookie: string, query = ''): Promise<OverviewJson> {
  const json = await okJson<OverviewJson>(server, `/api/overview${query}`, cookie);
  expect(overviewResponse.safeParse(json).success).toBe(true);
  return json;
}

function subtotalSum(json: OverviewJson): Record<string, bigint> {
  const sums: Record<string, bigint> = {};
  for (const group of [...json.banks, ...json.manual])
    for (const { currency, amountMinor } of group.subtotals as { currency: string; amountMinor: string }[])
      sums[currency] = (sums[currency] ?? 0n) + BigInt(amountMinor);
  return sums;
}

function totalsOf(json: OverviewJson): Record<string, string> {
  return Object.fromEntries(json.netWorth.totals.map(({ currency, total }) => [currency, total?.amountMinor ?? '']));
}

describe.skipIf(!databaseAvailable)('net worth overview', () => {
  const shared = sharedServer({ clock: netWorthClock });

  test('the overview, history and cash balance routes are GET routes that answer signInRequired without a session', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => /\/api\/(overview|net-worth|cash-balance)/.test(route));
    expect([...routes].sort()).toEqual(['GET /api/cash-balance', 'GET /api/net-worth/history', 'GET /api/overview']);
    for (const path of ['/api/overview', '/api/net-worth/history', '/api/cash-balance']) {
      const response = await server.get(path);
      expect(`${path} ${response.status} ${await response.text()}`).toBe(`${path} 401 {"error":"signInRequired"}`);
    }
  });

  test('invalid overview and history query values answer invalidRequest, and a repeated parameter counts by its first value', async () => {
    const server = shared();
    const alice = await heldReader(server, 'q-alice');
    for (const path of [
      '/api/net-worth/history?months=0',
      '/api/net-worth/history?months=37',
      '/api/net-worth/history?months=012',
      '/api/net-worth/history?months=01',
      '/api/net-worth/history?months=1.5',
      '/api/net-worth/history?months=-1',
      '/api/net-worth/history?months=',
      '/api/net-worth/history?investments=yes',
      '/api/net-worth/history?months=40&months=2',
      '/api/overview?investments=yes',
      '/api/overview?liabilities=1',
      '/api/overview?investments=TRUE',
      '/api/overview?liabilities=TRUE',
    ])
      await expectRefusal(server, path, alice.cookie, 400, 'invalidRequest');
    const points = async (query: string) =>
      (await okJson<{ points: unknown[] }>(server, `/api/net-worth/history${query}`, alice.cookie)).points.length;
    expect([await points('?months=1'), await points('?months=36'), await points('?months=2&months=40')]).toEqual([2, 37, 3]);
    const counted = async (query: string) => (await overview(server, alice.cookie, query)).banks[0]?.items.map((item) => item.counted);
    expect(await counted('?investments=false&investments=true')).toEqual([true, false]);
    expect(await counted('?liabilities=false&investments=true')).toEqual([true, true]);
  });

  test('GET /api/overview answers each held login with its state, viewer items under shared and the net worth in exact figures', async () => {
    const server = shared();
    const alice = await heldReader(server, 'a-alice');
    const bob = await heldReader(server, 'a-bob');
    await grantViewer(server.sql, alice.userId, { accountId: bob.held.accountId });
    await server.sql`update depot_holdings set acquisition_price = '450.125', acquisition_currency = 'EUR' where statement_id in (
      select id from depot_statements where depot_id = ${alice.held.depotId})`;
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
      afterPending: eur('99500'),
      monthChange: eur('500'),
      through: '2026-01-31',
      coveredFrom: '2026-01-01',
      synced: true,
      lastCompleteSync: heldAt,
    });
    expect((await overview(server, alice.cookie, '?investments=true&liabilities=false')) as unknown).toEqual({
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
          sync: { enabled: false, time: '06:00' },
          lastCompleteSync: heldAt,
          subtotals: [eur('600000')],
          items: [
            account(alice.held.accountId, 'owner', true, 'account-a-alice-login'),
            {
              kind: 'depot',
              id: alice.held.depotId,
              displayName: 'depot-a-alice-login',
              depotNumber: '0000000045',
              role: 'owner',
              sharedBy: null,
              counted: true,
              value: { amountMinor: '500000', currency: 'EUR', statementDate: '2026-01-31' },
              paidIn: eur('450125'),
              gain: eur('49875'),
              monthChange: eur('0'),
              lastCompleteSync: heldAt,
            },
          ],
        },
      ],
      shared: [{ sharedBy: null, items: [account(bob.held.accountId, 'viewer', false, 'account-a-bob-login')] }],
      manual: [],
      netWorth: {
        totals: [
          {
            currency: 'EUR',
            total: eur('600000'),
            afterPending: eur('599500'),
            changeSinceMonthEnd: eur('500'),
            split: { cash: null, savings: null, investments: eur('500000'), liabilities: null, other: eur('100000') },
          },
        ],
        missing: [],
        changeMissing: [],
      },
    });
  });

  test('the overview adds every pending entry to its account balance and only counted accounts to the totals after pending', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 'p-alice');
    const bob = await heldReader(server, 'p-bob');
    const read = (current: bigint) => ({
      from: '2026-01-01',
      to: '2026-02-08',
      closingMinor: current,
      currentMinor: current,
      finishedAt: heldAt,
    });
    const card = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'p-card', kind: 'creditCard' });
    await seedPending(sql, card, await seedBankRead(sql, card, read(-300n)), [-2000n]);
    const savings = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'p-savings', kind: 'savings' });
    await seedPending(sql, savings, await seedBankRead(sql, savings, read(2000n)), [700n, -700n]);
    const quiet = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'p-quiet', kind: 'checking' });
    await seedBankRead(sql, quiet, read(5000n));
    await grantViewer(sql, alice.userId, { accountId: bob.held.accountId });
    const facts = async (query: string) => {
      const json = await overview(server, alice.cookie, query);
      const items = [...json.banks, ...json.shared].flatMap((group) => group.items);
      return {
        items: Object.fromEntries(
          items
            .filter((item) => item.kind === 'account')
            .map((item) => [item.id, item.afterPending === undefined ? 'absent' : item.afterPending]),
        ),
        totals: json.netWorth.totals.map(({ currency, total, afterPending }) => [
          currency,
          total?.amountMinor,
          afterPending === undefined ? 'absent' : (afterPending?.amountMinor ?? null),
        ]),
      };
    };
    const items = {
      [alice.held.accountId]: eur('99500'),
      [card]: eur('-2300'),
      [savings]: eur('2000'),
      [quiet]: null,
      [bob.held.accountId]: eur('99500'),
    };
    expect(await facts('')).toEqual({ items, totals: [['EUR', '606700', '604200']] });
    expect(await facts('?liabilities=false')).toEqual({ items, totals: [['EUR', '607000', '606500']] });
    await sql`delete from pending_bookings where account_id in (${alice.held.accountId}, ${card})`;
    expect((await facts('?liabilities=false')).totals).toEqual([['EUR', '607000', '607000']]);
    await sql`delete from pending_bookings where account_id = ${savings}`;
    expect(await facts('')).toEqual({
      items: { ...items, [alice.held.accountId]: null, [card]: null, [savings]: null },
      totals: [['EUR', '606700', null]],
    });
  });

  test('GET /api/overview answers the manual groups with balance, paid-in, gain and month change and counts them in the net worth', async () => {
    const server = shared();
    const alice = await heldReader(server, 'b-alice');
    const bankId = await seedManualBank(server, alice.userId, 'Broker bank');
    const broker = await seedManualAccount(server, alice.userId, {
      bankId,
      displayName: 'Broker',
      kind: 'securities',
      entries: [
        ['2026-01-20', 20000n, 15000n],
        ['2026-02-03', 21000n, 15000n],
      ],
    });
    const wallet = await seedManualAccount(server, alice.userId, {
      bankId: null,
      displayName: 'Wallet',
      kind: 'cash',
      entries: [['2026-02-01', 3000n]],
    });
    const json = await overview(server, alice.cookie);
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
    expect(json.manual as unknown).toEqual([
      {
        bank: { id: bankId, name: 'Broker bank' },
        lastEntryDay: '2026-02-03',
        subtotals: [eur('21000')],
        items: [
          {
            ...item(broker, 'Broker', 'securities'),
            balance: { amountMinor: '21000', currency: 'EUR', day: '2026-02-03' },
            paidIn: eur('15000'),
            gain: eur('6000'),
            monthChange: eur('1000'),
          },
        ],
      },
      {
        bank: null,
        lastEntryDay: '2026-02-01',
        subtotals: [eur('3000')],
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
    expect(json.banks.flatMap((bank) => bank.items.map((entry) => entry.id))).toEqual([alice.held.accountId, alice.held.depotId]);
    expect(json.netWorth).toEqual({
      totals: [
        {
          currency: 'EUR',
          total: eur('624000'),
          afterPending: eur('623500'),
          changeSinceMonthEnd: eur('1500'),
          split: { cash: eur('3000'), savings: null, investments: eur('521000'), liabilities: null, other: eur('100000') },
        },
      ],
      missing: [],
      changeMissing: [wallet],
    });
  });

  test('owned items group by held login and then by bank code, viewer items by sharer, manual accounts by bank, and every subtotal adds up to the net worth', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'c-alice');
    const bob = await member(server, 'c-bob', 'Zed');
    const carol = await member(server, 'c-carol', 'Anna');
    const dave = await member(server, 'c-dave', 'Sam');
    const erin = await member(server, 'c-erin', 'Sam');
    const read = (amount: bigint) => ({
      from: '2026-01-01',
      to: '2026-02-08',
      closingMinor: amount,
      currentMinor: amount,
      finishedAt: heldAt,
    });
    const heldLogin = await seedLogin(sql, alice.userId, 'c-alice-held');
    const unreadLogin = await seedLogin(sql, alice.userId, 'c-alice-unread');
    const spareLogin = await seedLogin(sql, alice.userId, 'c-alice-spare');
    const hiddenLogin = await seedLogin(sql, alice.userId, 'c-alice-hidden', '12030000');
    const orphanLogin = await seedLogin(sql, null, 'c-orphan');
    const bobLogin = await seedLogin(sql, bob.userId, 'c-bob-held');
    const held = await seedBankAccount(sql, alice.userId, { loginId: heldLogin, key: 'c-held', kind: 'checking' });
    await seedBankRead(sql, held, read(1000n));
    const card = await seedBankAccount(sql, alice.userId, { loginId: hiddenLogin, key: 'c-card', kind: 'creditCard' });
    await seedBankRead(sql, card, read(-100n));
    const detached = await seedBankAccount(sql, alice.userId, { loginId: null, key: 'c-detached', kind: 'savings', bankCode: '10010010' });
    await seedBankRead(sql, detached, read(100n));
    const joint = await seedBankAccount(sql, bob.userId, { loginId: bobLogin, key: 'c-joint' });
    await seedBankRead(sql, joint, read(20000n));
    await insertAccess(sql, 'account', joint, alice.userId, 'owner', bob.userId);
    const jointLate = await seedBankAccount(sql, bob.userId, { loginId: bobLogin, key: 'c-joint-late', kind: 'checking' });
    await insertAccess(sql, 'account', jointLate, alice.userId, 'owner', bob.userId);
    const unread = await seedBankDepot(sql, alice.userId, { loginId: unreadLogin, key: 'c-unread' });
    const holderless = await seedBankDepot(sql, alice.userId, { loginId: orphanLogin, key: 'c-holderless' });
    await seedDepotStatement(sql, holderless, '2026-01-30', 500n, heldAt);
    const viewed = async (owner: string, key: string, grantedBy: string | null, amount: bigint | null) => {
      const id = await seedBankAccount(sql, owner, { loginId: bobLogin, key, kind: 'checking' });
      if (amount !== null) await seedBankRead(sql, id, read(amount));
      await insertAccess(sql, 'account', id, alice.userId, 'viewer', grantedBy);
      return id;
    };
    const carolViewed = await viewed(carol.userId, 'c-carol-viewed', carol.userId, 7n);
    const unknownShare = await viewed(carol.userId, 'c-unknown', null, null);
    const erinViewed = await viewed(erin.userId, 'c-erin-viewed', erin.userId, 9n);
    const bobViewed = await viewed(bob.userId, 'c-bob-viewed', bob.userId, 300_000n);
    const daveViewed = await viewed(dave.userId, 'c-dave-viewed', dave.userId, 8n);
    const bobDepot = await seedBankDepot(sql, bob.userId, { loginId: bobLogin, key: 'c-bob-depot' });
    await seedDepotStatement(sql, bobDepot, '2026-01-30', 70_000n, heldAt);
    await insertAccess(sql, 'depot', bobDepot, alice.userId, 'viewer', bob.userId);
    const bobWallet = await seedManualAccount(server, bob.userId, {
      bankId: await seedManualBank(server, bob.userId, 'Bob bank'),
      displayName: 'Bob wallet',
      kind: 'cash',
      entries: [['2026-01-25', 4_000_000n]],
    });
    await insertAccess(sql, 'manualAccount', bobWallet, alice.userId, 'viewer', bob.userId);
    const carolWallet = await seedManualAccount(server, carol.userId, { bankId: null, displayName: 'Carol wallet', kind: 'cash' });
    await insertAccess(sql, 'manualAccount', carolWallet, alice.userId, 'viewer', carol.userId);
    const second = await seedManualBank(server, alice.userId, 'Second', new Date('2026-02-10T09:00:02.000Z'));
    const first = await seedManualBank(server, alice.userId, 'First', new Date('2026-02-10T09:00:01.000Z'));
    const broker = await seedManualAccount(server, alice.userId, {
      bankId: first,
      displayName: 'Broker',
      kind: 'securities',
      entries: [['2026-01-20', 5000n, 4000n]],
    });
    const empty = await seedManualAccount(server, alice.userId, { bankId: first, displayName: 'Empty', kind: 'savings' });
    const manualCard = await seedManualAccount(server, alice.userId, {
      bankId: first,
      displayName: 'Card',
      kind: 'creditCard',
      entries: [['2026-01-28', -400n]],
    });
    const wallet = await seedManualAccount(server, alice.userId, {
      bankId: null,
      displayName: 'Wallet',
      kind: 'cash',
      entries: [['2026-01-25', 30n]],
    });
    const giro = await seedManualAccount(server, alice.userId, {
      bankId: null,
      displayName: 'Giro',
      kind: 'checking',
      entries: [['2026-01-26', 70n]],
    });
    const response = await server.get('/api/overview', alice.cookie);
    const text = await response.text();
    expect(response.status).toBe(200);
    for (const foreignLogin of [bobLogin, orphanLogin]) expect(text).not.toContain(foreignLogin);
    const json = JSON.parse(text) as OverviewJson;
    expect(overviewResponse.safeParse(json).success).toBe(true);
    expect(json.banks.map((bank) => [bank.id, bank.bankCode ?? null, bank.login === null, bank.items.map((item) => item.id)])).toEqual([
      [heldLogin, null, false, [held]],
      [unreadLogin, null, false, [unread]],
      [spareLogin, null, false, []],
      [hiddenLogin, null, true, [card]],
      [null, '10010010', true, [detached]],
      [null, '50010517', true, [joint, jointLate, holderless]],
    ]);
    const accountItem = (id: string, displayName: string, accountKind: string, amount: string, synced: boolean) => ({
      kind: 'account',
      id,
      accountKind,
      displayName,
      iban: 'DE02500105170000000000',
      currency: 'EUR',
      role: 'owner',
      sharedBy: null,
      counted: true,
      balance: { amountMinor: amount, currency: 'EUR', observedAt: heldAt },
      afterPending: null,
      monthChange: eur('0'),
      through: null,
      coveredFrom: null,
      synced,
      lastCompleteSync: heldAt,
    });
    expect(json.banks.slice(3, 5)).toEqual([
      {
        id: hiddenLogin,
        login: null,
        lastCompleteSync: heldAt,
        subtotals: [eur('-100')],
        items: [accountItem(card, 'c-card', 'creditCard', '-100', true)],
      },
      {
        id: null,
        login: null,
        bankCode: '10010010',
        lastCompleteSync: heldAt,
        subtotals: [eur('100')],
        items: [accountItem(detached, 'c-detached', 'savings', '100', false)],
      },
    ]);
    expect(json.banks.map((bank) => [bank.lastCompleteSync, bank.subtotals])).toEqual([
      [heldAt, [eur('1000')]],
      [null, []],
      [null, []],
      [heldAt, [eur('-100')]],
      [heldAt, [eur('100')]],
      [null, [eur('20500')]],
    ]);
    const zed = { username: 'c-bob', displayName: 'Zed' };
    expect(json.banks[5]?.items.map((item) => [item.id, item.sharedBy, item.counted])).toEqual([
      [joint, zed, true],
      [jointLate, zed, true],
      [holderless, null, true],
    ]);
    expect(
      json.shared.map((group) => [group.sharedBy, group.items.map((item) => [item.kind, item.id, item.role, item.sharedBy, item.counted])]),
    ).toEqual([
      [
        zed,
        [
          ['account', bobViewed, 'viewer', zed, false],
          ['depot', bobDepot, 'viewer', zed, false],
          ['manual', bobWallet, 'viewer', zed, false],
        ],
      ],
      [
        { username: 'c-carol', displayName: 'Anna' },
        [
          ['account', carolViewed, 'viewer', { username: 'c-carol', displayName: 'Anna' }, false],
          ['manual', carolWallet, 'viewer', { username: 'c-carol', displayName: 'Anna' }, false],
        ],
      ],
      [{ username: 'c-dave', displayName: 'Sam' }, [['account', daveViewed, 'viewer', { username: 'c-dave', displayName: 'Sam' }, false]]],
      [{ username: 'c-erin', displayName: 'Sam' }, [['account', erinViewed, 'viewer', { username: 'c-erin', displayName: 'Sam' }, false]]],
      [null, [['account', unknownShare, 'viewer', null, false]]],
    ]);
    const items = [...json.banks.flatMap((bank) => bank.items), ...json.shared.flatMap((group) => group.items)];
    expect(JSON.stringify(items)).not.toContain('login');
    expect(
      json.manual.map((group) => [group.bank, group.lastEntryDay, group.subtotals, group.items.map((item) => [item.id, item.counted])]),
    ).toEqual([
      [
        { id: first, name: 'First' },
        '2026-01-28',
        [eur('4600')],
        [
          [broker, true],
          [empty, true],
          [manualCard, true],
        ],
      ],
      [{ id: second, name: 'Second' }, null, [], []],
      [
        null,
        '2026-01-26',
        [eur('100')],
        [
          [wallet, true],
          [giro, true],
        ],
      ],
    ]);
    expect(json.netWorth.totals).toEqual([
      {
        currency: 'EUR',
        total: eur('26200'),
        afterPending: null,
        changeSinceMonthEnd: eur('0'),
        split: { cash: eur('1100'), savings: eur('100'), investments: eur('5500'), liabilities: eur('-500'), other: eur('20000') },
      },
    ]);
    expect(json.netWorth.missing).toEqual(sortedIds(unread, jointLate, empty));
    expect(subtotalSum(json)).toEqual({ EUR: 26200n });
    const withoutLiabilities = await overview(server, alice.cookie, '?liabilities=false');
    expect(withoutLiabilities.netWorth.totals[0]?.split).toEqual({
      cash: eur('1100'),
      savings: eur('100'),
      investments: eur('5500'),
      liabilities: null,
      other: eur('20000'),
    });
    expect(totalsOf(withoutLiabilities)).toEqual({ EUR: '26700' });
    expect(subtotalSum(withoutLiabilities)).toEqual({ EUR: 26700n });
    expect(withoutLiabilities.banks[3]).toMatchObject({ lastCompleteSync: heldAt, subtotals: [], items: [{ id: card, counted: false }] });
    expect(withoutLiabilities.manual[0]).toMatchObject({ subtotals: [eur('5000')] });
    expect(withoutLiabilities.manual[0]?.items.map((item) => item.counted)).toEqual([true, true, false]);
    const withoutInvestments = await overview(server, alice.cookie, '?investments=false');
    expect(totalsOf(withoutInvestments)).toEqual({ EUR: '20700' });
    expect(subtotalSum(withoutInvestments)).toEqual({ EUR: 20700n });
    expect(withoutInvestments.netWorth.totals[0]?.split.investments).toBeNull();
    expect(withoutInvestments.netWorth.missing).toEqual(sortedIds(jointLate, empty));
    expect(withoutInvestments.banks[1]).toMatchObject({ lastCompleteSync: null, subtotals: [], items: [{ id: unread, counted: false }] });
  });

  test('totals are per currency in currency order, with a null split bucket where nothing counts and a change only where both points have data', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'd-alice');
    const bob = await heldReader(server, 'd-bob');
    const login = await seedLogin(sql, alice.userId, 'd-alice-held');
    const account = async (key: string, kind: string, currency: string, from: string, amount: bigint, booked: bigint | null) => {
      const id = await seedBankAccount(sql, alice.userId, { loginId: login, key, kind, currency });
      await seedBankRead(sql, id, { from, to: '2026-02-08', closingMinor: amount, currentMinor: amount, finishedAt: heldAt });
      if (booked !== null) await seedBookings(sql, id, [{ bookingDate: '2026-02-03', amountMinor: booked }]);
      return id;
    };
    const euro = await account('d-euro', 'checking', 'EUR', '2026-01-01', 1000n, 250n);
    const dollar = await account('d-dollar', 'savings', 'USD', '2026-01-01', 500n, -3n);
    const franc = await account('d-franc', 'checking', 'CHF', '2026-02-01', 40n, null);
    const pound = await seedBankAccount(sql, alice.userId, { loginId: login, key: 'd-pound', kind: 'checking', currency: 'GBP' });
    await grantViewer(sql, alice.userId, { accountId: bob.held.accountId });
    const only = await seedManualBank(server, alice.userId, 'Only');
    const savings = await seedManualAccount(server, alice.userId, {
      bankId: only,
      displayName: 'Savings',
      kind: 'savings',
      entries: [['2026-01-15', 200n]],
    });
    const json = await overview(server, alice.cookie);
    const split = (currency: string, cash: string | null, savingsAmount: string | null) => ({
      cash: cash === null ? null : { amountMinor: cash, currency },
      savings: savingsAmount === null ? null : { amountMinor: savingsAmount, currency },
      investments: null,
      liabilities: null,
      other: null,
    });
    expect(json.netWorth).toEqual({
      totals: [
        {
          currency: 'CHF',
          total: { amountMinor: '40', currency: 'CHF' },
          afterPending: null,
          changeSinceMonthEnd: null,
          split: split('CHF', '40', null),
        },
        { currency: 'EUR', total: eur('1200'), afterPending: null, changeSinceMonthEnd: eur('250'), split: split('EUR', '1000', '200') },
        {
          currency: 'USD',
          total: { amountMinor: '500', currency: 'USD' },
          afterPending: null,
          changeSinceMonthEnd: { amountMinor: '-3', currency: 'USD' },
          split: split('USD', null, '500'),
        },
      ],
      missing: [pound],
      changeMissing: sortedIds(franc, pound),
    });
    expect(json.banks.map((bank) => [bank.id, bank.subtotals, bank.items.map((item) => [item.id, item.monthChange])])).toEqual([
      [
        login,
        [{ amountMinor: '40', currency: 'CHF' }, eur('1000'), { amountMinor: '500', currency: 'USD' }],
        [
          [euro, eur('250')],
          [dollar, { amountMinor: '-3', currency: 'USD' }],
          [franc, null],
          [pound, null],
        ],
      ],
    ]);
    expect(json.manual).toMatchObject([{ bank: { id: only, name: 'Only' }, items: [{ id: savings, monthChange: eur('0') }] }]);
    expect(json.shared.flatMap((group) => group.items.map((item) => [item.id, item.counted, item.monthChange]))).toEqual([
      [bob.held.accountId, false, eur('500')],
    ]);
  });

  test('leaving out investments or liabilities drops those items from the total, the split and the change, but still shows them', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 'e-alice');
    const read = (closing: bigint) => ({
      from: '2026-01-01',
      to: '2026-02-08',
      closingMinor: closing,
      currentMinor: closing + 1n,
      finishedAt: heldAt,
    });
    const savings = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'e-savings', kind: 'savings' });
    await seedBankRead(sql, savings, read(2000n));
    const card = await seedBankAccount(sql, alice.userId, { loginId: alice.held.loginId, key: 'e-card', kind: 'creditCard' });
    await seedBankRead(sql, card, read(-300n));
    await seedDepotStatement(sql, alice.held.depotId, '2026-02-06', 501_000n);
    const facts = async (query: string) => {
      const json = await overview(server, alice.cookie, query);
      expect(subtotalSum(json)).toEqual({ EUR: BigInt(totalsOf(json).EUR ?? '') });
      const [total] = json.netWorth.totals;
      return {
        total: total?.total?.amountMinor,
        change: total?.changeSinceMonthEnd?.amountMinor,
        split: total?.split,
        items: json.banks.flatMap((bank) => bank.items.map((item) => [item.id, item.counted, item.monthChange?.amountMinor])),
      };
    };
    const items = (depotCounted: boolean, cardCounted: boolean) => [
      [alice.held.accountId, true, '500'],
      [savings, true, '1'],
      [card, cardCounted, '1'],
      [alice.held.depotId, depotCounted, '1000'],
    ];
    expect(await facts('')).toEqual({
      total: '602702',
      change: '1502',
      split: { cash: null, savings: eur('2001'), investments: eur('501000'), liabilities: eur('-299'), other: eur('100000') },
      items: items(true, true),
    });
    expect(await facts('?investments=false')).toEqual({
      total: '101702',
      change: '502',
      split: { cash: null, savings: eur('2001'), investments: null, liabilities: eur('-299'), other: eur('100000') },
      items: items(false, true),
    });
    expect(await facts('?liabilities=false')).toEqual({
      total: '603001',
      change: '1501',
      split: { cash: null, savings: eur('2001'), investments: eur('501000'), liabilities: null, other: eur('100000') },
      items: items(true, false),
    });
  });

  test('shows the covered range and the sync link of each account', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await member(server, 'h-alice');
    const bob = await member(server, 'h-bob');
    const dave = await member(server, 'h-dave');
    const aliceLogin = await seedLogin(sql, alice.userId, 'h-alice-held');
    const bobLogin = await seedLogin(sql, bob.userId, 'h-bob-held');
    const readThrough = async (accountId: string, windows: readonly (readonly [string, string])[]) => {
      for (const [from, to] of windows) await seedBankRead(sql, accountId, { from, to, closingMinor: 1n, finishedAt: heldAt });
      const through = windows.at(-1)?.[1];
      await sql`
        insert into sync_state (account_id, window_from, window_to, through, updated_at)
        values (${accountId}, ${windows.at(-1)?.[0]}, ${through}, ${through}, now())`;
    };
    const covered = await seedBankAccount(sql, alice.userId, { loginId: aliceLogin, key: 'h-covered', kind: 'checking' });
    await readThrough(covered, [
      ['2026-09-01', '2026-10-15'],
      ['2026-10-10', '2026-11-30'],
    ]);
    const gap = await seedBankAccount(sql, alice.userId, { loginId: aliceLogin, key: 'h-gap', kind: 'checking' });
    await readThrough(gap, [
      ['2026-09-01', '2026-10-03'],
      ['2026-10-05', '2026-11-30'],
    ]);
    const unread = await seedBankAccount(sql, alice.userId, { loginId: aliceLogin, key: 'h-unread', kind: 'checking' });
    const joint = await seedBankAccount(sql, bob.userId, { loginId: bobLogin, key: 'h-joint', kind: 'checking' });
    await readThrough(joint, [['2026-09-10', '2026-11-30']]);
    await insertAccess(sql, 'account', joint, alice.userId, 'owner', bob.userId);
    const detached = await seedBankAccount(sql, bob.userId, { loginId: bobLogin, key: 'h-detached', kind: 'checking' });
    await readThrough(detached, [['2026-09-20', '2026-11-20']]);
    await insertAccess(sql, 'account', detached, alice.userId, 'owner', bob.userId);
    await sql`update accounts set login_id = null where id = ${detached}`;
    await insertAccess(sql, 'account', covered, dave.userId, 'viewer', alice.userId);
    const coverage = (json: OverviewJson) =>
      [...json.banks, ...json.shared]
        .flatMap((group) => group.items)
        .map((item) => {
          const { id, through, coveredFrom, synced } = item as unknown as Record<string, unknown>;
          return [id, through, coveredFrom, synced];
        });
    expect(coverage(await overview(server, alice.cookie))).toEqual([
      [covered, '2026-11-30', '2026-09-01', true],
      [gap, '2026-11-30', '2026-10-05', true],
      [unread, null, null, true],
      [joint, '2026-11-30', '2026-09-10', true],
      [detached, '2026-11-20', '2026-09-20', false],
    ]);
    expect(coverage(await overview(server, dave.cookie))).toEqual([[covered, '2026-11-30', '2026-09-01', true]]);
  });

  test('a bank group shows the oldest last complete sync of its items, and none once one of its items was never synced', async () => {
    const server = shared();
    const { sql } = server;
    const alice = await heldReader(server, 'g-alice');
    const current = await seedAccount(sql, alice, 'g-current');
    await seedBankRead(sql, current, { from: '2026-01-01', to: '2026-02-08', closingMinor: 1n, finishedAt: '2026-02-09T06:00:00.000Z' });
    const failing = await seedAccount(sql, alice, 'g-failing');
    await seedClosingRun(sql, failing, {
      from: '2026-01-01',
      to: '2026-01-19',
      day: '2026-01-19',
      amountMinor: 5n,
      finishedAt: '2026-01-20T06:00:00.000Z',
    });
    const lastSync = async (query = '') => (await overview(server, alice.cookie, query)).banks[0]?.lastCompleteSync;
    expect(await lastSync()).toBe('2026-01-20T06:00:00.000Z');
    await sql`update depot_statements set observed_at = '2026-01-10T06:00:00Z' where depot_id = ${alice.held.depotId}`;
    expect([await lastSync(), await lastSync('?investments=false')]).toEqual(['2026-01-10T06:00:00.000Z', '2026-01-10T06:00:00.000Z']);
    await seedAccount(sql, alice, 'g-never');
    expect(await lastSync()).toBeNull();
  });
});
