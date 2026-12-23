import { expect } from 'bun:test';
import type { SQL } from 'bun';
import type { ZodType } from 'zod';
import { newSessionToken } from '../../src/auth/session-token';
import { stateDigest } from '../../src/banking/state-values';
import { daysResponse, forecastResponse, upcomingResponse } from '../../src/http/forecast-schemas';
import type { ApiServer } from './api-server';
import { type Member, okJson } from './net-worth-data';

/** The day most forecast tests see as today, and the last day their accounts were read. */
export const forecastNow = new Date('2026-12-17T10:00:00.000Z');
export const through = '2026-12-16';

export interface Booked {
  readonly day: string;
  readonly amountMinor: bigint;
  readonly name: string | null;
  readonly transfer?: boolean;
  /** EUR when left out. */
  readonly currency?: string;
}

export interface EntryJson {
  readonly day: string;
  readonly kind: string;
  readonly name: string;
  readonly amountMinor: string;
  readonly accountId: string | null;
  readonly sourceId: string;
}

export interface MonthJson {
  readonly month: string;
  readonly current: boolean;
  readonly changeMinor: string;
  readonly investmentGrowthMinor: string;
  readonly cashStartMinor: string;
  readonly cashEndMinor: string;
  readonly cashByDayMinor: readonly string[];
  readonly cashLow: { readonly day: string; readonly amountMinor: string };
}

export interface CashJson {
  readonly method: string;
  readonly reason?: string;
  readonly until?: string;
  readonly [key: string]: unknown;
}

export interface ForecastJson {
  readonly status: string;
  readonly start: { readonly netWorthMinor: string; readonly cashMinor: string; readonly investmentsMinor: string };
  readonly cash: CashJson;
  readonly firstMonth: string;
  readonly months: readonly MonthJson[];
  readonly recurring: readonly {
    readonly id: string;
    readonly accountId: string;
    readonly kind: string;
    readonly name: string;
    readonly amountMinor: string;
    readonly dayOfMonth: number;
    readonly cash: boolean;
    readonly choice: string | null;
  }[];
  readonly [key: string]: unknown;
}

export interface DayJson {
  readonly day: string;
  readonly booked: boolean;
  readonly cashMinor: string | null;
  readonly range: { readonly lowMinor: string; readonly highMinor: string } | null;
  readonly entries: readonly EntryJson[];
}

export interface DaysJson {
  readonly status: string;
  readonly cash: CashJson;
  readonly startMinor: string | null;
  readonly days: readonly DayJson[];
  readonly lowest: { readonly day: string; readonly amountMinor: string } | null;
  readonly [key: string]: unknown;
}

export interface UpcomingJson {
  readonly status: string;
  readonly entries: readonly EntryJson[];
  readonly nextIncome: EntryJson | null;
  readonly [key: string]: unknown;
}

export async function person(server: ApiServer, username: string, at = forecastNow): Promise<Member> {
  const user = await server.app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, at);
  if (user === 'usernameTaken') throw new Error('taken');
  const { token, hash } = newSessionToken();
  await server.app.sessions.create(user.id, hash, at);
  return { userId: user.id, cookie: `fylgja_session=${token}` };
}

/** A complete bank read from `from` through `upTo` (by default yesterday), with the current balance and the sync state's `through`. */
export async function seedCovered(sql: SQL, accountId: string, from: string, currentMinor: bigint, upTo = through): Promise<void> {
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
    values (${accountId}, '2026-12-16T18:00:00Z', '2026-12-16T18:00:00Z', ${from}, ${upTo}, 'complete', null, 0) returning id`;
  await sql`
    insert into closing_balances (account_id, sync_run_id, day, amount_minor, currency)
    values (${accountId}, ${run?.id}, ${upTo}, ${currentMinor.toString()}, 'EUR')`;
  await sql`
    insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
    values (${accountId}, 'booked', ${currentMinor.toString()}, 'EUR', '2026-12-16T18:00:00Z', ${run?.id})`;
  await sql`
    insert into sync_state (account_id, window_from, window_to, through, updated_at)
    values (${accountId}, ${from}, ${upTo}, ${upTo}, now())`;
}

export function monthly(months: readonly string[], day: number, amountMinor: bigint, name: string, transfer = false): Booked[] {
  return months.map((month) => ({ day: `${month}-${String(day).padStart(2, '0')}`, amountMinor, name, transfer }));
}

export async function seedBooked(server: ApiServer, userId: string, accountId: string, rows: readonly Booked[]): Promise<void> {
  const { sql } = server;
  const [run]: { id: string }[] = await sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
    values (${accountId}, '2026-12-16T18:00:00Z', '2026-12-16T18:00:00Z', ${through}, ${through}, 'complete', null, 0) returning id`;
  const transfers: string[] = [];
  for (const [index, row] of rows.entries()) {
    const id = stateDigest(['forecast-booking', accountId, index]);
    if (row.transfer) transfers.push(id);
    await sql`
      insert into bookings (id, account_id, booking_date, value_date, amount_minor, currency, entry_status, description, counterparty,
        match_key, occurrence, text_digest, reference_digest, first_seen_run, last_seen_run, first_seen_at)
      values (${id}, ${accountId}, ${row.day}, ${row.day}, ${row.amountMinor.toString()}, ${row.currency ?? 'EUR'}, 'booked', ${`Booking ${index}`},
        ${row.name}, ${stateDigest(['match', accountId, index])}, 1, ${stateDigest(['text', index])}, null, ${run?.id}, ${run?.id}, now())`;
  }
  if (transfers.length === 0) return;
  const transfer = (await server.app.categories.list(userId)).find((category) => category.builtIn === 'transfer');
  if (transfer === undefined) throw new Error('no Transfer');
  expect(await server.app.categories.assign(userId, transfers, transfer.id)).toBe('done');
}

export async function answer<T>(server: ApiServer, path: string, cookie: string, schema: ZodType): Promise<T> {
  const json = await okJson<T>(server, path, cookie);
  expect(schema.safeParse(json).success).toBe(true);
  return json;
}

export function forecastOf(server: ApiServer, cookie: string, query = ''): Promise<ForecastJson> {
  return answer(server, `/api/forecast${query}`, cookie, forecastResponse);
}

export function daysOf(server: ApiServer, cookie: string, query = ''): Promise<DaysJson> {
  return answer(server, `/api/forecast/days${query}`, cookie, daysResponse);
}

export function upcomingOf(server: ApiServer, cookie: string, query = ''): Promise<UpcomingJson> {
  return answer(server, `/api/forecast/upcoming${query}`, cookie, upcomingResponse);
}
