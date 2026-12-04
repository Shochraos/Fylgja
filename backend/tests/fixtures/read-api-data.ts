import { expect } from 'bun:test';
import type { SQL } from 'bun';
import { newSessionToken } from '../../src/auth/session-token';
import { stateDigest } from '../../src/banking/state-values';
import type { AppContext } from '../../src/http/app-context';
import { type ApiServer, apiServerStart } from './api-server';
import { type HeldData, seedHeldData } from './held-data';

export const forbiddenKeys = [
  'matchKey',
  'textDigest',
  'referenceDigest',
  'occurrence',
  'firstSeenRun',
  'lastSeenRun',
  'syncRunId',
  'match_key',
  'text_digest',
  'reference_digest',
  'first_seen_run',
  'last_seen_run',
  'sync_run_id',
];

export interface Reader {
  readonly userId: string;
  readonly cookie: string;
  readonly held: HeldData;
}

export interface SeededBooking {
  readonly bookingDate: string;
  readonly amountMinor: bigint;
}

async function one(rows: Promise<{ id: string | number }[]>): Promise<string> {
  const [row] = await rows;
  if (row === undefined) throw new Error('no row');
  return String(row.id);
}

export async function signedIn(app: AppContext, userId: string): Promise<string> {
  const { token, hash } = newSessionToken();
  await app.sessions.create(userId, hash, apiServerStart);
  return `ft_session=${token}`;
}

export async function seedReader(app: AppContext, sql: SQL, username: string): Promise<Reader> {
  const user = await app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, apiServerStart);
  if (user === 'usernameTaken') throw new Error('taken');
  const userId = user.id;
  const held = await seedHeldData(sql, userId, `${username}-login`);
  return { userId, cookie: await signedIn(app, userId), held };
}

export function seedAccount(sql: SQL, reader: Reader, key: string): Promise<string> {
  return one(sql`
    with created as (
      insert into accounts (account_key, bank_code, iban, currency, created_at, login_id)
      values (${key}, '50010517', 'DE89370400440532013000', 'EUR', now() + interval '1 second', ${reader.held.loginId}) returning id
    ), granted as (
      insert into account_access (account_id, user_id, role) select id, ${reader.userId}, 'owner' from created
    )
    select id from created`);
}

export function seedDepot(sql: SQL, reader: Reader, key: string): Promise<string> {
  return one(sql`
    with created as (
      insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
      values (${key}, '50010517', '0000000099', now() + interval '1 second', ${reader.held.loginId}) returning id
    ), granted as (
      insert into depot_access (depot_id, user_id, role) select id, ${reader.userId}, 'owner' from created
    )
    select id from created`);
}

export function seedRun(
  sql: SQL,
  accountId: string,
  startedAt = '2026-02-01T10:00:00Z',
  result: string | null = 'complete',
): Promise<string> {
  return one(sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
    values (${accountId}, ${startedAt}, ${result === null ? null : startedAt}, '2026-01-01', '2026-01-31', ${result}, null, 2)
    returning id`);
}

export function bookingId(accountId: string, index: number): string {
  return stateDigest(['read-api-booking', accountId, index]);
}

export async function seedBookings(sql: SQL, accountId: string, rows: readonly SeededBooking[]): Promise<readonly string[]> {
  const runId = await seedRun(sql, accountId);
  const ids: string[] = [];
  for (const [index, { bookingDate, amountMinor }] of rows.entries()) {
    const id = bookingId(accountId, index);
    ids.push(id);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, match_key,
        occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${id}, ${accountId}, ${bookingDate}, ${bookingDate}, ${amountMinor.toString()}, 'EUR', 'booked', ${`text ${index}`},
        ${stateDigest(['match', index])}, 1, ${stateDigest(['text', index])}, ${stateDigest(['reference', index])}, ${runId}, ${runId}, now())`;
  }
  return ids;
}

export function seedStatement(
  sql: SQL,
  depotId: string,
  statementDate: string,
  total: bigint | null,
  observedAt = `${statementDate}T18:00:00Z`,
): Promise<string> {
  return one(sql`
    insert into depot_statements (depot_id, statement_date, observed_at, total_minor, total_currency, holding_count)
    values (${depotId}, ${statementDate}, ${observedAt}, ${total === null ? null : total.toString()}, ${total === null ? null : 'EUR'}, 0)
    returning id`);
}

export async function expectOk(server: ApiServer, path: string, reader: Reader): Promise<string> {
  const response = await server.get(path, reader.cookie);
  const text = await response.text();
  expect(`${path} ${response.status}`).toBe(`${path} 200`);
  return text;
}

export async function body(server: ApiServer, path: string, reader: Reader): Promise<unknown> {
  return JSON.parse(await expectOk(server, path, reader));
}

export async function expectFailure(server: ApiServer, path: string, reader: Reader, status: number, reason: string): Promise<void> {
  const response = await server.get(path, reader.cookie);
  expect(`${path} ${response.status} ${await response.text()}`).toBe(`${path} ${status} {"error":"${reason}"}`);
}
