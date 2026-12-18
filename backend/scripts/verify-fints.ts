import { SQL } from 'bun';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import { fakeExtraAccounts, fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../src/banking/fints/fake-ing-bank';
import { createIngConnection } from '../src/banking/fints/ing-connection';
import { createIngReader, ingBankCode, ingCurrency } from '../src/banking/fints/ing-reader';
import { type AccountOutcome, type LoginSyncResult, syncLogin } from '../src/banking/login-sync';
import type { SyncedBooking, SyncResult } from '../src/banking/sync';
import { syncAccount } from '../src/banking/sync';
import { serverMessages } from '../src/http/server-messages';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { clearDatabaseClientEnvironment } from '../src/storage/database-client-environment';
import { type DatabaseSettings, readDatabaseSettings } from '../src/storage/database-settings';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { sqlOptions } from '../src/storage/sql-options';
import { apiSyncCheck } from './support/api-check';
import { depotHoldingsCheck } from './support/depot-check';
import { startEphemeralPostgres, withScratchDatabase } from './support/ephemeral-postgres';

type Complete = Extract<SyncResult, { kind: 'complete' }>;
export const checkOrder = [
  'initial',
  'delivery',
  'overlap',
  'replay',
  'stored',
  'closing',
  'empty',
  'challenge',
  'interrupted',
  'malformed',
  'rejected',
  'several',
  'pending',
  'depot',
  'api',
] as const;
export type CheckSlot = (typeof checkOrder)[number];
type Checks = Map<CheckSlot, [string, boolean]>;

const checkNames: Readonly<Record<CheckSlot, string>> = {
  initial: 'Both initial purchases retained',
  delivery: 'delivery',
  overlap: 'Overlapping read adds one booking',
  replay: 'Replaying the same period adds none',
  stored: 'Delivered bookings stored once by ID',
  closing: 'Closing balance stored with each complete read',
  empty: 'Confirmed empty period',
  challenge: 'challenge',
  interrupted: 'interrupted',
  malformed: 'malformed',
  rejected: 'rejected login',
  several: 'Several accounts read with one login',
  pending: 'Pending entries stored and replaced',
  depot: 'Depot holdings stored',
  api: 'Bank login synced through the API',
};
interface StoredRow {
  readonly id: string;
  readonly date: string;
  readonly value: string;
  readonly amount: string;
  readonly currency: string;
  readonly description: string | null;
  readonly reference: string | null;
  readonly counterparty: string | null;
}

const storeAccount = ({ accountKey, iban }: { readonly accountKey: string; readonly iban: string }) => ({
  accountKey,
  bankCode: ingBankCode,
  iban,
  currency: ingCurrency,
});
const account = storeAccount(fakeIng);
const severalAccounts = [{ accountKey: fakeIng.accountKey, iban: fakeIng.iban }, fakeExtraAccounts.listed, fakeExtraAccounts.discovered];
const rejectBookings = `
  create function verify_reject_bookings() returns trigger language plpgsql as $$
  begin raise exception 'synthetic storage failure'; end $$;
  create trigger verify_reject_bookings before insert or update on bookings
    for each row execute function verify_reject_bookings();`;
const acceptBookings = 'drop trigger verify_reject_bookings on bookings; drop function verify_reject_bookings();';
const fixtureClosing = { initial: '7532', repeat: '7533', empty: '10000' } as const;

function fixtureReader(scenario: IngScenario) {
  return createIngReader(fakeIng, fakeIngBank(scenario).exchange, fakeNow);
}

function describeOutcome(result: AccountOutcome['result']): string {
  return 'reason' in result && result.reason ? `${result.kind} (${result.reason})` : result.kind;
}

function completeCheck(label: string, result: SyncResult, passed: boolean): [string, boolean] {
  return result.kind === 'complete' ? [label, passed] : [`${label}: ${describeOutcome(result)}`, false];
}

function bookingMap(result: SyncResult): Map<string, SyncedBooking> {
  return new Map(result.kind === 'complete' ? result.bookings.map((booking) => [booking.id, booking]) : []);
}

async function storedState(sql: SQL): Promise<string> {
  const state = await sql`select l.auth_halted, encode(l.session_ciphertext, 'hex') as session,
    s.window_from::text, s.window_to::text, s.through::text
    from sync_state s join accounts a on a.id = s.account_id join bank_logins l on l.id = a.login_id`;
  const rows = await sql`select id, booking_date::text, value_date::text, amount_minor::text, currency, description,
    bank_reference, counterparty, match_key, occurrence, text_digest, reference_digest, last_seen_run::text from bookings order by id`;
  const snapshots = await sql`select count(*)::int as count from balance_snapshots`;
  const closings = await sql`select id::text, sync_run_id::text, day::text, amount_minor::text, currency from closing_balances order by id`;
  return JSON.stringify({ state, rows, snapshots, closings });
}

async function closingStored(sql: SQL, scenario: keyof typeof fixtureClosing): Promise<boolean> {
  const rows: { day: string; amount: string; currency: string; runs: number; closings: number }[] = await sql`
    select c.day::text as day, c.amount_minor::text as amount, c.currency,
      (select count(*)::int from sync_runs where result = 'complete') as runs,
      (select count(*)::int from closing_balances) as closings
    from closing_balances c join accounts a on a.id = c.account_id
    where a.account_key = ${account.accountKey} order by c.id desc limit 1`;
  const [row] = rows;
  return row?.day === fakeWindow.to && row.amount === fixtureClosing[scenario] && row.currency === ingCurrency && row.runs === row.closings;
}

async function storedBookings(sql: SQL): Promise<Map<string, SyncedBooking>> {
  const rows: StoredRow[] = await sql`select id, booking_date::text as date, value_date::text as value,
    amount_minor::text as amount, currency, description, bank_reference as reference, counterparty from bookings`;
  return new Map(
    rows.map((row): [string, SyncedBooking] => [
      row.id,
      {
        bookingDate: row.date,
        valueDate: row.value,
        amountMinor: BigInt(row.amount),
        currency: row.currency,
        entryStatus: 'booked',
        ...(row.reference === null ? {} : { bankReference: row.reference }),
        ...(row.description === null ? {} : { description: row.description }),
        ...(row.counterparty === null ? {} : { counterparty: row.counterparty }),
        id: row.id,
      },
    ]),
  );
}

function sameBookings(a: Map<string, SyncedBooking>, b: Map<string, SyncedBooking>): boolean {
  return a.size === b.size && [...a].every(([id, booking]) => Bun.deepEquals({ ...b.get(id) }, { ...booking }));
}

function overlapHeld(initial: Complete, repeat: SyncResult): boolean {
  const before = bookingMap(initial);
  const after = bookingMap(repeat);
  if (repeat.kind !== 'complete') return false;
  const refund = repeat.newBookings[0];
  return (
    repeat.added === 1 &&
    repeat.bookings.length === 3 &&
    repeat.newBookings.length === 1 &&
    refund?.amountMinor === 1n &&
    !before.has(refund.id) &&
    after.size === 3 &&
    Bun.deepEquals(after.get(refund.id), refund) &&
    [...before].every(([id, purchase]) => Bun.deepEquals(after.get(id), purchase))
  );
}

function initialHeld(initial: Complete): boolean {
  return (
    initial.added === 2 &&
    initial.bookings.length === 2 &&
    initial.bookings.every((booking) => booking.amountMinor === -1234n) &&
    bookingMap(initial).size === 2 &&
    Bun.deepEquals(initial.newBookings, initial.bookings)
  );
}

async function rejectedRead(store: PostgresAccountStore, sql: SQL): Promise<[string, boolean]> {
  const before = await storedState(sql);
  await sql.unsafe(rejectBookings);
  let undelivered: SyncResult;
  try {
    undelivered = await syncAccount(store, fakeWindow, fixtureReader('repeat'));
  } finally {
    await sql.unsafe(acceptBookings);
  }
  const held = undelivered.kind === 'deliveryFailed' && undelivered.reason === 'deliveryFailed' && (await storedState(sql)) === before;
  return [`delivery: ${describeOutcome(undelivered)}, checkpoint and bookings unchanged`, held];
}

async function verifyOverlap(store: PostgresAccountStore, sql: SQL, checks: Checks): Promise<Complete | undefined> {
  const initial = await syncAccount(store, fakeWindow, fixtureReader('initial'));
  if (initial.kind !== 'complete') {
    checks.set('initial', [`${checkNames.initial}: ${describeOutcome(initial)}`, false]);
    return undefined;
  }
  checks.set('initial', [checkNames.initial, initialHeld(initial)]);
  const closings = [await closingStored(sql, 'initial')];
  checks.set('delivery', await rejectedRead(store, sql));
  const repeat = await syncAccount(store, fakeWindow, fixtureReader('repeat'));
  closings.push(await closingStored(sql, 'repeat'));
  const replay = await syncAccount(store, fakeWindow, fixtureReader('repeat'));
  closings.push(await closingStored(sql, 'repeat'));
  checks.set('closing', [checkNames.closing, closings.every(Boolean)]);
  const replayHeld =
    replay.kind === 'complete' &&
    replay.added === 0 &&
    replay.bookings.length === 3 &&
    replay.newBookings.length === 0 &&
    Bun.deepEquals(bookingMap(replay), bookingMap(repeat));
  checks.set('overlap', completeCheck(checkNames.overlap, repeat, overlapHeld(initial, repeat)));
  checks.set('replay', completeCheck(checkNames.replay, replay, replayHeld));
  checks.set('stored', [checkNames.stored, bookingMap(repeat).size === 3 && sameBookings(await storedBookings(sql), bookingMap(repeat))]);
  return repeat.kind === 'complete' ? repeat : undefined;
}

async function verifyStops(store: PostgresAccountStore, sql: SQL, checks: Checks): Promise<void> {
  const checkpoint = await storedState(sql);
  for (const [scenario, expected, reason] of [
    ['challenge', 'actionRequired', 'approvalRequired'],
    ['interrupted', 'incomplete', 'transportFailed'],
    ['malformed', 'incomplete', 'statementUnreadable'],
  ] as const) {
    const result = await syncAccount(store, fakeWindow, fixtureReader(scenario));
    checks.set(scenario, [
      `${scenario}: ${describeOutcome(result)}, checkpoint unchanged`,
      result.kind === expected && result.reason === reason && (await storedState(sql)) === checkpoint,
    ]);
  }
  const rejected = await syncAccount(store, fakeWindow, fixtureReader('init-rejected'));
  const next = fixtureReader('repeat');
  let attempted = false;
  const halted = await syncAccount(store, fakeWindow, (window, session) => {
    attempted = true;
    return next(window, session);
  });
  checks.set('rejected', [
    `rejected login: ${describeOutcome(rejected)}, blocks the next read`,
    rejected.kind === 'authHalted' &&
      rejected.reason === 'initializationRefused' &&
      halted.kind === 'authHalted' &&
      !('reason' in halted) &&
      !attempted,
  ]);
}

async function emptyRead(store: PostgresAccountStore, sql: SQL): Promise<[string, boolean]> {
  const empty = await syncAccount(store, fakeWindow, fixtureReader('empty'));
  const held = empty.kind === 'complete' && empty.bookings.length === 0 && (await closingStored(sql, 'empty'));
  return completeCheck(checkNames.empty, empty, held);
}

async function withStore<R>(
  database: DatabaseSettings,
  key: CryptoKey,
  run: (store: PostgresAccountStore, sql: SQL) => Promise<R>,
  open: (db: ReturnType<typeof openDatabase>) => PostgresAccountStore = (db) => new PostgresAccountStore(db, key, account),
): Promise<R> {
  const db = openDatabase(database);
  const sql = new SQL(sqlOptions(database));
  try {
    return await run(open(db), sql);
  } finally {
    await sql.close();
    await closeDatabase(db);
  }
}

function severalOutcome(result: LoginSyncResult): string | undefined {
  if (result.kind !== 'synced') return 'reason' in result ? `${result.kind} (${result.reason})` : result.kind;
  const failed = result.accounts.find(({ result: outcome }) => outcome.kind !== 'complete');
  return failed ? describeOutcome(failed.result) : undefined;
}

async function severalStored(sql: SQL): Promise<boolean> {
  const [state]: { total: number; through: number }[] =
    await sql`select count(*)::int as total, count(*) filter (where through = ${fakeWindow.to})::int as through from sync_state`;
  const logins: { halted: boolean; session: boolean }[] =
    await sql`select auth_halted as halted, session_ciphertext is not null as session from bank_logins`;
  const [login] = logins;
  return state?.total === 3 && state.through === 3 && logins.length === 1 && login?.session === true && !login.halted;
}

async function severalRead(store: PostgresAccountStore, sql: SQL): Promise<[string, boolean]> {
  const bank = fakeIngBank('several-accounts');
  const profile = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: severalAccounts };
  const connection = createIngConnection(profile, bank.exchange, fakeNow);
  const keys = severalAccounts.map(({ accountKey }) => accountKey);
  const reads = keys.map((accountKey) => ({ accountKey, from: fakeWindow.from, to: fakeWindow.to }));
  const result = await syncLogin(store, ingBankCode, reads, connection);
  const failure = severalOutcome(result);
  if (failure !== undefined) return [`${checkNames.several}: ${failure}`, false];
  const once = (segment: string) => bank.seen.filter((request) => request === segment).length === 1;
  const outcomeKeys = result.kind === 'synced' ? result.accounts.map(({ accountKey }) => accountKey) : [];
  const completed = outcomeKeys.length === keys.length && outcomeKeys.every((accountKey, index) => accountKey === keys[index]);
  return [checkNames.several, completed && once('HKSYN') && once('HKSPA') && (await severalStored(sql))];
}

async function pendingState(sql: SQL): Promise<string> {
  const rows = await sql`select id::text, account_id::text, sync_run_id::text, position, booking_date::text, value_date::text,
    amount_minor::text, currency, description, bank_reference from pending_bookings order by id`;
  return `${await storedState(sql)}${JSON.stringify(rows)}`;
}

async function pendingCount(sql: SQL): Promise<number> {
  const [row]: { count: number }[] = await sql`select count(*)::int as count from pending_bookings`;
  return row?.count ?? -1;
}

async function pendingRead(store: PostgresAccountStore, sql: SQL): Promise<[string, boolean]> {
  const first = await syncAccount(store, fakeWindow, fixtureReader('initial'));
  if (first.kind !== 'complete') return [`${checkNames.pending}: ${describeOutcome(first)}`, false];
  const stored = await pendingCount(sql);
  const before = await pendingState(sql);
  const incomplete = await syncAccount(store, fakeWindow, fixtureReader('pending-sum'));
  const unchanged = (await pendingState(sql)) === before;
  const cleared = await syncAccount(store, fakeWindow, fixtureReader('no-pending'));
  if (cleared.kind !== 'complete') return [`${checkNames.pending}: no-pending: ${describeOutcome(cleared)}`, false];
  const remaining = await pendingCount(sql);
  const held =
    first.pending.length === 1 &&
    first.bookings.length === 2 &&
    stored === 1 &&
    incomplete.kind === 'incomplete' &&
    incomplete.reason === 'pendingIncomplete' &&
    unchanged &&
    cleared.pending.length === 0 &&
    remaining === 0;
  const incompleteLine = `pending-sum: ${describeOutcome(incomplete)}, bookings, checkpoint and pending entries unchanged`;
  return [`${checkNames.pending}: ${stored} stored; ${incompleteLine}; no-pending: ${remaining} stored`, held];
}

export function reportLines(checks: ReadonlyMap<CheckSlot, readonly [string, boolean]>, repeat?: Complete): string[] {
  const lines = ['Synthetic FinTS verification (no bank connection)'];
  if (repeat) {
    lines.push('Booking date | Value date | Signed minor units | Currency');
    for (const row of repeat.bookings) lines.push(`${row.bookingDate} | ${row.valueDate} | ${row.amountMinor} | ${row.currency}`);
    lines.push(`Booked balance: ${repeat.balance.amountMinor} minor units (${repeat.balance.currency})`);
  }
  for (const slot of checkOrder) {
    const [label, passed] = checks.get(slot) ?? [`${checkNames[slot]}: not run`, false];
    lines.push(`${passed ? 'PASS' : 'FAIL'}  ${label}`);
  }
  return lines;
}

async function verify(server: DatabaseSettings): Promise<boolean> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const checks: Checks = new Map();
  const repeat = await withScratchDatabase(server, (database) =>
    withStore(database, key, async (store, sql) => {
      const result = await verifyOverlap(store, sql, checks);
      if (result) await verifyStops(store, sql, checks);
      return result;
    }),
  );
  checks.set('empty', await withScratchDatabase(server, (database) => withStore(database, key, emptyRead)));
  const several = await withScratchDatabase(server, (database) =>
    withStore(
      database,
      key,
      severalRead,
      (db) => new PostgresAccountStore(db, key, severalAccounts.map(storeAccount), { loginKey: ingBankCode, bankCode: ingBankCode }),
    ),
  );
  checks.set('several', several);
  checks.set('pending', await withScratchDatabase(server, (database) => withStore(database, key, pendingRead)));
  checks.set('depot', await withScratchDatabase(server, (database) => depotHoldingsCheck(database, key, checkNames.depot)));
  checks.set('api', await withScratchDatabase(server, (database) => apiSyncCheck(database, key, checkNames.api)));
  for (const line of reportLines(checks, repeat)) console.log(line);
  return checkOrder.every((slot) => checks.get(slot)?.[1] === true);
}

async function main(args: string[]): Promise<number> {
  clearDatabaseClientEnvironment();
  if (args.length > 1 || (args.length === 1 && args[0] !== '--mode=synthetic')) {
    console.error('Usage: bun run verify:fints [--mode=synthetic]. Live access is not enabled.');
    return 2;
  }
  const configured = process.env.DATABASE_PASSWORD ? readDatabaseSettings(process.env) : undefined;
  if (typeof configured === 'string') {
    console.error(serverMessages[configured]);
    return 2;
  }
  if (configured !== undefined) return (await verify(configured)) ? 0 : 1;
  const cluster = startEphemeralPostgres();
  try {
    return (await verify(cluster.database)) ? 0 : 1;
  } finally {
    cluster.stop();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch {
    console.error('Synthetic verification failed. No banking diagnostics were printed.');
    process.exitCode = 1;
  }
}
