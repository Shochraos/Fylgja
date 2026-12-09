import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { asc } from 'drizzle-orm';
import type { AccountState, AccountStore } from '../../src/banking/account-store';
import { bookingId, bookingMatchKey } from '../../src/banking/booking-identity';
import { fakeExtraAccounts, fakeIng } from '../../src/banking/fints/fake-ing-bank';
import type { Booking, ReadAccount } from '../../src/banking/fints/types';
import { syncAccount } from '../../src/banking/sync';
import { importBookings } from '../../src/live-check/bookings-import';
import { setupMessages } from '../../src/live-check/settings';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';
import { balanceSnapshots, bookings, syncState } from '../../src/storage/schema';
import { databaseEnv } from '../fixtures/database-env';
import { importFileText, listEnv, rejectInserts, savedLine, useLiveCheck } from '../fixtures/live-check-run';
import { MemoryAccountStore } from '../fixtures/memory-account-store';
import { newKey } from '../fixtures/postgres-store';
import { testSessionPassphrase } from '../fixtures/session-passphrase';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const live = useLiveCheck('perTest');

const invalidLines = ['refused (importInvalid)', 'The file is invalid or has bookings after the saved checkpoint. Nothing was imported.'];
const importedLines = (added: number, kept: number, through: string) => [
  `imported: ${added} new, ${kept} already saved.`,
  `Start the next read on or before ${through}.`,
];
const readLine = (total: number, added: number) =>
  `${fakeIng.accountKey}: complete: ${total} bookings from 2026-01-01 to 2026-01-31, ${added} new, 1 pending.`;

interface StoredRow {
  readonly matchKey: string;
  readonly occurrence: number;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: string;
  readonly currency: string;
  readonly bankReference: string | null;
  readonly description: string | null;
}

async function exportBookingsFile(accountKey: string = fakeIng.accountKey) {
  const stored: StoredRow[] = await live.withSql(
    (sql) => sql`select match_key as "matchKey", occurrence, booking_date::text as "bookingDate", value_date::text as "valueDate",
      amount_minor::text as "amountMinor", currency, bank_reference as "bankReference", description from bookings order by booking_date, id`,
  );
  const rows = stored.map(({ matchKey, occurrence, ...row }) => ({ id: bookingId(accountKey, matchKey, occurrence), ...row }));
  const [snapshot]: { amountMinor: string; currency: string; observedAt: Date }[] = await live.withSql(
    (sql) =>
      sql`select amount_minor::text as "amountMinor", currency, observed_at as "observedAt" from balance_snapshots order by id desc limit 1`,
  );
  if (!snapshot) throw new Error('no balance');
  const fileBookings = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)));
  const balance = { amountMinor: snapshot.amountMinor, currency: snapshot.currency, observedAt: snapshot.observedAt.toISOString() };
  const texts = stored.flatMap((row) => [row.description, row.bankReference].filter((value): value is string => !!value));
  const dates = stored.map((row) => row.bookingDate).sort();
  return {
    text: `${JSON.stringify({ version: 1, accountKey, balance, bookings: fileBookings }, null, 2)}\n`,
    texts,
    from: dates[0] ?? '',
    to: dates.at(-1) ?? '',
  };
}

async function importFile(text: string, options: { env?: Record<string, string | undefined>; owner?: string } = {}) {
  const path = await live.writeFile(text);
  const args = ['import', `--file=${path}`, ...(options.owner === undefined ? [] : [`--owner=${options.owner}`])];
  return live.run('initial', { args, ...(options.env ? { env: options.env } : {}) });
}

async function storedState() {
  return {
    bookings: await live.count('bookings'),
    snapshots: await live.count('balance_snapshots'),
    closings: await live.count('closing_balances'),
    pending: await live.count('pending_bookings'),
  };
}

describe.skipIf(!databaseAvailable)('the import command', () => {
  test('imports an exported bookings file once without closing balance or pending entries, and later reads add only new bookings', async () => {
    expect((await live.run('initial')).code).toBe(0);
    const exported = await exportBookingsFile();
    expect(exported.texts.length).toBeGreaterThan(0);
    await live.freshDatabase();

    const first = await importFile(exported.text);
    expect(first.code).toBe(0);
    expect(first.out).toEqual(importedLines(2, 0, exported.to));
    expect(first.err).toEqual([]);
    expect(first.counts).toEqual({ factory: 0, wire: 0 });
    expect(first.terminal.rawModes).toEqual([]);
    for (const text of exported.texts) expect(first.out.join('\n')).not.toContain(text);
    expect(await storedState()).toEqual({ bookings: 2, snapshots: 1, closings: 0, pending: 0 });
    expect(
      await live.withSql(
        (sql) => sql`select window_from::text as "from", window_to::text as "to", through::text as through from sync_state`,
      ),
    ).toEqual([{ from: exported.from, to: exported.to, through: exported.to }]);

    const again = await importFile(exported.text);
    expect(again.out).toEqual(importedLines(0, 2, exported.to));
    expect(await storedState()).toEqual({ bookings: 2, snapshots: 1, closings: 0, pending: 0 });
    expect(await live.withSql((sql) => sql`select result from sync_runs order by id`)).toEqual([
      { result: 'complete' },
      { result: 'noChange' },
    ]);

    const read = await live.run('initial');
    expect(read.out).toEqual([readLine(2, 0), savedLine]);
    expect(await storedState()).toEqual({ bookings: 2, snapshots: 2, closings: 1, pending: 1 });
    expect((await importFile(exported.text)).out).toEqual(importedLines(0, 2, '2026-01-31'));
    expect(await storedState()).toEqual({ bookings: 2, snapshots: 2, closings: 1, pending: 1 });
    const december = await importFile(importFileText(fakeIng.accountKey, 'EUR', '2025-12-20'));
    expect(december.out).toEqual(importedLines(1, 0, '2026-01-31'));
    expect(await storedState()).toEqual({ bookings: 3, snapshots: 2, closings: 1, pending: 1 });

    const cleared = await live.run('no-pending');
    expect(cleared.out).toEqual([
      `${fakeIng.accountKey}: complete: 2 bookings from 2026-01-01 to 2026-01-31, 0 new, 0 pending.`,
      savedLine,
    ]);
    expect(await live.count('pending_bookings')).toBe(0);
    const overlapping = await live.run('repeat');
    expect(overlapping.out).toEqual([readLine(3, 1), savedLine]);
  });

  test('imports a file of any configured account and refuses one of an account that is not configured', async () => {
    const env = listEnv([fakeIng, fakeExtraAccounts.listed]);
    const second = await importFile(importFileText(fakeExtraAccounts.listed.accountKey), { env });
    expect(second.code).toBe(0);
    expect(second.out).toEqual(importedLines(1, 0, '2026-01-06'));
    const other = await importFile(importFileText(fakeExtraAccounts.discovered.accountKey), { env });
    expect(other.code).toBe(1);
    expect(other.out).toEqual([
      'refused (accountKeyMismatch)',
      'The file or the saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN. Nothing was imported.',
    ]);
    expect(await live.count('bookings')).toBe(1);
  });

  test('refuses a file that disagrees with the saved bookings and saves nothing', async () => {
    expect((await live.run('initial')).code).toBe(0);
    const { text, texts } = await exportBookingsFile();
    const [description] = texts;
    if (description === undefined) throw new Error('no description');
    const result = await importFile(text.replace(JSON.stringify(description), JSON.stringify(`${description} edited`)));
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'refused (importConflict)',
      'The file disagrees with bookings already saved for this account. Nothing was imported.',
    ]);
    expect(await live.count('bookings')).toBe(2);
  });

  test('refuses a file the database rejects, and the same file imports later without recovery', async () => {
    await live.withSql((sql) => sql.unsafe(rejectInserts('bookings')));
    const refused = await importFile(importFileText());
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual(['refused (importRejected)', 'The database refused the import. Nothing was imported.']);
    expect(await live.count('bookings')).toBe(0);
    expect(await live.withSql((sql) => sql`select result from sync_runs`)).toEqual([{ result: 'rejected' }]);
    await live.withSql((sql) => sql.unsafe('drop trigger test_reject_bookings on bookings'));
    const again = await importFile(importFileText());
    expect(again.code).toBe(0);
    expect(again.out).toEqual(importedLines(1, 0, '2026-01-06'));
  });

  test('refuses an invalid file before opening the database', async () => {
    const missing = databaseEnv({ ...live.database(), name: 'ft_missing_database' });
    const valid = importFileText();
    for (const text of [
      '{"version":1}',
      importFileText(fakeIng.accountKey, 'USD'),
      valid.replace('"amountMinor":"5","currency":"EUR"}]', '"amountMinor":"6","currency":"EUR"}]'),
    ]) {
      expect(text).not.toBe(valid);
      const result = await importFile(text, { env: missing });
      expect(result.code).toBe(1);
      expect(result.out).toEqual(invalidLines);
      expect(result.err).toEqual([]);
    }
  });

  test('new accounts belong to the login holder, and --owner names one only while the login has none', async () => {
    const [admin, other] = await live.withSql(
      (sql) => sql`insert into users (username, display_name, is_admin, created_at, updated_at)
        values ('admin', 'Admin', true, now(), now()), ('other', 'Other', false, now(), now()) returning id`,
    );
    const unowned = await importFile(importFileText());
    expect(unowned.code).toBe(2);
    expect(unowned.err).toEqual([`${setupMessages.loginUnowned}\n`]);
    const unknown = await importFile(importFileText(), { owner: 'nobody' });
    expect(unknown.code).toBe(2);
    expect(unknown.err).toEqual([`${setupMessages.ownerUnknown}\n`]);
    expect(unknown.err.join('')).not.toContain('nobody');
    expect({
      logins: await live.count('bank_logins'),
      accounts: await live.count('accounts'),
      bookings: await live.count('bookings'),
    }).toEqual({
      logins: 0,
      accounts: 0,
      bookings: 0,
    });

    expect((await importFile(importFileText(), { owner: 'Admin' })).code).toBe(0);
    const env = listEnv([fakeIng, fakeExtraAccounts.listed]);
    expect((await importFile(importFileText(fakeExtraAccounts.listed.accountKey), { env, owner: 'other' })).code).toBe(0);
    expect(await live.withSql((sql) => sql`select user_id from bank_logins`)).toEqual([{ user_id: admin?.id }]);
    expect(
      await live.withSql(
        (sql) =>
          sql`select a.account_key, x.user_id, x.role from account_access x join accounts a on a.id = x.account_id order by a.account_key`,
      ),
    ).toEqual([
      { account_key: fakeExtraAccounts.listed.accountKey, user_id: admin?.id, role: 'owner' },
      { account_key: fakeIng.accountKey, user_id: admin?.id, role: 'owner' },
    ]);
    expect(other?.id).not.toBe(admin?.id);
  });
});

describe.skipIf(!databaseAvailable)('the import in a container', () => {
  const liveCheck = fileURLToPath(new URL('../../scripts/live-check.ts', import.meta.url));
  const generator = fileURLToPath(new URL('../../scripts/synthetic-bookings-file.ts', import.meta.url));
  const accountKey = 'ci-synthetic-account';
  const spawn = (script: string, args: readonly string[], env: Record<string, string>) => {
    const result = Bun.spawnSync([process.execPath, 'run', '--no-env-file', script, ...args], {
      env: { PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', HOME: live.scratch, ...env },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };

  test('the synthetic CI file imports through the command with the PostgreSQL client variables cleared', async () => {
    expect(spawn(generator, [], {})).toEqual({ code: 2, out: '', err: 'Set FINANCE_TRACKER_ACCOUNT_KEY first.\n' });
    const generated = spawn(generator, [], { FINANCE_TRACKER_ACCOUNT_KEY: accountKey });
    expect({ code: generated.code, err: generated.err }).toEqual({ code: 0, err: '' });
    const file = await live.writeFile(generated.out);
    await live.withSql(
      (sql) =>
        sql`insert into users (username, display_name, is_admin, created_at, updated_at) values ('admin', 'Admin', true, now(), now())`,
    );
    const env = {
      FINANCE_TRACKER_ACCOUNT_KEY: accountKey,
      FINANCE_TRACKER_IBAN: fakeIng.iban,
      ...databaseEnv(live.database()),
      FINANCE_TRACKER_SESSION_KEY: testSessionPassphrase,
      PGOPTIONS: '-c default_transaction_read_only=on',
    };
    expect(spawn(liveCheck, ['import', `--file=${file}`], env)).toEqual({ code: 2, out: '', err: `${setupMessages.loginUnowned}\n` });
    expect(spawn(liveCheck, ['import', `--file=${file}`, '--owner=Admin'], env)).toEqual({
      code: 0,
      out: `${importedLines(2, 0, '2026-01-20').join('\n')}\n`,
      err: '',
    });
    const again = await live.run('initial', { args: ['import', `--file=${file}`], env: { FINANCE_TRACKER_ACCOUNT_KEY: accountKey } });
    expect(again.out).toEqual(importedLines(0, 2, '2026-01-20'));
    expect(await live.count('bookings')).toBe(2);
  });
});

const account = { accountKey: 'import-test-account', bankCode: '50010517', iban: 'DE02500105170000000000', currency: 'EUR' };
const coffee: Booking = {
  bookingDate: '2026-01-05',
  valueDate: '2026-01-05',
  amountMinor: -450n,
  currency: 'EUR',
  entryStatus: 'booked',
  description: 'Synthetic coffee',
  bankReference: 'SYNTHETIC-REF-A',
};
const twinOne: Booking = {
  bookingDate: '2026-01-10',
  valueDate: '2026-01-11',
  amountMinor: -999n,
  currency: 'EUR',
  entryStatus: 'booked',
  description: 'Synthetic twin one',
};
const twinTwo: Booking = { ...twinOne, description: 'Synthetic twin two' };
const salary: Booking = {
  bookingDate: '2026-01-20',
  valueDate: '2026-01-20',
  amountMinor: 250000n,
  currency: 'EUR',
  entryStatus: 'booked',
};
const late: Booking = { ...salary, bookingDate: '2026-01-25', valueDate: '2026-01-25', amountMinor: 7n };
const balance = { amountMinor: '123456', currency: 'EUR', observedAt: '2026-01-31T13:00:00+01:00' };

function row(booking: Booking, occurrence: number, key = account.accountKey): Record<string, unknown> {
  const { bookingDate, valueDate, amountMinor, currency, bankReference, description } = booking;
  return {
    id: bookingId(key, bookingMatchKey(booking), occurrence),
    bookingDate,
    valueDate,
    amountMinor: amountMinor.toString(),
    currency,
    ...(bankReference === undefined ? {} : { bankReference }),
    ...(description === undefined ? {} : { description }),
  };
}

const standardRows = (key = account.accountKey) => [row(coffee, 1, key), row(twinOne, 1, key), row(twinTwo, 2, key), row(salary, 1, key)];

function file(rows: readonly unknown[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ version: 1, accountKey: account.accountKey, balance, bookings: rows, ...overrides }, null, 2);
}

function reader(read: readonly Booking[]): ReadAccount {
  return async (window) => ({
    kind: 'complete',
    session: 'fixture-session',
    bookings: read,
    pending: [],
    balance: { kind: 'booked', amountMinor: 1n, currency: 'EUR', observedAt: '2026-02-01T00:00:00.000Z' },
    closingBalance: { day: window.to, amountMinor: 1n, currency: 'EUR' },
  });
}

async function readState(store: AccountStore): Promise<AccountState> {
  const result = await store.withAccount(account.accountKey, null, async ({ state }) => state);
  if (!('committed' in result)) throw new Error(`state unreadable: ${JSON.stringify(result)}`);
  return result;
}

async function withPostgres(use: (store: PostgresAccountStore, stored: () => Promise<string>) => Promise<void>): Promise<void> {
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      const store = new PostgresAccountStore(db, await newKey(), account);
      const stored = async () =>
        JSON.stringify(
          {
            bookings: await db.select().from(bookings).orderBy(asc(bookings.id)),
            balances: await db.select().from(balanceSnapshots).orderBy(asc(balanceSnapshots.id)),
            state: await db.select().from(syncState),
          },
          (_key, entry) => (typeof entry === 'bigint' ? `${entry}n` : entry),
        );
      await use(store, stored);
    } finally {
      await closeDatabase(db);
    }
  });
}

describe.skipIf(!databaseAvailable)('the import rules', () => {
  test('matches each booking by its stored id whatever the file order, and refuses a file that swaps what saved twin ids refer to', async () => {
    await withPostgres(async (store) => {
      const [first, second, third, fourth] = standardRows();
      expect(await importBookings(store, file([fourth, third, second, first]))).toEqual({
        kind: 'imported',
        added: 4,
        kept: 0,
        through: '2026-01-20',
      });
      const { committed } = await readState(store);
      expect(committed?.rows.map((entry) => [entry.date, entry.occurrences.length])).toEqual([
        ['2026-01-05', 1],
        ['2026-01-10', 2],
        ['2026-01-20', 1],
      ]);
      expect(committed?.balance).toEqual({ amountMinor: '123456', currency: 'EUR', observedAt: '2026-01-31T12:00:00.000Z' });
      const result = await syncAccount(
        store,
        { accountKey: account.accountKey, from: '2026-01-05', to: '2026-01-20' },
        reader([salary, twinTwo, coffee, twinOne]),
      );
      expect(result.kind === 'complete' && result.added).toBe(0);
      if (result.kind !== 'complete') return;
      expect(new Set(result.bookings.map((booking) => booking.id))).toEqual(new Set(standardRows().map((entry) => String(entry.id))));
    });
    await withPostgres(async (store, stored) => {
      const read = await syncAccount(
        store,
        { accountKey: account.accountKey, from: '2026-01-01', to: '2026-01-31' },
        reader([twinTwo, twinOne]),
      );
      expect(read.kind === 'complete' && read.added).toBe(2);
      const before = await stored();
      expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'refused', reason: 'importConflict' });
      expect(await stored()).toBe(before);
    });
  });

  test('keeps an existing checkpoint, takes the file balance only when it is newer and refuses bookings after the checkpoint', async () => {
    await withPostgres(async (store, stored) => {
      const read = await syncAccount(store, { accountKey: account.accountKey, from: '2026-01-01', to: '2026-01-31' }, reader([coffee]));
      expect(read.kind).toBe('complete');
      expect(await importBookings(store, file(standardRows()))).toEqual({ kind: 'imported', added: 3, kept: 1, through: '2026-01-31' });
      const kept = await readState(store);
      expect(kept.session).toBe('fixture-session');
      expect(kept.committed?.window).toEqual({ from: '2026-01-01', to: '2026-01-31' });
      expect(kept.committed?.through).toBe('2026-01-31');
      expect(kept.committed?.rows.reduce((count, entry) => count + entry.occurrences.length, 0)).toBe(4);
      expect(kept.committed?.balance).toEqual({ amountMinor: '1', currency: 'EUR', observedAt: '2026-02-01T00:00:00.000Z' });

      const newer = { amountMinor: '777', currency: 'EUR', observedAt: '2026-03-01T00:00:00Z' };
      expect(await importBookings(store, file(standardRows(), { balance: newer }))).toEqual({
        kind: 'imported',
        added: 0,
        kept: 4,
        through: '2026-01-31',
      });
      expect((await readState(store)).committed?.balance).toEqual({
        amountMinor: '777',
        currency: 'EUR',
        observedAt: '2026-03-01T00:00:00.000Z',
      });

      const before = await stored();
      const lateRow = row({ ...late, bookingDate: '2026-02-02', valueDate: '2026-02-02' }, 1);
      expect(await importBookings(store, file([...standardRows(), lateRow]))).toEqual({ kind: 'refused', reason: 'importInvalid' });
      expect(await stored()).toBe(before);
    });
  });

  test('imports amounts at the limits of a signed 64-bit integer and reads the saved rows back by date and key', async () => {
    await withPostgres(async (store) => {
      const highest = { ...coffee, amountMinor: 2n ** 63n - 1n };
      const lowest = { ...salary, amountMinor: -(2n ** 63n) };
      const sameDay = { ...salary, amountMinor: 1n };
      expect(await importBookings(store, file([row(lowest, 1), row(sameDay, 1), row(highest, 1)]))).toEqual({
        kind: 'imported',
        added: 3,
        kept: 0,
        through: '2026-01-20',
      });
      const rows = (await readState(store)).committed?.rows ?? [];
      expect(rows.map((entry) => entry.date)).toEqual(['2026-01-05', '2026-01-20', '2026-01-20']);
      expect(rows.slice(1).map((entry) => entry.key)).toEqual(
        rows
          .slice(1)
          .map((entry) => entry.key)
          .sort(),
      );
      expect(new Set(rows.map((entry) => entry.key)).size).toBe(3);
    });
  });

  const [first, second, third, fourth] = standardRows();
  const changed = (entry: Record<string, unknown> | undefined, change: Record<string, unknown>) => ({ ...entry, ...change });
  test.each([
    ['an id that does not match its booking', file([changed(first, { amountMinor: '-451' }), second, third, fourth])],
    ['an occurrence beyond its group', file([row(coffee, 2), second, third, fourth])],
    ['a tampered id', file([changed(first, { id: 'f'.repeat(64) }), second, third, fourth])],
    ['an id of the wrong account', file([row(coffee, 1, 'another-account'), second, third, fourth])],
    ['a missing first occurrence', file([first, third, fourth])],
    ['a repeated id', file([first, first, second, third, fourth])],
    ['no bookings', file([])],
    ['invalid JSON', '{'],
    ['another version', file(standardRows(), { version: 2 })],
    ['an extra top-level key', file(standardRows(), { extra: true })],
    ['an extra booking key', file([changed(first, { note: 'x' }), second, third, fourth])],
    ['a fractional amount', file([changed(first, { amountMinor: '-4.50' }), second, third, fourth])],
    ['a numeric amount', file([changed(first, { amountMinor: -450 }), second, third, fourth])],
    ['an impossible date', file([changed(first, { bookingDate: '2026-02-30' }), second, third, fourth])],
    ['a balance without observedAt', file(standardRows(), { balance: { amountMinor: '1', currency: 'EUR' } })],
    ['an invalid account key', file(standardRows(), { accountKey: ' ' })],
    ['a booking in another currency', file([row({ ...coffee, currency: 'USD' }, 1), second, third, fourth])],
    ['a balance in another currency', file(standardRows(), { balance: { ...balance, currency: 'USD' } })],
    ['an amount of 10^30', file([row({ ...coffee, amountMinor: 10n ** 30n }, 1), second, third, fourth])],
    ['an amount just above the 64-bit range', file([row({ ...coffee, amountMinor: 2n ** 63n }, 1), second, third, fourth])],
    ['an amount just below the 64-bit range', file([row({ ...coffee, amountMinor: -(2n ** 63n) - 1n }, 1), second, third, fourth])],
    ['a balance outside the 64-bit range', file(standardRows(), { balance: { ...balance, amountMinor: (2n ** 63n).toString() } })],
    ['a NUL character in a description', file([row({ ...coffee, description: 'Synthetic\u0000coffee' }, 1), second, third, fourth])],
    ['a NUL character in a bank reference', file([row({ ...coffee, bankReference: 'SYNTHETIC\u0000REF' }, 1), second, third, fourth])],
  ] as const)('refuses a file with %s and starts no run', async (_name, text) => {
    const store = new MemoryAccountStore(account);
    expect(await importBookings(store, text)).toEqual({ kind: 'refused', reason: 'importInvalid' });
    expect(store.data.runs).toEqual([]);
    expect(store.data.bookings.size).toBe(0);
  });
});
