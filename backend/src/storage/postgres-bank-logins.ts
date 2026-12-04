import { and, asc, desc, eq, inArray, isNull, TransactionRollbackError } from 'drizzle-orm';
import type { BankCredentials } from '../banking/bank-credentials';
import { requireValid } from '../banking/fints/checks';
import type { Database, Transaction } from './database';
import type { CredentialsState, PostgresBankCredentials } from './postgres-bank-credentials';
import { deleteLoginsWithData } from './postgres-login-deletion';
import { accounts, bankLogins, depotStatements, depots, syncRuns, syncState } from './schema';
import { loginLockQuery } from './sync-locks';
import { isUuid } from './uuid-text';

export interface TrackedAccount {
  readonly id: string;
  readonly displayName: string;
  readonly iban: string;
  readonly kind: string | null;
  readonly through: string | null;
  readonly lastResult: string | null;
  readonly lastReason: string | null;
}

export interface TrackedDepot {
  readonly id: string;
  readonly displayName: string;
  readonly depotNumber: string;
  readonly through: string | null;
  readonly lastResult: string | null;
  readonly lastReason: string | null;
}

export interface LastRun {
  readonly kind: 'listing' | 'sync';
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly result: string | null;
  readonly reason: string | null;
}

export interface LoginState {
  readonly id: string;
  readonly bankCode: string;
  readonly label: string;
  readonly credentials: CredentialsState;
  readonly authHalted: boolean;
  readonly approvalNeededSince: Date | null;
  readonly interrupted: boolean;
  readonly lastRun: LastRun | null;
  readonly accounts: readonly TrackedAccount[];
  readonly depots: readonly TrackedDepot[];
}

export interface NewBankLogin {
  readonly bankCode: string;
  readonly label: string;
  readonly credentials: BankCredentials;
}

export type CreateBankLoginResult = { readonly kind: 'created'; readonly id: string } | { readonly kind: 'loginDuplicate' };

const loginColumns = {
  id: bankLogins.id,
  bankCode: bankLogins.bankCode,
  label: bankLogins.label,
  authHalted: bankLogins.authHalted,
  approvalNeededAt: bankLogins.approvalNeededAt,
  runStartedAt: bankLogins.runStartedAt,
  lastRunKind: bankLogins.lastRunKind,
  lastRunStartedAt: bankLogins.lastRunStartedAt,
  lastRunFinishedAt: bankLogins.lastRunFinishedAt,
  lastRunResult: bankLogins.lastRunResult,
  lastRunReason: bankLogins.lastRunReason,
};

type LoginRow = Awaited<ReturnType<typeof selectLogins>>[number];

function selectLogins(db: Database, userId: string, loginId?: string) {
  const held = eq(bankLogins.userId, userId);
  return db
    .select(loginColumns)
    .from(bankLogins)
    .where(loginId === undefined ? held : and(held, eq(bankLogins.id, loginId)))
    .orderBy(asc(bankLogins.createdAt), asc(bankLogins.id));
}

function isLoginId(loginId: string): boolean {
  return isUuid(loginId) && loginId === loginId.toLowerCase();
}

function lastRunOf(row: LoginRow): LastRun | null {
  if (row.lastRunStartedAt === null || row.lastRunKind === null) return null;
  return {
    kind: row.lastRunKind,
    startedAt: row.lastRunStartedAt,
    finishedAt: row.lastRunFinishedAt,
    result: row.lastRunResult,
    reason: row.lastRunReason,
  };
}

async function tryLoginLock(tx: Transaction, loginId: string): Promise<'locked' | 'busy' | 'missing'> {
  const rows = (await tx.execute(loginLockQuery(loginId))) as unknown as readonly { locked: unknown }[];
  if (rows.length === 0) return 'missing';
  return rows[0]?.locked === true ? 'locked' : 'busy';
}

export class PostgresBankLogins {
  readonly #db: Database;
  readonly #credentials: PostgresBankCredentials;

  constructor(db: Database, credentials: PostgresBankCredentials) {
    this.#db = db;
    this.#credentials = credentials;
  }

  async create(userId: string, input: NewBankLogin): Promise<CreateBankLoginResult> {
    const id = crypto.randomUUID();
    try {
      return await this.#db.transaction(
        async (tx) => {
          await tx
            .insert(bankLogins)
            .values({ id, loginKey: id, bankCode: input.bankCode, label: input.label, userId, updatedAt: new Date() });
          const saved = await this.#credentials.saveInTransaction(tx, id, input.credentials);
          if (saved === 'loginDuplicate') tx.rollback();
          requireValid(saved === 'saved', 'stateWriteFailed');
          return { kind: 'created', id } as const;
        },
        { isolationLevel: 'read committed' },
      );
    } catch (error) {
      if (error instanceof TransactionRollbackError) return { kind: 'loginDuplicate' };
      throw error;
    }
  }

  async heldBy(userId: string, loginId: string): Promise<boolean> {
    if (!isUuid(userId) || !isLoginId(loginId)) return false;
    const rows = await this.#db
      .select({ id: bankLogins.id })
      .from(bankLogins)
      .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)));
    return rows.length === 1;
  }

  async list(userId: string): Promise<readonly LoginState[]> {
    if (!isUuid(userId)) return [];
    const rows = await selectLogins(this.#db, userId);
    return Promise.all(rows.map((row) => this.#stateOf(row)));
  }

  async state(userId: string, loginId: string): Promise<LoginState | undefined> {
    if (!isUuid(userId) || !isLoginId(loginId)) return undefined;
    const [row] = await selectLogins(this.#db, userId, loginId);
    return row === undefined ? undefined : this.#stateOf(row);
  }

  async rename(userId: string, loginId: string, label: string): Promise<'done' | 'notFound'> {
    if (!isUuid(userId) || !isLoginId(loginId)) return 'notFound';
    const renamed = await this.#db
      .update(bankLogins)
      .set({ label, updatedAt: new Date() })
      .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)))
      .returning({ id: bankLogins.id });
    return renamed.length === 1 ? 'done' : 'notFound';
  }

  async remove(userId: string, loginId: string): Promise<'done' | 'notFound' | 'syncRunning'> {
    if (!isUuid(userId) || !isLoginId(loginId)) return 'notFound';
    return this.#db.transaction(
      async (tx) => {
        const [held] = await tx
          .select({ id: bankLogins.id })
          .from(bankLogins)
          .where(and(eq(bankLogins.id, loginId), eq(bankLogins.userId, userId)));
        if (held === undefined) return 'notFound';
        const lock = await tryLoginLock(tx, held.id);
        if (lock === 'missing') return 'notFound';
        if (lock === 'busy') return 'syncRunning';
        return deleteLoginsWithData(tx, [held.id]);
      },
      { isolationLevel: 'read committed' },
    );
  }

  async #stateOf(row: LoginRow): Promise<LoginState> {
    const [credentials, tracked, trackedDepots] = await Promise.all([
      this.#credentials.state(row.id),
      this.#accountsOf(row.id),
      this.#depotsOf(row.id),
    ]);
    return {
      id: row.id,
      bankCode: row.bankCode,
      label: row.label,
      credentials,
      authHalted: row.authHalted,
      approvalNeededSince: row.approvalNeededAt,
      interrupted: row.runStartedAt !== null || (await this.#hasUnfinishedRun(tracked.map((account) => account.id))),
      lastRun: lastRunOf(row),
      accounts: tracked,
      depots: trackedDepots,
    };
  }

  async #hasUnfinishedRun(accountIds: readonly string[]): Promise<boolean> {
    if (accountIds.length === 0) return false;
    const runs = await this.#db
      .select({ id: syncRuns.id })
      .from(syncRuns)
      .where(and(inArray(syncRuns.accountId, [...accountIds]), isNull(syncRuns.finishedAt)))
      .limit(1);
    return runs.length > 0;
  }

  async #accountsOf(loginId: string): Promise<readonly TrackedAccount[]> {
    const rows = await this.#db
      .select({
        id: accounts.id,
        accountKey: accounts.accountKey,
        displayName: accounts.displayName,
        iban: accounts.iban,
        kind: accounts.kind,
        through: syncState.through,
      })
      .from(accounts)
      .leftJoin(syncState, eq(syncState.accountId, accounts.id))
      .where(eq(accounts.loginId, loginId))
      .orderBy(asc(accounts.createdAt), asc(accounts.id));
    if (rows.length === 0) return [];
    const runs = await this.#db
      .selectDistinctOn([syncRuns.accountId], { accountId: syncRuns.accountId, result: syncRuns.result, reason: syncRuns.reason })
      .from(syncRuns)
      .where(
        inArray(
          syncRuns.accountId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(syncRuns.accountId, desc(syncRuns.startedAt), desc(syncRuns.id));
    const latest = new Map(runs.map((run) => [run.accountId, run]));
    return rows.map((row) => ({
      id: row.id,
      displayName: row.displayName ?? row.accountKey,
      iban: row.iban,
      kind: row.kind,
      through: row.through ?? null,
      lastResult: latest.get(row.id)?.result ?? null,
      lastReason: latest.get(row.id)?.reason ?? null,
    }));
  }

  async #depotsOf(loginId: string): Promise<readonly TrackedDepot[]> {
    const rows = await this.#db
      .select({
        id: depots.id,
        depotKey: depots.depotKey,
        displayName: depots.displayName,
        depotNumber: depots.depotNumber,
        lastResult: depots.lastResult,
        lastReason: depots.lastReason,
      })
      .from(depots)
      .where(eq(depots.loginId, loginId))
      .orderBy(asc(depots.createdAt), asc(depots.id));
    if (rows.length === 0) return [];
    const statements = await this.#db
      .selectDistinctOn([depotStatements.depotId], { depotId: depotStatements.depotId, statementDate: depotStatements.statementDate })
      .from(depotStatements)
      .where(
        inArray(
          depotStatements.depotId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(depotStatements.depotId, desc(depotStatements.statementDate));
    const through = new Map(statements.map((statement) => [statement.depotId, statement.statementDate]));
    return rows.map((row) => ({
      id: row.id,
      displayName: row.displayName ?? row.depotKey,
      depotNumber: row.depotNumber,
      through: through.get(row.id) ?? null,
      lastResult: row.lastResult,
      lastReason: row.lastReason,
    }));
  }
}
