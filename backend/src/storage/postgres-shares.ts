import { and, asc, count, eq, inArray, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AccessRole } from '../access/item-access';
import { canGrant, maxSharesPerItem, type ShareKind, type ShareRefusal } from '../access/share-rules';
import type { Database, Transaction } from './database';
import { accessRow, type ShareItemTables, shareItemTables } from './postgres-share-items';
import { enabledUserByUsername, type SharePerson } from './postgres-user-lookup';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, users } from './schema';
import { trackingLockQuery } from './sync-locks';
import { isUuid } from './uuid-text';

export type { SharePerson };

export interface ShareRecord {
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: AccessRole;
  readonly holder: boolean;
  readonly sharedBy: SharePerson | null;
  readonly grantedAt: Date;
}

export interface ShareInput {
  readonly username: string;
  readonly role: AccessRole;
}

export type GrantResult = { readonly kind: 'granted'; readonly share: ShareRecord } | { readonly kind: ShareRefusal };

type LockedTarget = { readonly kind: 'locked'; readonly role: AccessRole } | { readonly kind: ShareRefusal };

interface LockedUser {
  readonly person: SharePerson;
  readonly enabled: boolean;
}

interface TargetIds {
  readonly caller: string;
  readonly item: string;
  readonly target: string;
}

const readCommitted = { isolationLevel: 'read committed' } as const;
const snapshotRead = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function storedIds(...ids: readonly string[]): string[] | undefined {
  return ids.every(isUuid) ? ids.map((id) => id.toLowerCase()) : undefined;
}

async function roleOf(tx: Transaction, tables: ShareItemTables, itemId: string, userId: string): Promise<AccessRole | undefined> {
  const [row] = await tx
    .select({ role: tables.role })
    .from(tables.access)
    .where(accessRow(tables, itemId, userId));
  return row?.role;
}

async function lockUsers(tx: Transaction, ids: readonly string[]): Promise<ReadonlyMap<string, LockedUser>> {
  const rows = await tx
    .select({ id: users.id, username: users.username, displayName: users.displayName, disabledAt: users.disabledAt })
    .from(users)
    .where(inArray(users.id, [...ids]))
    .orderBy(asc(users.id))
    .for('key share');
  return new Map(rows.map(({ id, disabledAt, ...person }) => [id, { person, enabled: disabledAt === null }]));
}

async function lockedOwner(tx: Transaction, tables: ShareItemTables, itemId: string, callerId: string): Promise<boolean> {
  const [item] = await tx.select({ id: tables.itemId }).from(tables.item).where(eq(tables.itemId, itemId)).for('no key update');
  return item !== undefined && (await roleOf(tx, tables, itemId, callerId)) === 'owner';
}

async function lockedRole(tx: Transaction, tables: ShareItemTables, itemId: string, userId: string): Promise<AccessRole | undefined> {
  const [row] = await tx
    .select({ role: tables.role })
    .from(tables.access)
    .where(accessRow(tables, itemId, userId))
    .for('update');
  return row?.role;
}

async function rowCount(tx: Transaction, tables: ShareItemTables, itemId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(tables.access).where(eq(tables.accessItemId, itemId));
  return row?.n ?? 0;
}

async function ownsIbanElsewhere(tx: Transaction, userId: string, accountId: string): Promise<boolean> {
  const iban = tx.select({ iban: accounts.iban }).from(accounts).where(eq(accounts.id, accountId));
  const [row] = await tx
    .select({ n: count() })
    .from(accountAccess)
    .innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
    .where(
      and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'), ne(accounts.id, accountId), inArray(accounts.iban, iban)),
    );
  return (row?.n ?? 0) > 0;
}

async function lockTarget(tx: Transaction, tables: ShareItemTables, ids: TargetIds, promote: boolean): Promise<LockedTarget> {
  if ((await roleOf(tx, tables, ids.item, ids.caller)) !== 'owner') return { kind: 'notFound' };
  if (ids.target === ids.caller) return { kind: 'selfAction' };
  if (promote) await tx.execute(trackingLockQuery(ids.target));
  const people = await lockUsers(tx, [ids.caller, ids.target]);
  if (!people.has(ids.caller) || !(await lockedOwner(tx, tables, ids.item, ids.caller))) return { kind: 'notFound' };
  const role = await lockedRole(tx, tables, ids.item, ids.target);
  if (role === undefined) return { kind: 'notFound' };
  if ((await tables.holder(tx, ids.item)) === ids.target) return { kind: 'holderAccess' };
  return { kind: 'locked', role };
}

async function listRows(tx: Transaction, tables: ShareItemTables, itemId: string, holder: string | null): Promise<ShareRecord[]> {
  const granter = alias(users, 'granter');
  const rows = await tx
    .select({
      userId: tables.userId,
      username: users.username,
      displayName: users.displayName,
      role: tables.role,
      grantedAt: tables.grantedAt,
      granterName: granter.username,
      granterDisplayName: granter.displayName,
    })
    .from(tables.access)
    .innerJoin(users, eq(users.id, tables.userId))
    .leftJoin(granter, eq(granter.id, tables.grantedBy))
    .where(eq(tables.accessItemId, itemId))
    .orderBy(asc(tables.grantedAt), asc(users.username));
  return rows.map(({ granterName, granterDisplayName, ...row }) => ({
    ...row,
    holder: row.userId === holder,
    sharedBy: granterName === null || granterDisplayName === null ? null : { username: granterName, displayName: granterDisplayName },
  }));
}

export class PostgresShares {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async list(kind: ShareKind, callerId: string, itemId: string): Promise<readonly ShareRecord[] | 'notFound'> {
    const ids = storedIds(callerId, itemId);
    if (ids === undefined) return 'notFound';
    const [caller = '', item = ''] = ids;
    const tables = shareItemTables(kind);
    return this.#db.transaction(async (tx) => {
      if ((await roleOf(tx, tables, item, caller)) !== 'owner') return 'notFound';
      return listRows(tx, tables, item, await tables.holder(tx, item));
    }, snapshotRead);
  }

  async grant(kind: ShareKind, callerId: string, itemId: string, input: ShareInput, at: Date): Promise<GrantResult> {
    const ids = storedIds(callerId, itemId);
    if (ids === undefined) return { kind: 'notFound' };
    const [caller = '', item = ''] = ids;
    const tables = shareItemTables(kind);
    return this.#db.transaction(async (tx): Promise<GrantResult> => {
      await requireReadCommitted(tx);
      if ((await roleOf(tx, tables, item, caller)) !== 'owner') return { kind: 'notFound' };
      if (!canGrant(kind, input.role)) return { kind: 'invalidRequest' };
      const recipient = await enabledUserByUsername(tx, input.username);
      if (recipient === undefined) return { kind: 'userNotFound' };
      if (recipient.id === caller) return { kind: 'selfAction' };
      if (input.role === 'owner') await tx.execute(trackingLockQuery(recipient.id));
      const people = await lockUsers(tx, [caller, recipient.id]);
      const granter = people.get(caller);
      const locked = people.get(recipient.id);
      if (granter === undefined) return { kind: 'notFound' };
      if (locked === undefined || !locked.enabled) return { kind: 'userNotFound' };
      if (!(await lockedOwner(tx, tables, item, caller))) return { kind: 'notFound' };
      if ((await roleOf(tx, tables, item, recipient.id)) !== undefined) return { kind: 'alreadyShared' };
      if ((await rowCount(tx, tables, item)) >= maxSharesPerItem) return { kind: 'shareLimitReached' };
      if (input.role === 'owner' && (await ownsIbanElsewhere(tx, recipient.id, item))) return { kind: 'ibanTracked' };
      await tables.insert(tx, { itemId: item, userId: recipient.id, role: input.role, grantedBy: caller, grantedAt: at });
      const share = { userId: recipient.id, ...locked.person, role: input.role, holder: false, sharedBy: granter.person, grantedAt: at };
      return { kind: 'granted', share };
    }, readCommitted);
  }

  async change(kind: ShareKind, callerId: string, itemId: string, userId: string, role: AccessRole): Promise<'done' | ShareRefusal> {
    const ids = storedIds(callerId, itemId, userId);
    if (ids === undefined) return 'notFound';
    const [caller = '', item = '', target = ''] = ids;
    const tables = shareItemTables(kind);
    const promote = role === 'owner' && canGrant(kind, role);
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const locked = await lockTarget(tx, tables, { caller, item, target }, promote);
      if (locked.kind !== 'locked') return locked.kind;
      if (!canGrant(kind, role)) return 'invalidRequest';
      if (locked.role === role) return 'done';
      if (promote && (await ownsIbanElsewhere(tx, target, item))) return 'ibanTracked';
      if (locked.role === 'owner') await tables.removeAssignments(tx, target, item);
      await tx
        .update(tables.access)
        .set({ role })
        .where(accessRow(tables, item, target));
      return 'done';
    }, readCommitted);
  }

  async revoke(kind: ShareKind, callerId: string, itemId: string, userId: string): Promise<'done' | ShareRefusal> {
    const ids = storedIds(callerId, itemId, userId);
    if (ids === undefined) return 'notFound';
    const [caller = '', item = '', target = ''] = ids;
    const tables = shareItemTables(kind);
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const locked = await lockTarget(tx, tables, { caller, item, target }, false);
      if (locked.kind !== 'locked') return locked.kind;
      if (locked.role === 'owner') await tables.removeAssignments(tx, target, item);
      await tx.delete(tables.access).where(accessRow(tables, item, target));
      return 'done';
    }, readCommitted);
  }
}
