import { and, asc, count, eq, isNotNull } from 'drizzle-orm';
import { type AccountKind, accountKindOf } from '../banking/account-kind';
import { requireValid } from '../banking/fints/checks';
import type { BankKind, EntryKind } from '../banking/listed-entry';
import { maxAccountsPerLogin, maxDepotsPerLogin } from '../banking/login-limits';
import type { Database, Transaction } from './database';
import { paddedDepotNumber } from './depot-number';
import { lockOwnedCopy } from './postgres-account-reattach';
import { hasPostgresError } from './postgres-errors';
import { grantHolderOwnership } from './postgres-ownership-rows';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, bankLoginListing, bankLogins, depotAccess, depots, pendingBookings } from './schema';
import { trackingLockQuery, tryLoginLock } from './sync-locks';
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

type Reader = Database | Transaction;

type HeldLogin = { readonly kind: 'held'; readonly bankCode: string } | { readonly kind: 'notFound' | 'syncRunning' };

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

  async listing(requestedId: string, loginId: string): Promise<Listing | undefined> {
    if (!canTrack(requestedId, loginId)) return undefined;
    const userId = requestedId.toLowerCase();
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

  async trackAccount(requestedId: string, loginId: string, input: AccountToTrack): Promise<TrackResult> {
    if (!canTrack(requestedId, loginId)) return refused('notFound');
    const userId = requestedId.toLowerCase();
    return this.#db.transaction(async (tx) => {
      await requireReadCommitted(tx);
      const login = await lockHeldLogin(tx, userId, loginId);
      if (login.kind !== 'held') return refused(login.kind);
      const entry = (await listedEntries(tx, loginId, 'account')).find((candidate) => candidate.iban === input.iban);
      if (entry === undefined || entry.iban === null) return refused('notInListing');
      if (!entry.supported || entry.currency === null) return refused('entryUnsupported');
      const copy = await lockOwnedCopy(tx, userId, entry.iban, login.bankCode);
      if (copy.kind === 'syncRunning') return refused('syncRunning');
      if ((await accountsOn(tx, loginId)) >= maxAccountsPerLogin) return refused('trackLimitReached');
      if (copy.kind === 'alreadyTracked') return refused('alreadyTracked');
      if (copy.kind === 'reattach') {
        const attached = await tx.update(accounts).set({ loginId }).where(eq(accounts.id, copy.id)).returning({ id: accounts.id });
        requireValid(attached.length === 1, 'stateWriteFailed');
        // They are from before the detach; the next sync stores the current ones.
        await tx.delete(pendingBookings).where(eq(pendingBookings.accountId, copy.id));
        return { kind: 'tracked', id: copy.id } as const;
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

  async trackDepot(requestedId: string, loginId: string, input: DepotToTrack): Promise<TrackResult> {
    if (!canTrack(requestedId, loginId)) return refused('notFound');
    const userId = requestedId.toLowerCase();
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
}
