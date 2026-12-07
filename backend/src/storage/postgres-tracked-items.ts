import { and, asc, count, eq, isNotNull, isNull } from 'drizzle-orm';
import { type AccountKind, accountKindOf } from '../banking/account-kind';
import { requireValid } from '../banking/fints/checks';
import type { BankKind, EntryKind } from '../banking/listed-entry';
import { maxAccountsPerLogin, maxDepotsPerLogin } from '../banking/login-limits';
import type { Database, Transaction } from './database';
import { paddedDepotNumber } from './depot-number';
import { type RemoveResult, removeAccountFor } from './postgres-account-removal';
import { hasPostgresError } from './postgres-errors';
import { deleteDepots } from './postgres-login-deletion';
import { grantHolderOwnership } from './postgres-ownership-rows';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, bankLoginListing, bankLogins, depotAccess, depots } from './schema';
import { trackingLockQuery, tryAccountLock, tryLoginLock } from './sync-locks';
import { isStoredUuid, isUuid } from './uuid-text';

const lockNotAvailable = { sqlState: '55P03' } as const;

export interface ListingEntry {
  readonly position: number;
  readonly entryKind: EntryKind;
  readonly iban: string | null;
  readonly depotNumber: string | null;
  readonly currency: string | null;
  readonly bankKind: BankKind | null;
  readonly supported: boolean;
  readonly tracked: boolean;
}

export interface Listing {
  readonly listedAt: Date | null;
  readonly entries: readonly ListingEntry[];
}

export type TrackRefusal =
  | 'notFound'
  | 'syncRunning'
  | 'notInListing'
  | 'entryUnsupported'
  | 'trackLimitReached'
  | 'alreadyTracked'
  | 'kindRequired';

export type TrackResult = { readonly kind: 'tracked'; readonly id: string } | { readonly kind: TrackRefusal };

export interface AccountToTrack {
  readonly iban: string;
  readonly displayName: string;
  readonly kind?: AccountKind;
}

export interface DepotToTrack {
  readonly depotNumber: string;
  readonly displayName: string;
}

export interface AccountChange {
  readonly displayName?: string;
  readonly kind?: AccountKind;
}

export interface DepotChange {
  readonly displayName?: string;
}

type Reader = Database | Transaction;

type HeldLogin = { readonly kind: 'held'; readonly bankCode: string } | { readonly kind: 'notFound' | 'syncRunning' };

type Detached = { readonly kind: 'detached'; readonly id: string } | { readonly kind: 'none' | 'syncRunning' };

const readCommitted = { isolationLevel: 'read committed' } as const;

function refused(kind: TrackRefusal): TrackResult {
  return { kind };
}

async function trackedIbans(db: Reader, userId: string): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ iban: accounts.iban })
    .from(accountAccess)
    .innerJoin(accounts, eq(accounts.id, accountAccess.accountId))
    .where(and(eq(accountAccess.userId, userId), eq(accountAccess.role, 'owner'), isNotNull(accounts.loginId)));
  return new Set(rows.map((row) => row.iban));
}

async function ownedDepotNumbers(db: Reader, userId: string): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ depotNumber: depots.depotNumber })
    .from(depotAccess)
    .innerJoin(depots, eq(depots.id, depotAccess.depotId))
    .where(and(eq(depotAccess.userId, userId), eq(depotAccess.role, 'owner')));
  return new Set(rows.map((row) => paddedDepotNumber(row.depotNumber) ?? row.depotNumber));
}

function ownedDetached(tx: Transaction, userId: string, iban: string, bankCode: string, accountId?: string) {
  return tx
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(accountAccess, eq(accountAccess.accountId, accounts.id))
    .where(
      and(
        eq(accountAccess.userId, userId),
        eq(accountAccess.role, 'owner'),
        eq(accounts.iban, iban),
        eq(accounts.bankCode, bankCode),
        isNull(accounts.loginId),
        accountId === undefined ? undefined : eq(accounts.id, accountId),
      ),
    );
}

async function lockDetached(tx: Transaction, userId: string, iban: string, bankCode: string): Promise<Detached> {
  const [candidate] = await ownedDetached(tx, userId, iban, bankCode).orderBy(asc(accounts.createdAt), asc(accounts.id)).limit(1);
  if (candidate === undefined) return { kind: 'none' };
  const lock = await tryAccountLock(tx, candidate.id);
  if (lock === 'busy') return { kind: 'syncRunning' };
  if (lock === 'gone') return { kind: 'none' };
  await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, candidate.id)).for('no key update');
  const [still] = await ownedDetached(tx, userId, iban, bankCode, candidate.id);
  return still === undefined ? { kind: 'none' } : { kind: 'detached', id: candidate.id };
}

async function lockHeldLogin(tx: Transaction, userId: string, loginId: string): Promise<HeldLogin> {
  await tx.execute(trackingLockQuery(userId));
  const held = await tx
    .select({ id: bankLogins.id })
    .from(bankLogins)
    .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)));
  if (held.length === 0) return { kind: 'notFound' };
  const lock = await tryLoginLock(tx, loginId);
  if (lock !== 'locked') return { kind: lock === 'gone' ? 'notFound' : 'syncRunning' };
  try {
    const [login] = await tx.transaction((savepoint) =>
      savepoint
        .select({ bankCode: bankLogins.bankCode })
        .from(bankLogins)
        .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)))
        .for('update', { noWait: true }),
    );
    return login === undefined ? { kind: 'notFound' } : { kind: 'held', bankCode: login.bankCode };
  } catch (error) {
    if (hasPostgresError(error, lockNotAvailable)) return { kind: 'syncRunning' };
    throw error;
  }
}

async function accountExists(db: Reader, accountId: string): Promise<boolean> {
  const rows = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId));
  return rows.length === 1;
}

async function accountsOn(tx: Transaction, loginId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(accounts).where(eq(accounts.loginId, loginId));
  return row?.n ?? 0;
}

async function depotsOn(tx: Transaction, loginId: string): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(depots).where(eq(depots.loginId, loginId));
  return row?.n ?? 0;
}

function listedEntries(db: Reader, loginId: string, entryKind: EntryKind) {
  return db
    .select({
      iban: bankLoginListing.iban,
      depotNumber: bankLoginListing.depotNumber,
      currency: bankLoginListing.currency,
      bankKind: bankLoginListing.bankKind,
      supported: bankLoginListing.supported,
    })
    .from(bankLoginListing)
    .where(and(eq(bankLoginListing.loginId, loginId), eq(bankLoginListing.entryKind, entryKind)))
    .orderBy(asc(bankLoginListing.position));
}

function listedDepot<Entry extends { readonly depotNumber: string | null }>(
  entries: readonly Entry[],
  depotNumber: string,
): Entry | undefined {
  const wanted = paddedDepotNumber(depotNumber);
  return entries.find(
    (candidate) =>
      candidate.depotNumber !== null &&
      (candidate.depotNumber === depotNumber || (wanted !== undefined && paddedDepotNumber(candidate.depotNumber) === wanted)),
  );
}

function canTrack(userId: string, loginId: string): boolean {
  return isUuid(userId) && isStoredUuid(loginId);
}

export class PostgresTrackedItems {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listing(userId: string, loginId: string): Promise<Listing | undefined> {
    if (!canTrack(userId, loginId)) return undefined;
    const [login] = await this.#db
      .select({ id: bankLogins.id })
      .from(bankLogins)
      .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)));
    if (login === undefined) return undefined;
    const rows = await this.#db
      .select({
        position: bankLoginListing.position,
        entryKind: bankLoginListing.entryKind,
        iban: bankLoginListing.iban,
        depotNumber: bankLoginListing.depotNumber,
        currency: bankLoginListing.currency,
        bankKind: bankLoginListing.bankKind,
        supported: bankLoginListing.supported,
        listedAt: bankLoginListing.listedAt,
      })
      .from(bankLoginListing)
      .where(eq(bankLoginListing.loginId, loginId))
      .orderBy(asc(bankLoginListing.position));
    const [ibans, depotNumbers] = await Promise.all([trackedIbans(this.#db, userId), ownedDepotNumbers(this.#db, userId)]);
    const entries = rows.map(({ listedAt: _listedAt, ...row }) => ({
      ...row,
      tracked:
        row.entryKind === 'account'
          ? row.iban !== null && ibans.has(row.iban)
          : row.depotNumber !== null && depotNumbers.has(paddedDepotNumber(row.depotNumber) ?? row.depotNumber),
    }));
    return { listedAt: rows[0]?.listedAt ?? null, entries };
  }

  async trackAccount(userId: string, loginId: string, input: AccountToTrack): Promise<TrackResult> {
    if (!canTrack(userId, loginId)) return refused('notFound');
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const login = await lockHeldLogin(tx, userId, loginId);
      if (login.kind !== 'held') return refused(login.kind);
      const entry = (await listedEntries(tx, loginId, 'account')).find((candidate) => candidate.iban === input.iban);
      if (entry === undefined || entry.iban === null) return refused('notInListing');
      if (!entry.supported || entry.currency === null) return refused('entryUnsupported');
      const detached = await lockDetached(tx, userId, entry.iban, login.bankCode);
      if (detached.kind === 'syncRunning') return refused('syncRunning');
      if ((await accountsOn(tx, loginId)) >= maxAccountsPerLogin) return refused('trackLimitReached');
      if ((await trackedIbans(tx, userId)).has(entry.iban)) return refused('alreadyTracked');
      if (detached.kind === 'detached') {
        const attached = await tx.update(accounts).set({ loginId }).where(eq(accounts.id, detached.id)).returning({ id: accounts.id });
        requireValid(attached.length === 1, 'stateWriteFailed');
        return { kind: 'tracked', id: detached.id } as const;
      }
      const kind = input.kind ?? accountKindOf(entry.bankKind);
      if (kind === null) return refused('kindRequired');
      const [row] = await tx
        .insert(accounts)
        .values({
          accountKey: `a-${crypto.randomUUID()}`,
          bankCode: login.bankCode,
          iban: entry.iban,
          currency: entry.currency,
          createdAt: new Date(),
          loginId,
          displayName: input.displayName,
          kind,
        })
        .returning({ id: accounts.id });
      requireValid(row !== undefined, 'stateWriteFailed');
      await grantHolderOwnership(tx, { kind: 'account', id: row.id }, loginId);
      return { kind: 'tracked', id: row.id } as const;
    }, readCommitted);
  }

  async trackDepot(userId: string, loginId: string, input: DepotToTrack): Promise<TrackResult> {
    if (!canTrack(userId, loginId)) return refused('notFound');
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const login = await lockHeldLogin(tx, userId, loginId);
      if (login.kind !== 'held') return refused(login.kind);
      const entry = listedDepot(await listedEntries(tx, loginId, 'depot'), input.depotNumber);
      if (entry === undefined || entry.depotNumber === null) return refused('notInListing');
      const number = paddedDepotNumber(entry.depotNumber);
      if (!entry.supported || number === undefined) return refused('entryUnsupported');
      if ((await depotsOn(tx, loginId)) >= maxDepotsPerLogin) return refused('trackLimitReached');
      if ((await ownedDepotNumbers(tx, userId)).has(number)) return refused('alreadyTracked');
      const [row] = await tx
        .insert(depots)
        .values({
          depotKey: `d-${crypto.randomUUID()}`,
          bankCode: login.bankCode,
          depotNumber: entry.depotNumber,
          createdAt: new Date(),
          loginId,
          displayName: input.displayName,
        })
        .returning({ id: depots.id });
      requireValid(row !== undefined, 'stateWriteFailed');
      await grantHolderOwnership(tx, { kind: 'depot', id: row.id }, loginId);
      return { kind: 'tracked', id: row.id } as const;
    }, readCommitted);
  }

  async accountLogin(accountId: string): Promise<string | undefined> {
    if (!isUuid(accountId)) return undefined;
    const [row] = await this.#db.select({ loginId: accounts.loginId }).from(accounts).where(eq(accounts.id, accountId));
    return row?.loginId ?? undefined;
  }

  async depotLogin(depotId: string): Promise<string | undefined> {
    if (!isUuid(depotId)) return undefined;
    const [row] = await this.#db.select({ loginId: depots.loginId }).from(depots).where(eq(depots.id, depotId));
    return row?.loginId;
  }

  async updateAccount(accountId: string, change: AccountChange): Promise<'done' | 'notFound'> {
    if (!isUuid(accountId)) return 'notFound';
    const values = {
      ...(change.displayName === undefined ? {} : { displayName: change.displayName }),
      ...(change.kind === undefined ? {} : { kind: change.kind }),
    };
    if (Object.keys(values).length === 0) return (await accountExists(this.#db, accountId)) ? 'done' : 'notFound';
    const updated = await this.#db.update(accounts).set(values).where(eq(accounts.id, accountId)).returning({ id: accounts.id });
    return updated.length === 1 ? 'done' : 'notFound';
  }

  async updateDepot(depotId: string, change: DepotChange): Promise<'done' | 'notFound'> {
    if (!isUuid(depotId)) return 'notFound';
    if (change.displayName === undefined) return (await this.depotLogin(depotId)) === undefined ? 'notFound' : 'done';
    const updated = await this.#db
      .update(depots)
      .set({ displayName: change.displayName })
      .where(eq(depots.id, depotId))
      .returning({ id: depots.id });
    return updated.length === 1 ? 'done' : 'notFound';
  }

  async removeAccount(userId: string, accountId: string): Promise<RemoveResult> {
    if (!isUuid(userId) || !isUuid(accountId)) return 'notFound';
    return this.#db.transaction((tx) => removeAccountFor(tx, userId.toLowerCase(), accountId.toLowerCase()), readCommitted);
  }

  async removeDepot(depotId: string): Promise<RemoveResult> {
    if (!isUuid(depotId)) return 'notFound';
    return this.#db.transaction(async (tx) => {
      const [row] = await tx.select({ loginId: depots.loginId }).from(depots).where(eq(depots.id, depotId));
      if (row === undefined) return 'notFound';
      const lock = await tryLoginLock(tx, row.loginId);
      if (lock === 'gone') return 'notFound';
      if (lock === 'busy') return 'syncRunning';
      await deleteDepots(tx, [depotId]);
      return 'done';
    }, readCommitted);
  }
}
