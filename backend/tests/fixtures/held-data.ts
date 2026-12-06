import type { SQL } from 'bun';
import { stateDigest } from '../../src/banking/state-values';

export const heldTables = [
  'bank_logins',
  'accounts',
  'sync_runs',
  'bookings',
  'pending_bookings',
  'balance_snapshots',
  'closing_balances',
  'sync_state',
  'account_access',
  'depots',
  'depot_access',
  'depot_statements',
  'depot_holdings',
] as const;

export type RowCounts = Record<(typeof heldTables)[number], number>;

export function eachTable(count: number, overrides: Partial<RowCounts> = {}): RowCounts {
  return { ...(Object.fromEntries(heldTables.map((table) => [table, count])) as RowCounts), ...overrides };
}

export interface HeldData {
  readonly loginId: string;
  readonly loginKey: string;
  readonly accountId: string;
  readonly accountKey: string;
  readonly depotId: string;
}

async function one(rows: Promise<{ id: string }[]>): Promise<string> {
  const [row] = await rows;
  if (row === undefined) throw new Error('no row');
  return String(row.id);
}

export async function rowCounts(sql: SQL): Promise<RowCounts> {
  const counts: Partial<RowCounts> = {};
  for (const table of heldTables) {
    const [row]: { n: number }[] = await sql.unsafe(`select count(*)::int as n from ${table}`);
    counts[table] = row?.n ?? -1;
  }
  return counts as RowCounts;
}

export function seedBareUser(sql: SQL, username: string): Promise<string> {
  return one(sql`
    insert into users (username, display_name, password_hash, created_at, updated_at)
    values (${username}, ${username}, null, now(), now()) returning id`);
}

async function seedAccountRows(sql: SQL, accountId: string): Promise<void> {
  const runId = await one(sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, added)
    values (${accountId}, now(), now(), '2026-01-01', '2026-01-31', 'complete', 1) returning id`);
  const matchKey = stateDigest(['booking', accountId]);
  await sql`
    insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
      occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
    values (${stateDigest(['booking-id', accountId])}, ${accountId}, '2026-01-05', '2026-01-05', -1234, 'EUR', 'booked', 'text',
      ${matchKey}, 1, ${stateDigest(['text'])}, null, ${runId}, ${runId}, now())`;
  await sql`
    insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
    values (${accountId}, ${runId}, 1, '2026-01-30', null, -500, 'EUR', 'pending')`;
  await sql`
    insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
    values (${accountId}, 'booked', 100000, 'EUR', '2026-01-31T12:00:00Z', ${runId})`;
  await sql`
    insert into closing_balances (account_id, sync_run_id, day, amount_minor, currency)
    values (${accountId}, ${runId}, '2026-01-31', 99500, 'EUR')`;
  await sql`
    insert into sync_state (account_id, window_from, window_to, through, updated_at)
    values (${accountId}, '2026-01-01', '2026-01-31', '2026-01-31', now())`;
}

async function seedDepotRows(sql: SQL, depotId: string): Promise<void> {
  const statementId = await one(sql`
    insert into depot_statements (depot_id, statement_date, observed_at, total_minor, total_currency, holding_count)
    values (${depotId}, '2026-01-31', now(), 500000, 'EUR', 1) returning id`);
  await sql`
    insert into depot_holdings (statement_id, position, isin, quantity, quantity_kind)
    values (${statementId}, 1, 'DE0005190003', '10', 'units')`;
}

export async function seedHeldData(sql: SQL, userId: string, loginKey: string): Promise<HeldData> {
  const loginId = await one(sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
    values (${loginKey}, '50010517', false, now(), ${userId}) returning id`);
  const accountKey = `account-${loginKey}`;
  const accountId = await one(sql`
    insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
    values (${accountKey}, '50010517', 'DE02500105170000000000', 'EUR', now(), ${loginId}) returning id`);
  const depotId = await one(sql`
    insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
    values (${`depot-${loginKey}`}, '50010517', '0000000045', now(), ${loginId}) returning id`);
  await sql`insert into account_access (account_id, user_id, role) values (${accountId}, ${userId}, 'owner')`;
  await sql`insert into depot_access (depot_id, user_id, role) values (${depotId}, ${userId}, 'owner')`;
  await seedAccountRows(sql, accountId);
  await seedDepotRows(sql, depotId);
  return { loginId, loginKey, accountId, accountKey, depotId };
}

export async function withHeldLock(sql: SQL, key: string, run: () => Promise<void>): Promise<void> {
  const connection = await sql.reserve();
  try {
    await connection`select pg_advisory_lock(hashtextextended(${key}, 0))`;
    try {
      await run();
    } finally {
      await connection`select pg_advisory_unlock(hashtextextended(${key}, 0))`;
    }
  } finally {
    connection.release();
  }
}
