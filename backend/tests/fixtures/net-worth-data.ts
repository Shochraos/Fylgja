import { expect } from 'bun:test';
import type { SQL } from 'bun';
import type { ManualAccountKind } from '../../src/manual-accounts/manual-account-kind';
import { type ApiServer, apiServerStart } from './api-server';
import { pinHeldTimes, type Reader, seedReader, signedIn } from './read-api-data';

export const netWorthNow = new Date('2026-02-10T09:00:00.000Z');
export const netWorthClock = (): Date => netWorthNow;
export const heldAt = '2026-02-01T06:00:00.000Z';

export interface Member {
  readonly userId: string;
  readonly cookie: string;
}

export interface BankItem {
  readonly loginId: string | null;
  readonly key: string;
  readonly kind?: string | null;
  readonly currency?: string;
  readonly bankCode?: string;
}

export interface BankRead {
  readonly from: string;
  readonly to: string;
  readonly closingMinor: bigint;
  readonly finishedAt: string;
  readonly currentMinor?: bigint;
}

export interface Holding {
  readonly quantity: string;
  readonly quantityKind?: 'units' | 'nominal';
  readonly valueMinor: bigint | null;
  readonly valueCurrency?: string;
  readonly acquisitionPrice: string | null;
  readonly acquisitionCurrency?: string;
}

export interface ManualSeed {
  readonly bankId: string | null;
  readonly displayName: string;
  readonly kind: ManualAccountKind;
  readonly currency?: string;
  readonly entries?: readonly (readonly [string, bigint, bigint?])[];
}

async function one(rows: Promise<{ id: string | number }[]>): Promise<string> {
  const [row] = await rows;
  if (row === undefined) throw new Error('no row');
  return String(row.id);
}

export async function member(server: ApiServer, username: string, displayName = username): Promise<Member> {
  const user = await server.app.users.create({ username, displayName, passwordHash: null, isAdmin: false }, apiServerStart);
  if (user === 'usernameTaken') throw new Error('taken');
  return { userId: user.id, cookie: await signedIn(server.app, user.id) };
}

export async function heldReader(server: ApiServer, username: string): Promise<Reader> {
  const reader = await seedReader(server.app, server.sql, username);
  await pinHeldTimes(server.sql, reader.held, heldAt);
  return reader;
}

export function seedLogin(sql: SQL, userId: string | null, key: string, bankCode = '50010517'): Promise<string> {
  return one(sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
    values (${key}, ${bankCode}, false, now(), ${userId}) returning id`);
}

export function seedBankAccount(sql: SQL, ownerId: string, item: BankItem): Promise<string> {
  return one(sql`
    with created as (
      insert into accounts (account_key, bank_code, iban, currency, kind, created_at, login_id)
      values (${item.key}, ${item.bankCode ?? '50010517'}, 'DE02500105170000000000', ${item.currency ?? 'EUR'}, ${item.kind ?? null},
        clock_timestamp(), ${item.loginId}) returning id
    ), granted as (
      insert into account_access (account_id, user_id, role) select id, ${ownerId}, 'owner' from created
    )
    select id from created`);
}

export function seedBankDepot(sql: SQL, ownerId: string, item: BankItem): Promise<string> {
  return one(sql`
    with created as (
      insert into depots (depot_key, bank_code, depot_number, created_at, login_id)
      values (${item.key}, ${item.bankCode ?? '50010517'}, '0000000045', clock_timestamp(), ${item.loginId}) returning id
    ), granted as (
      insert into depot_access (depot_id, user_id, role) select id, ${ownerId}, 'owner' from created
    )
    select id from created`);
}

export async function seedBankRead(sql: SQL, accountId: string, read: BankRead): Promise<string> {
  const runId = await one(sql`
    insert into sync_runs (account_id, started_at, finished_at, window_from, window_to, result, reason, added)
    values (${accountId}, ${read.finishedAt}, ${read.finishedAt}, ${read.from}, ${read.to}, 'complete', null, 0) returning id`);
  await sql`
    insert into closing_balances (account_id, sync_run_id, day, amount_minor, currency)
    values (${accountId}, ${runId}, ${read.to}, ${read.closingMinor.toString()}, 'EUR')`;
  if (read.currentMinor !== undefined)
    await sql`
      insert into balance_snapshots (account_id, kind, amount_minor, currency, observed_at, sync_run_id)
      values (${accountId}, 'booked', ${read.currentMinor.toString()}, 'EUR', ${read.finishedAt}, ${runId})`;
  return runId;
}

/** Stores `amounts` as the pending entries of the bank read `runId`, dated the day after the fixture's reads. */
export async function seedPending(sql: SQL, accountId: string, runId: string, amounts: readonly bigint[]): Promise<void> {
  for (const [index, amount] of amounts.entries())
    await sql`
      insert into pending_bookings (account_id, sync_run_id, position, booking_date, value_date, amount_minor, currency, description)
      values (${accountId}, ${runId}, ${index + 1}, '2026-02-09', null, ${amount.toString()}, 'EUR', 'pending')`;
}

export function seedDepotStatement(
  sql: SQL,
  depotId: string,
  statementDate: string,
  total: bigint | null,
  observedAt = `${statementDate}T18:00:00Z`,
  totalCurrency = 'EUR',
): Promise<string> {
  return one(sql`
    insert into depot_statements (depot_id, statement_date, observed_at, total_minor, total_currency, holding_count)
    values (${depotId}, ${statementDate}, ${observedAt}, ${total === null ? null : total.toString()},
      ${total === null ? null : totalCurrency}, 0) returning id`);
}

export async function seedDepotHoldings(sql: SQL, statementId: string, holdings: readonly Holding[]): Promise<void> {
  for (const [index, holding] of holdings.entries())
    await sql`
      insert into depot_holdings (statement_id, position, isin, quantity, quantity_kind, value_minor, value_currency,
        acquisition_price, acquisition_currency)
      values (${statementId}, ${index + 1}, 'DE0005190003', ${holding.quantity}, ${holding.quantityKind ?? 'units'},
        ${holding.valueMinor === null ? null : holding.valueMinor.toString()},
        ${holding.valueMinor === null ? null : (holding.valueCurrency ?? 'EUR')}, ${holding.acquisitionPrice},
        ${holding.acquisitionPrice === null ? null : (holding.acquisitionCurrency ?? 'EUR')})`;
}

export async function seedManualBank(server: ApiServer, userId: string, name: string, at = netWorthNow): Promise<string> {
  const created = await server.app.manualBanks.create(userId, name, at);
  if (!('id' in created)) throw new Error(created.reason);
  return created.id;
}

let createdTick = 0;

export async function seedManualAccount(server: ApiServer, userId: string, seed: ManualSeed): Promise<string> {
  createdTick += 1;
  const created = await server.app.manualAccounts.create(
    userId,
    { bankId: seed.bankId, displayName: seed.displayName, kind: seed.kind, currency: seed.currency ?? 'EUR' },
    new Date(netWorthNow.getTime() + createdTick),
  );
  if (!('id' in created)) throw new Error(created.reason);
  for (const [day, amountMinor, paidInMinor] of seed.entries ?? [])
    expect(
      await server.app.manualEntries.put(userId, created.id, { day, amountMinor, paidInMinor: paidInMinor ?? null }, netWorthNow),
    ).toBe('done');
  return created.id;
}

export async function okJson<T>(server: ApiServer, path: string, cookie: string): Promise<T> {
  const response = await server.get(path, cookie);
  const text = await response.text();
  expect(`${path} ${response.status}`).toBe(`${path} 200`);
  return JSON.parse(text) as T;
}

export async function expectRefusal(server: ApiServer, path: string, cookie: string, status: number, reason: string): Promise<void> {
  const response = await server.get(path, cookie);
  expect(`${path} ${response.status} ${await response.text()}`).toBe(`${path} ${status} {"error":"${reason}"}`);
}

export function sortedIds(...ids: readonly string[]): string[] {
  return [...ids].sort();
}
