import type { AccountTransaction, CommittedState } from '../banking/account-store';
import { accountDay } from '../banking/fints/checks';
import type { Database } from '../storage/database';
import { heldImportTarget, type ImportTarget, importBaseline } from '../storage/postgres-import-reads';
import type { LoginRunner } from '../sync-jobs/login-runner';
import { loadLoginStores } from '../sync-jobs/login-stores';
import { importCommit } from './import-delivery';
import type { FileRefusal, ImportFormat } from './import-file';
import { importFormatFor } from './import-formats';
import { type Baseline, type ImportPlan, type ImportRefusal, planImport } from './import-plan';

export interface ImportDeps {
  readonly db: Database;
  readonly sessionKey: CryptoKey;
  readonly clock: () => Date;
  readonly runner: Pick<LoginRunner, 'exclusive'>;
}

export type ImportReason =
  | 'notFound'
  | 'runInProgress'
  | 'syncRunning'
  | 'importFormatUnsupported'
  | 'importFailed'
  | FileRefusal
  | ImportRefusal;

export type ImportOutcome =
  | {
      readonly kind: 'imported';
      readonly added: number;
      readonly skipped: number;
      readonly from: string | null;
      readonly to: string | null;
    }
  | { readonly kind: 'refused'; readonly reason: ImportReason };

type StoringPlan = Extract<ImportPlan, { kind: 'firstRead' | 'olderHistory' }>;

const refused = (reason: ImportReason): ImportOutcome => ({ kind: 'refused', reason });
const failed = refused('importFailed');

function stillBaseline(committed: CommittedState | null, baseline: Baseline): boolean {
  return baseline.kind === 'empty' ? committed === null : committed?.through === baseline.through;
}

async function applyPlan(tx: AccountTransaction, target: ImportTarget, baseline: Baseline, plan: StoringPlan): Promise<ImportOutcome> {
  if (!stillBaseline(tx.state.committed, baseline)) return failed;
  const built = importCommit(target.accountKey, target.currency, plan, tx.state);
  if (built === undefined) return failed;
  try {
    await tx.commit(built.next, built.delivery);
  } catch {
    return failed;
  }
  return { kind: 'imported', added: built.delivery.added, skipped: plan.skipped, from: plan.window.from, to: plan.window.to };
}

async function commitPlan(deps: ImportDeps, target: ImportTarget, baseline: Baseline, plan: StoringPlan): Promise<ImportOutcome> {
  const stores = await loadLoginStores(deps.db, deps.sessionKey, target.loginId).catch(() => undefined);
  if (stores === undefined) return failed;
  const result = await stores.bankStore.withAccount(target.accountKey, plan.window, (tx) => applyPlan(tx, target, baseline, plan), {
    kind: 'import',
  });
  if (result.kind === 'busy') return refused('syncRunning');
  return result.kind === 'imported' || result.kind === 'refused' ? result : failed;
}

// Runs under the login's exclusive reservation, so nothing that the checks read can change until the commit.
async function importReserved(deps: ImportDeps, userId: string, target: ImportTarget, format: ImportFormat, bytes: Uint8Array) {
  const current = await heldImportTarget(deps.db, userId, target.accountId);
  if (current?.loginId !== target.loginId) return refused('notFound');
  const baseline = await importBaseline(deps.db, target.accountId);
  if (baseline === undefined) return failed;
  const parsed = format(bytes, target.currency);
  if (parsed.kind === 'refused') return refused(parsed.reason);
  const plan = planImport(parsed.file, target, baseline, accountDay(deps.clock()));
  if (plan.kind === 'refused') return refused(plan.reason);
  if (plan.kind === 'unchanged') return { kind: 'imported', added: 0, skipped: plan.skipped, from: null, to: null } as const;
  return commitPlan(deps, target, baseline, plan);
}

/** Imports one bank export file into an account tracked under a bank login the user holds. */
export async function importHistory(deps: ImportDeps, userId: string, accountId: string, bytes: Uint8Array): Promise<ImportOutcome> {
  const target = await heldImportTarget(deps.db, userId, accountId);
  if (target === undefined) return refused('notFound');
  const format = importFormatFor(target.bankCode);
  if (format === undefined) return refused('importFormatUnsupported');
  const outcome = await deps.runner.exclusive(target.loginId, () => importReserved(deps, userId, target, format, bytes));
  return outcome === 'runInProgress' ? refused('runInProgress') : outcome;
}
