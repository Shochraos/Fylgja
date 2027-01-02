import type { SQL } from 'bun';
import type { AccessRole } from '../../src/access/item-access';
import type { ShareKind } from '../../src/access/share-rules';
import type { Database } from '../../src/storage/database';
import { PostgresCategories } from '../../src/storage/postgres-categories';
import { PostgresManualAccounts } from '../../src/storage/postgres-manual-accounts';
import { PostgresShares, type ShareRecord } from '../../src/storage/postgres-shares';
import { type ApiServer, withServer } from './api-server';
import { seedBareUser } from './held-data';
import { type Reader, seedBookings, seedReader } from './read-api-data';
import type { RaceDatabase } from './user-lock-race';

export const shareKinds: readonly ShareKind[] = ['account', 'depot', 'manualAccount'];
export const ownedAt = new Date('2026-12-01T08:00:00.000Z');
export const grantedAt = new Date('2026-12-05T09:00:00.000Z');
export const heldIban = 'DE02500105170000000000';

const accessTables: Readonly<Record<ShareKind, { readonly table: string; readonly item: string }>> = {
  account: { table: 'account_access', item: 'account_id' },
  depot: { table: 'depot_access', item: 'depot_id' },
  manualAccount: { table: 'manual_account_access', item: 'account_id' },
};

const shareBases: Readonly<Record<ShareKind, string>> = {
  account: '/api/accounts',
  depot: '/api/depots',
  manualAccount: '/api/manual-accounts',
};

export function sharesPath(kind: ShareKind, itemId: string): string {
  return `${shareBases[kind]}/${itemId}/shares`;
}

export interface ShareFixture {
  readonly server: ApiServer;
  readonly sql: SQL;
  readonly db: Database;
  readonly race: RaceDatabase;
  readonly shares: PostgresShares;
  readonly alice: Reader;
  readonly bob: Reader;
  readonly carol: string;
  readonly items: Readonly<Record<ShareKind, string>>;
}

export interface AccessRow {
  readonly user_id: string;
  readonly role: AccessRole;
  readonly granted_by: string | null;
  readonly granted_at: Date;
}

export function withShares(run: (fixture: ShareFixture) => Promise<void>): Promise<void> {
  return withServer(async (server) => {
    const { sql } = server;
    const db = server.app.db;
    const alice = await seedReader(server.app, sql, 'alice');
    const bob = await seedReader(server.app, sql, 'bob');
    const carol = await seedBareUser(sql, 'carol');
    const manual = await new PostgresManualAccounts(db).create(
      alice.userId,
      { bankId: null, displayName: 'Cash', kind: 'cash', currency: 'EUR' },
      ownedAt,
    );
    if (!('id' in manual)) throw new Error(manual.reason);
    const items = { account: alice.held.accountId, depot: alice.held.depotId, manualAccount: manual.id };
    for (const kind of shareKinds) await setGrantedAt(sql, kind, items[kind], ownedAt);
    const race = { database: server.app.settings.database, db, sql };
    await run({ server, sql, db, race, shares: new PostgresShares(db), alice, bob, carol, items });
  });
}

async function setGrantedAt(sql: SQL, kind: ShareKind, itemId: string, at: Date): Promise<void> {
  const { table, item } = accessTables[kind];
  await sql`update ${sql(table)} set granted_at = ${at} where ${sql(item)} = ${itemId}`;
}

export function accessRows(sql: SQL, kind: ShareKind, itemId: string): Promise<AccessRow[]> {
  const { table, item } = accessTables[kind];
  return sql`
    select user_id, role, granted_by, granted_at from ${sql(table)} where ${sql(item)} = ${itemId} order by granted_at, user_id`;
}

export async function insertAccess(
  sql: SQL,
  kind: ShareKind,
  itemId: string,
  userId: string,
  role: AccessRole,
  grantedBy: string | null = null,
): Promise<void> {
  const { table, item } = accessTables[kind];
  await sql`
    insert into ${sql(table)} (${sql(item)}, user_id, role, granted_by, granted_at) values (${itemId}, ${userId}, ${role}, ${grantedBy}, ${grantedAt})`;
}

export async function rowVersion(sql: SQL, kind: ShareKind, itemId: string, userId: string): Promise<string> {
  const { table, item } = accessTables[kind];
  const [row]: { version: string }[] = await sql`
    select xmin::text as version from ${sql(table)} where ${sql(item)} = ${itemId} and user_id = ${userId}`;
  return row?.version ?? 'missing';
}

export async function seedUsers(sql: SQL, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push(await seedBareUser(sql, `user-${index}`));
  return ids;
}

export function grantOf(kind: ShareKind, callerId: string, itemId: string, username: string, role: AccessRole = 'viewer') {
  return (db: Database) => new PostgresShares(db).grant(kind, callerId, itemId, { username, role }, grantedAt);
}

export async function granted(
  shares: PostgresShares,
  kind: ShareKind,
  callerId: string,
  itemId: string,
  input: { readonly username: string; readonly role: AccessRole },
): Promise<ShareRecord> {
  const result = await shares.grant(kind, callerId, itemId, input, grantedAt);
  if (result.kind !== 'granted') throw new Error(result.kind);
  return result.share;
}

export async function categoryOf(categories: PostgresCategories, userId: string): Promise<string> {
  const result = await categories.create(userId, { name: 'Food', colour: '#1a99bf' });
  if (typeof result === 'string') throw new Error(result);
  return result.id;
}

export function assignedBookings(sql: SQL, userId: string, accountId: string): Promise<{ booking_id: string }[]> {
  return sql`
    select booking_categories.booking_id from booking_categories join bookings on bookings.id = booking_categories.booking_id
    where booking_categories.user_id = ${userId} and bookings.account_id = ${accountId} order by booking_categories.booking_id`;
}

export async function seedOwnLogin(sql: SQL, userId: string, iban: string): Promise<string> {
  const [login]: { id: string }[] = await sql`
    insert into bank_logins (login_key, bank_code, auth_halted, updated_at, user_id)
    values (${`own-${userId}`}, '50010517', false, now(), ${userId}) returning id`;
  if (login === undefined) throw new Error('no login');
  await sql`
    insert into bank_login_listing (login_id, position, entry_kind, iban, currency, bank_kind, supported, listed_at)
    values (${login.id}, 1, 'account', ${iban}, 'EUR', 'checking', true, now())`;
  return login.id;
}

export async function coOwnedWithAssignments({ sql, db, alice, carol, items }: ShareFixture): Promise<{ fresh: string; food: string }> {
  const [existing, fresh] = await seedBookings(sql, items.account, [
    { bookingDate: '2026-01-05', amountMinor: -100n },
    { bookingDate: '2026-01-06', amountMinor: -200n },
  ]);
  if (existing === undefined || fresh === undefined) throw new Error('no seed');
  await insertAccess(sql, 'account', items.account, carol, 'owner', alice.userId);
  const categories = new PostgresCategories(db);
  const food = await categoryOf(categories, carol);
  if ((await categories.assign(carol, [existing], food)) !== 'done') throw new Error('no assignment');
  return { fresh, food };
}
