import { and, asc, desc, eq, type GetColumnData, inArray, isNull } from 'drizzle-orm';
import { type AutomaticSync, storedSyncTime } from '../banking/automatic-sync';
import type { RunKind } from '../banking/run-kind';
import type { Database } from './database';
import { accountDisplayName, depotDisplayName } from './item-display-name';
import type { CredentialsState, PostgresBankCredentials } from './postgres-bank-credentials';
import { accounts, bankLogins, depotStatements, depots, syncRuns, syncState } from './schema';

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
  readonly kind: RunKind;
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
  readonly webSignInConfirmedAt: Date | null;
  readonly interrupted: boolean;
  readonly lastRun: LastRun | null;
  readonly accounts: readonly TrackedAccount[];
  readonly depots: readonly TrackedDepot[];
  readonly sync: AutomaticSync;
}

export const loginStateColumns = {
  id: bankLogins.id,
  bankCode: bankLogins.bankCode,
  label: bankLogins.label,
  authHalted: bankLogins.authHalted,
  approvalNeededAt: bankLogins.approvalNeededAt,
  webSignInConfirmedAt: bankLogins.webSignInConfirmedAt,
  runStartedAt: bankLogins.runStartedAt,
  lastRunKind: bankLogins.lastRunKind,
  lastRunStartedAt: bankLogins.lastRunStartedAt,
  lastRunFinishedAt: bankLogins.lastRunFinishedAt,
  lastRunResult: bankLogins.lastRunResult,
  lastRunReason: bankLogins.lastRunReason,
  syncEnabled: bankLogins.syncEnabled,
  syncTime: bankLogins.syncTime,
};

export type LoginStateRow = {
  readonly [Column in keyof typeof loginStateColumns]: GetColumnData<(typeof loginStateColumns)[Column]>;
};

function lastRunOf(row: LoginStateRow): LastRun | null {
  if (row.lastRunStartedAt === null || row.lastRunKind === null) return null;
  return {
    kind: row.lastRunKind,
    startedAt: row.lastRunStartedAt,
    finishedAt: row.lastRunFinishedAt,
    result: row.lastRunResult,
    reason: row.lastRunReason,
  };
}

export class PostgresLoginState {
  readonly #db: Database;
  readonly #credentials: PostgresBankCredentials;

  constructor(db: Database, credentials: PostgresBankCredentials) {
    this.#db = db;
    this.#credentials = credentials;
  }

  async of(row: LoginStateRow): Promise<LoginState> {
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
      webSignInConfirmedAt: row.webSignInConfirmedAt,
      interrupted: row.runStartedAt !== null || (await this.#hasUnfinishedRun(tracked.map((account) => account.id))),
      lastRun: lastRunOf(row),
      accounts: tracked,
      depots: trackedDepots,
      sync: { enabled: row.syncEnabled, time: storedSyncTime(row.syncTime) },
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
        displayName: accountDisplayName(),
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
        and(
          inArray(
            syncRuns.accountId,
            rows.map((row) => row.id),
          ),
          eq(syncRuns.kind, 'sync'),
        ),
      )
      .orderBy(syncRuns.accountId, desc(syncRuns.startedAt), desc(syncRuns.id));
    const latest = new Map(runs.map((run) => [run.accountId, run]));
    return rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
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
        displayName: depotDisplayName(),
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
      displayName: row.displayName,
      depotNumber: row.depotNumber,
      through: through.get(row.id) ?? null,
      lastResult: row.lastResult,
      lastReason: row.lastReason,
    }));
  }
}
