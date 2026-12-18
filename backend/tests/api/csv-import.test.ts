import { describe, expect, test } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow, lastDayWindow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { importBaseline } from '../../src/storage/postgres-import-reads';
import {
  type BankHarness,
  createdLogin,
  expectFailure,
  gatedExchange,
  loginOf,
  type Member,
  member,
  missingId,
  runStartRecorded,
  settled,
  trackedAccount,
  withBankHarness,
} from '../fixtures/bank-login-api';
import { withHeldLock } from '../fixtures/held-data';
import { type CsvRow, type IngCsvOptions, ingCsv, ingCsvHeader } from '../fixtures/ing-csv';
import { databaseAvailable } from '../fixtures/test-database';

// Today is 2026-02-01 in Europe/Berlin under the fake clock; the earliest day a first sync requests is 2025-11-05.
const syncedWindow = syncWindow(null, accountDay(fakeNow()));
const coverageStart = syncedWindow.from;
const dayBeforeCoverage = '2025-11-04';

interface Held {
  readonly alice: Member;
  readonly loginId: string;
  readonly accountId: string;
}

interface Answer {
  readonly added: number;
  readonly skipped: number;
  readonly from: string | null;
  readonly to: string | null;
}

const firstReadRows: readonly CsvRow[] = [
  { bookingDate: '2025-12-03', valueDate: '2025-12-03', amountMinor: 6000n, counterparty: ' Fixture employer ', purpose: 'Fixture salary' },
  { bookingDate: '2025-12-15', valueDate: '2025-12-16', amountMinor: -1000n, counterparty: 'Fixture grocer', bookingText: 'Lastschrift' },
];

function csv(options: Partial<IngCsvOptions> & Pick<IngCsvOptions, 'from' | 'to' | 'rows'>): Uint8Array {
  return ingCsv({ iban: fakeIng.iban, openingMinor: 5000n, ...options });
}

const firstReadFile = csv({ from: '2025-12-01', to: '2026-01-01', rows: firstReadRows });

const olderRows: readonly CsvRow[] = [
  { bookingDate: '2025-10-02', amountMinor: 9000n, counterparty: 'Fixture employer', purpose: 'Fixture salary' },
  { bookingDate: '2025-10-20', amountMinor: -2000n, counterparty: 'Fixture landlord', purpose: 'Fixture rent' },
];

const olderFile = ingCsv({ iban: fakeIng.iban, from: '2025-10-01', to: dayBeforeCoverage, openingMinor: 3000n, rows: olderRows });

function encoded(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function upload(harness: BankHarness, accountId: string, cookie: string, bytes: Uint8Array): Promise<Response> {
  return harness.call('POST', `/api/accounts/${accountId}/import`, cookie, { file: encoded(bytes) });
}

async function imported(response: Response): Promise<Answer> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toStartWith('200 ');
  return JSON.parse(text) as Answer;
}

async function heldAccount(harness: BankHarness): Promise<Held> {
  const alice = await member(harness, 'alice');
  const login = await createdLogin(harness, alice.cookie);
  const account = await trackedAccount(harness, login.id, alice.id);
  return { alice, loginId: login.id, accountId: account.id };
}

async function syncNow(harness: BankHarness, held: Held, window: { from: string; to: string }, scenario: 'initial' | 'empty' = 'initial') {
  harness.use(fakeIngBank(scenario, 'mt940', { accountKey: fakeIng.accountKey, ...window }).exchange);
  expect((await harness.call('POST', `/api/bank-logins/${held.loginId}/sync`, held.alice.cookie)).status).toBe(202);
  return settled(harness, held.loginId, held.alice.cookie);
}

interface StoredRow {
  readonly day: string;
  readonly amount: string;
  readonly occurrence: number;
  readonly description: string | null;
  readonly counterparty: string | null;
}

async function storedRows(harness: BankHarness): Promise<StoredRow[]> {
  return harness.server.sql`select booking_date::text as day, amount_minor::text as amount, occurrence, description, counterparty
    from bookings order by booking_date, occurrence, amount_minor`;
}

async function storedCounts(harness: BankHarness) {
  const [row] = await harness.server.sql`select (select count(*)::int from bookings) as bookings,
    (select count(*)::int from sync_runs) as runs, (select count(*)::int from closing_balances) as closings,
    (select count(*)::int from balance_snapshots) as snapshots, (select count(*)::int from sync_state) as states`;
  return row;
}

async function coveredFrom(harness: BankHarness, held: Held): Promise<string | null | undefined> {
  const response = await harness.call('GET', '/api/overview', held.alice.cookie);
  const overview = (await response.json()) as { banks: { items: { id: string; coveredFrom: string | null }[] }[] };
  return overview.banks.flatMap((bank) => bank.items).find((item) => item.id === held.accountId)?.coveredFrom;
}

async function octoberBalances(harness: BankHarness, held: Held): Promise<Record<string, string | null>> {
  const response = await harness.call('GET', `/api/cash-balance?month=2025-10&accounts=${held.accountId}`, held.alice.cookie);
  type Days = { day: string; amountMinor: string | null }[];
  const body = (await response.json()) as { days: Days; previousDays: Days };
  const picked = ['2025-09-30', '2025-10-01', '2025-10-02', '2025-10-19', '2025-10-20', '2025-10-31'];
  const days = [...body.previousDays, ...body.days].filter(({ day }) => picked.includes(day));
  return Object.fromEntries(days.map(({ day, amountMinor }) => [day, amountMinor]));
}

describe.skipIf(!databaseAvailable)('CSV import', () => {
  test('a first read stores the file, sets the checkpoint on its end, and Sync now continues from it without duplicates', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      expect(await imported(await upload(harness, held.accountId, held.alice.cookie, firstReadFile))).toEqual({
        added: 2,
        skipped: 0,
        from: '2025-12-01',
        to: '2026-01-01',
      });
      expect(await storedRows(harness)).toEqual([
        { day: '2025-12-03', amount: '6000', occurrence: 1, description: 'Fixture salary', counterparty: 'Fixture employer' },
        { day: '2025-12-15', amount: '-1000', occurrence: 1, description: 'Lastschrift', counterparty: 'Fixture grocer' },
      ]);
      const listed = await harness.call('GET', `/api/accounts/${held.accountId}/bookings?from=2025-01-01`, held.alice.cookie);
      const { bookings } = (await listed.json()) as { bookings: { bookingDate: string; description: string | null }[] };
      expect(bookings.map(({ bookingDate, description }) => [bookingDate, description])).toEqual([
        ['2025-12-15', 'Lastschrift'],
        ['2025-12-03', 'Fixture salary'],
      ]);
      expect((await loginOf(harness, held.loginId, held.alice.cookie)).accounts).toMatchObject([
        { through: '2026-01-01', lastResult: null },
      ]);
      expect(await storedCounts(harness)).toEqual({ bookings: 2, runs: 1, closings: 1, snapshots: 1, states: 1 });
      const [snapshot] = await harness.server.sql`select amount_minor::text as amount, observed_at from balance_snapshots`;
      expect(snapshot).toEqual({ amount: '10000', observed_at: new Date('2026-01-01T23:00:00.000Z') });

      const synced = await syncNow(harness, held, { from: '2026-01-01', to: '2026-01-31' });
      expect(synced.lastRun).toMatchObject({ kind: 'sync', result: 'complete', reason: null });
      expect(synced.accounts).toMatchObject([{ through: '2026-01-31', lastResult: 'complete' }]);
      expect((await storedRows(harness)).map(({ day, amount }) => `${day} ${amount}`)).toEqual([
        '2025-12-03 6000',
        '2025-12-15 -1000',
        '2026-01-06 -1234',
        '2026-01-06 -1234',
      ]);
      expect(await coveredFrom(harness, held)).toBe('2025-12-01');
    });
  });

  test('a file ending today keeps today out, closes on yesterday, and the next sync reads from that day', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      const rows = [
        { bookingDate: '2026-01-25', amountMinor: -500n, purpose: 'Fixture kiosk' },
        { bookingDate: '2026-02-01', amountMinor: -300n, purpose: 'Fixture bakery' },
      ];
      const file = csv({ from: '2026-01-20', to: '2026-02-01', rows });
      expect(await imported(await upload(harness, held.accountId, held.alice.cookie, file))).toEqual({
        added: 1,
        skipped: 1,
        from: '2026-01-20',
        to: '2026-01-31',
      });
      expect(await harness.server.sql`select day::text, amount_minor::text as amount from closing_balances`).toEqual([
        { day: '2026-01-31', amount: '4500' },
      ]);
      const synced = await syncNow(harness, held, lastDayWindow, 'empty');
      expect(synced.accounts).toMatchObject([{ through: '2026-01-31', lastResult: 'complete', lastReason: null }]);
      expect((await storedRows(harness)).map(({ day }) => day)).toEqual(['2026-01-25']);
    });
  });

  test('same-key twins in one file are two bookings, and the first sync over their day keeps both', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      const twin = { bookingDate: '2026-01-06', valueDate: '2026-01-07', amountMinor: -1234n, counterparty: 'Fixture merchant' };
      const file = csv({
        from: '2026-01-01',
        to: '2026-01-06',
        openingMinor: 10000n,
        rows: [
          { ...twin, purpose: 'Fixture shop one' },
          { ...twin, purpose: 'Fixture shop two' },
        ],
      });
      expect(await imported(await upload(harness, held.accountId, held.alice.cookie, file))).toMatchObject({ added: 2, skipped: 0 });
      expect((await storedRows(harness)).map(({ occurrence, description }) => [occurrence, description])).toEqual([
        [1, 'Fixture shop one'],
        [2, 'Fixture shop two'],
      ]);
      const synced = await syncNow(harness, held, { from: '2026-01-06', to: '2026-01-31' });
      expect(synced.accounts).toMatchObject([{ through: '2026-01-31', lastResult: 'complete' }]);
      expect((await storedRows(harness)).map(({ occurrence }) => occurrence)).toEqual([1, 2]);
    });
  });

  test('a first-read file that ends before the earliest day a sync requests answers importGap and stores nothing', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      const file = csv({ from: '2025-10-01', to: '2025-11-04', rows: [{ bookingDate: '2025-10-10', amountMinor: -100n }] });
      await expectFailure(await upload(harness, held.accountId, held.alice.cookie, file), 409, 'importGap');
      expect(await storedCounts(harness)).toEqual({ bookings: 0, runs: 0, closings: 0, snapshots: 0, states: 0 });
    });
  });

  test('older history extends the coverage and the day balances, and the same file again adds nothing', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      await syncNow(harness, held, syncedWindow);
      expect(await coveredFrom(harness, held)).toBe(coverageStart);
      expect(Object.values(await octoberBalances(harness, held))).toEqual([null, null, null, null, null, null]);
      const before = await loginOf(harness, held.loginId, held.alice.cookie);

      expect(await imported(await upload(harness, held.accountId, held.alice.cookie, olderFile))).toEqual({
        added: 2,
        skipped: 0,
        from: '2025-10-01',
        to: dayBeforeCoverage,
      });
      expect(await coveredFrom(harness, held)).toBe('2025-10-01');
      expect(await octoberBalances(harness, held)).toEqual({
        '2025-09-30': null,
        '2025-10-01': '3000',
        '2025-10-02': '12000',
        '2025-10-19': '12000',
        '2025-10-20': '10000',
        '2025-10-31': '10000',
      });
      expect(await loginOf(harness, held.loginId, held.alice.cookie)).toEqual(before);

      expect(await imported(await upload(harness, held.accountId, held.alice.cookie, olderFile))).toEqual({
        added: 0,
        skipped: 2,
        from: null,
        to: null,
      });
      expect(await storedCounts(harness)).toMatchObject({ bookings: 4, runs: 2, closings: 2, snapshots: 1 });
    });
  });

  test('older history refuses a gap and a wrong balance before the covered days, and stores only days before them on overlap', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      await syncNow(harness, held, syncedWindow);
      const stored = await storedCounts(harness);
      const options = { iban: fakeIng.iban, from: '2025-10-01', openingMinor: 3000n, rows: olderRows };
      await expectFailure(
        await upload(harness, held.accountId, held.alice.cookie, ingCsv({ ...options, to: '2025-11-03' })),
        409,
        'importGap',
      );
      await expectFailure(
        await upload(harness, held.accountId, held.alice.cookie, ingCsv({ ...options, to: dayBeforeCoverage, openingMinor: 3001n })),
        409,
        'importBalanceMismatch',
      );
      expect(await storedCounts(harness)).toEqual(stored);

      const overlap = ingCsv({ ...options, to: '2025-11-20', rows: [...olderRows, { bookingDate: '2025-11-10', amountMinor: 50n }] });
      expect(await imported(await upload(harness, held.accountId, held.alice.cookie, overlap))).toEqual({
        added: 2,
        skipped: 1,
        from: '2025-10-01',
        to: dayBeforeCoverage,
      });
      expect((await storedRows(harness)).map(({ day }) => day)).toEqual(['2025-10-02', '2025-10-20', '2026-01-06', '2026-01-06']);
    });
  });

  test('a file that does not fit the account or cannot be read answers its reason and stores nothing', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      const send = (body: unknown) => harness.call('POST', `/api/accounts/${held.accountId}/import`, held.alice.cookie, body);
      const fit = { from: '2025-12-01', to: '2026-01-01', rows: firstReadRows };
      await expectFailure(
        await upload(harness, held.accountId, held.alice.cookie, csv({ ...fit, iban: 'DE43500105170000000041' })),
        400,
        'importAccountMismatch',
      );
      await expectFailure(
        await upload(harness, held.accountId, held.alice.cookie, csv({ ...fit, currency: 'USD' })),
        400,
        'importCurrencyMismatch',
      );
      const headerless = csv({ ...fit, mutate: (lines) => lines.filter((line) => line !== ingCsvHeader) });
      await expectFailure(await upload(harness, held.accountId, held.alice.cookie, headerless), 400, 'importUnreadable');
      await expectFailure(await send({ file: 'not base64!' }), 400, 'importUnreadable');
      await expectFailure(await send({ file: encoded(new Uint8Array(2_097_153)) }), 413, 'importTooLarge');
      await expectFailure(await send({}), 400, 'invalidRequest');
      expect(await storedCounts(harness)).toEqual({ bookings: 0, runs: 0, closings: 0, snapshots: 0, states: 0 });
    });
  });

  test('an account at a bank without an export format answers importFormatUnsupported', async () => {
    await withBankHarness(async (harness) => {
      const alice = await member(harness, 'alice');
      const login = await createdLogin(harness, alice.cookie);
      const [account]: { id: string }[] = await harness.server.sql`
        insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
        values ('other-bank-fixture', '12345678', 'DE89123456780000000042', 'EUR', ${login.id}, now()) returning id`;
      await harness.server.sql`insert into account_access (account_id, user_id, role) values (${account?.id ?? ''}, ${alice.id}, 'owner')`;
      await expectFailure(await upload(harness, account?.id ?? '', alice.cookie, firstReadFile), 400, 'importFormatUnsupported');
    });
  });

  test('only the login holder can import: co-owners, viewers, other users and missing accounts get notFound, an uppercase ID works', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      const [coOwner, viewer, stranger] = [await member(harness, 'bob'), await member(harness, 'carol'), await member(harness, 'dave')];
      await harness.server.sql`insert into account_access (account_id, user_id, role)
        values (${held.accountId}, ${coOwner.id}, 'owner'), (${held.accountId}, ${viewer.id}, 'viewer')`;
      for (const cookie of [coOwner.cookie, viewer.cookie, stranger.cookie])
        await expectFailure(await upload(harness, held.accountId, cookie, firstReadFile), 404, 'notFound');
      await expectFailure(await upload(harness, missingId, held.alice.cookie, firstReadFile), 404, 'notFound');
      await expectFailure(await upload(harness, 'not-an-id', held.alice.cookie, firstReadFile), 404, 'notFound');
      await expectFailure(await upload(harness, held.accountId, '', firstReadFile), 401, 'signInRequired');
      expect(await storedCounts(harness)).toEqual({ bookings: 0, runs: 0, closings: 0, snapshots: 0, states: 0 });
      expect(await imported(await upload(harness, held.accountId.toUpperCase(), held.alice.cookie, firstReadFile))).toMatchObject({
        added: 2,
      });
    });
  });

  test('a running run answers runInProgress, a locked account syncRunning and an interrupted login importFailed', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      const gate = gatedExchange();
      harness.use(gate.exchange);
      try {
        expect((await harness.call('POST', `/api/bank-logins/${held.loginId}/listing`, held.alice.cookie)).status).toBe(202);
        await runStartRecorded(harness, held.loginId, held.alice.cookie);
        await expectFailure(await upload(harness, held.accountId, held.alice.cookie, firstReadFile), 409, 'runInProgress');
      } finally {
        gate.open();
      }
      await settled(harness, held.loginId, held.alice.cookie);
      await withHeldLock(harness.server.sql, `finance-tracker:${fakeIng.accountKey}`, async () => {
        await expectFailure(await upload(harness, held.accountId, held.alice.cookie, firstReadFile), 409, 'syncRunning');
      });
      await harness.server.sql`insert into sync_runs (account_id, started_at, window_from, window_to)
        values (${held.accountId}, now(), '2026-01-01', '2026-01-31')`;
      await expectFailure(await upload(harness, held.accountId, held.alice.cookie, firstReadFile), 500, 'importFailed');
      expect(await storedCounts(harness)).toEqual({ bookings: 0, runs: 1, closings: 0, snapshots: 0, states: 0 });
    });
  });

  test('an account with a checkpoint but no closing balance answers importFailed and stores nothing', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      await harness.server.sql`insert into sync_state (account_id, window_from, window_to, through, updated_at)
        values (${held.accountId}, '2026-01-01', '2026-01-31', '2026-01-31', now())`;
      await expectFailure(await upload(harness, held.accountId, held.alice.cookie, olderFile), 500, 'importFailed');
      expect(await storedCounts(harness)).toEqual({ bookings: 0, runs: 0, closings: 0, snapshots: 0, states: 1 });
    });
  });

  test('the import reads take an uppercase account ID like its lowercase form', async () => {
    await withBankHarness(async (harness) => {
      const held = await heldAccount(harness);
      await syncNow(harness, held, syncedWindow);
      const lower = await importBaseline(harness.server.app.db, held.accountId);
      expect(lower?.kind).toBe('covered');
      expect(await importBaseline(harness.server.app.db, held.accountId.toUpperCase())).toEqual(lower);
    });
  });
});
