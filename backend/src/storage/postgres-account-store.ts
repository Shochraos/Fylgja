import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type {
  AccountFailure,
  AccountState,
  AccountStore,
  AccountTransaction,
  DateRange,
  Delivery,
  RecoveryResult,
  ResetOptions,
  StoreFailure,
} from '../banking/account-store';
import {
  type CheckedDelivery,
  evidenceRows,
  isDelivery,
  isNextState,
  isProfile,
  isWindow,
  resultReason,
  type StoreAccount,
  sameCommitted,
  sameState,
  storeFailureReason,
} from '../banking/account-store-checks';
import { type CommitAttempt, runWithSingleCommit } from '../banking/commit-outcome';
import { requireValid } from '../banking/fints/checks';
import type { FailureReason } from '../banking/fints/types';
import { isAccountKey, isCurrency, isSession } from '../banking/state-values';
import type { Database } from './database';
import { accounts, balanceSnapshots, bookings, syncRuns, syncState } from './schema';
import { openSession, sealSession } from './session-cipher';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Stage = { current: 'read' | 'write' };
type SessionPolicy = 'open' | 'discardUnreadable' | 'discard';

const emptyState: AccountState = Object.freeze({ authHalted: false, session: null, committed: null });

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

export class PostgresAccountStore implements AccountStore {
  readonly #db: Database;
  readonly #key: CryptoKey;
  readonly #account: StoreAccount;
  #accountId: Promise<string> | undefined;

  constructor(db: Database, sessionKey: CryptoKey, account: StoreAccount) {
    this.#db = db;
    this.#key = sessionKey;
    this.#account = Object.freeze({ ...account });
  }

  #precheck(accountKey: string): StoreFailure | undefined {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (!isProfile(this.#account)) return failed('invalidProfile');
    if (accountKey !== this.#account.accountKey) return failed('accountKeyMismatch');
    return undefined;
  }

  #ensureAccount(): Promise<string> {
    this.#accountId ??= this.#upsertAccount().catch((error: unknown) => {
      this.#accountId = undefined;
      throw error;
    });
    return this.#accountId;
  }

  async #upsertAccount(): Promise<string> {
    const { accountKey, bankCode, iban, currency } = this.#account;
    await this.#db
      .insert(accounts)
      .values({ accountKey, bankCode, iban, currency, createdAt: new Date() })
      .onConflictDoNothing({ target: accounts.accountKey });
    const [row] = await this.#db.select().from(accounts).where(eq(accounts.accountKey, accountKey));
    requireValid(row && row.bankCode === bankCode && row.iban === iban && row.currency === currency, 'accountKeyMismatch');
    return row.id;
  }

  async #locked<R>(operation: (tx: Transaction, accountId: string, stage: Stage) => Promise<R>): Promise<R | StoreFailure> {
    const stage: Stage = { current: 'read' };
    let running: Promise<unknown> | undefined;
    try {
      const accountId = await this.#ensureAccount();
      return await this.#db.transaction(
        async (tx) => {
          const rows = (await tx.execute(
            sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker:' || account_key, 0)) as locked
            from accounts where id = ${accountId}`,
          )) as unknown as readonly { locked: unknown }[];
          requireValid(rows.length === 1, 'stateUnreadable');
          if (rows[0]?.locked !== true) return { kind: 'busy' } as const;
          await tx.execute(sql`set local idle_in_transaction_session_timeout = '10min'`);
          await tx.execute(sql`select set_config('transaction_timeout', '0', true) from pg_settings where name = 'transaction_timeout'`);
          const current = operation(tx, accountId, stage);
          running = current;
          return current;
        },
        { isolationLevel: 'read committed' },
      );
    } catch (error) {
      await running?.catch(() => {});
      return failed(storeFailureReason(error, stage.current === 'read' ? 'stateUnreadable' : 'stateWriteFailed'));
    }
  }

  async #hasUnfinishedRun(tx: Transaction, accountId: string): Promise<boolean> {
    const rows = await tx
      .select({ id: syncRuns.id })
      .from(syncRuns)
      .where(and(eq(syncRuns.accountId, accountId), isNull(syncRuns.finishedAt)))
      .limit(1);
    return rows.length > 0;
  }

  async #hasSession(tx: Transaction, accountId: string): Promise<boolean> {
    const [row] = await tx
      .select({ id: syncState.accountId })
      .from(syncState)
      .where(and(eq(syncState.accountId, accountId), isNotNull(syncState.sessionCiphertext)));
    return row !== undefined;
  }

  async #load(tx: Transaction, accountId: string, policy: SessionPolicy = 'open'): Promise<AccountState> {
    const [row] = await tx.select().from(syncState).where(eq(syncState.accountId, accountId));
    if (!row) return emptyState;
    let session: string | null = null;
    if (row.sessionCiphertext !== null && policy !== 'discard') {
      const opened = await openSession(this.#key, this.#account.accountKey, row.sessionCiphertext);
      requireValid(opened.kind !== 'unknownFormat', 'sessionFormatUnknown');
      const readable = opened.kind === 'opened' && isSession(opened.session);
      requireValid(readable || policy === 'discardUnreadable', 'sessionUnreadable');
      session = readable ? opened.session : null;
    }
    const { windowFrom, windowTo, through } = row;
    if (through === null) {
      requireValid(windowFrom === null && windowTo === null && session === null, 'stateUnreadable');
      return { authHalted: row.authHalted, session, committed: null };
    }
    requireValid(windowFrom !== null && windowTo !== null, 'stateUnreadable');
    const [snapshot] = await tx
      .select()
      .from(balanceSnapshots)
      .where(eq(balanceSnapshots.accountId, accountId))
      .orderBy(desc(balanceSnapshots.id))
      .limit(1);
    requireValid(snapshot && isCurrency(snapshot.currency) && snapshot.currency === this.#account.currency, 'stateUnreadable');
    const rows = evidenceRows(await this.#loadEvidence(tx, accountId), through);
    requireValid(rows, 'stateUnreadable');
    return {
      authHalted: row.authHalted,
      session,
      committed: {
        window: { from: windowFrom, to: windowTo },
        through,
        rows,
        balance: {
          amountMinor: snapshot.amountMinor.toString(),
          currency: snapshot.currency,
          observedAt: snapshot.observedAt.toISOString(),
        },
      },
    };
  }

  #loadEvidence(tx: Transaction, accountId: string) {
    return tx
      .select({
        date: bookings.bookingDate,
        key: bookings.matchKey,
        occurrence: bookings.occurrence,
        text: bookings.textDigest,
        reference: bookings.referenceDigest,
      })
      .from(bookings)
      .where(eq(bookings.accountId, accountId))
      .orderBy(asc(bookings.matchKey), asc(bookings.occurrence));
  }

  async #startRun(accountId: string, window: DateRange): Promise<number> {
    const [run] = await this.#db
      .insert(syncRuns)
      .values({ accountId, startedAt: new Date(), windowFrom: window.from, windowTo: window.to })
      .returning({ id: syncRuns.id });
    requireValid(run, 'stateWriteFailed');
    return run.id;
  }

  async #finishRun(tx: Transaction, runId: number, result: string, added: number | null, reason: FailureReason | null): Promise<void> {
    const finished = await tx
      .update(syncRuns)
      .set({ finishedAt: new Date(), result, added, reason })
      .where(and(eq(syncRuns.id, runId), isNull(syncRuns.finishedAt)))
      .returning({ id: syncRuns.id });
    requireValid(finished.length === 1, 'stateWriteFailed');
  }

  async #recordReason(tx: Transaction, runId: number, reason: FailureReason | null): Promise<void> {
    if (reason === null) return;
    const recorded = await tx.update(syncRuns).set({ reason }).where(eq(syncRuns.id, runId)).returning({ id: syncRuns.id });
    requireValid(recorded.length === 1, 'stateWriteFailed');
  }

  async #commit(tx: Transaction, accountId: string, runId: number | null, state: AccountState, next: AccountState, delivery?: Delivery) {
    requireValid(isNextState(next), 'stateWriteFailed');
    if (delivery === undefined) {
      requireValid(sameCommitted(next.committed, state.committed), 'stateWriteFailed');
    } else {
      requireValid(runId !== null && next.committed !== null && isDelivery(delivery, this.#account.currency), 'stateWriteFailed');
      await this.#writeDelivery(tx, accountId, runId, delivery);
    }
    await this.#writeState(tx, accountId, next);
    requireValid(sameState(await this.#load(tx, accountId), next), 'stateWriteFailed');
    if (runId !== null) await this.#finishRun(tx, runId, delivery ? 'complete' : 'stateUpdated', delivery ? delivery.added : null, null);
  }

  async #attempt(
    tx: Transaction,
    accountId: string,
    runId: number | null,
    state: AccountState,
    next: AccountState,
    delivery?: Delivery,
  ): Promise<CommitAttempt<{ readonly stateOnly: boolean }>> {
    try {
      await tx.transaction((savepoint) => this.#commit(savepoint, accountId, runId, state, next, delivery));
      return { kind: 'committed', staged: { stateOnly: delivery === undefined } };
    } catch {
      return tx.execute(sql`select 1`).then(
        () => ({ kind: 'rejected' }) as const,
        () => ({ kind: 'lost' }) as const,
      );
    }
  }

  async #writeDelivery(tx: Transaction, accountId: string, runId: number, delivery: CheckedDelivery): Promise<void> {
    const firstSeenAt = new Date();
    if (delivery.bookings.length > 0) {
      await tx
        .insert(bookings)
        .values(
          delivery.bookings.map((booking) => ({
            id: booking.id,
            accountId,
            bookingDate: booking.bookingDate,
            valueDate: booking.valueDate,
            amountMinor: booking.amountMinor,
            currency: booking.currency,
            entryStatus: booking.entryStatus,
            description: booking.description ?? null,
            bankReference: booking.bankReference ?? null,
            matchKey: booking.matchKey,
            occurrence: booking.occurrence,
            textDigest: booking.textDigest,
            referenceDigest: booking.referenceDigest,
            firstSeenRun: runId,
            lastSeenRun: runId,
            firstSeenAt,
          })),
        )
        .onConflictDoUpdate({
          target: bookings.id,
          set: {
            description: sql`excluded.description`,
            bankReference: sql`excluded.bank_reference`,
            textDigest: sql`excluded.text_digest`,
            referenceDigest: sql`excluded.reference_digest`,
            lastSeenRun: sql`excluded.last_seen_run`,
          },
        });
    }
    if (delivery.balance === undefined) return;
    const { amountMinor, currency, observedAt } = delivery.balance;
    await tx
      .insert(balanceSnapshots)
      .values({ accountId, kind: 'booked', amountMinor, currency, observedAt: new Date(observedAt), syncRunId: runId });
  }

  async #writeState(tx: Transaction, accountId: string, next: AccountState): Promise<void> {
    const state = {
      authHalted: next.authHalted,
      sessionCiphertext: next.session === null ? null : await sealSession(this.#key, this.#account.accountKey, next.session),
      windowFrom: next.committed?.window.from ?? null,
      windowTo: next.committed?.window.to ?? null,
      through: next.committed?.through ?? null,
      updatedAt: new Date(),
    };
    await tx
      .insert(syncState)
      .values({ accountId, ...state })
      .onConflictDoUpdate({ target: syncState.accountId, set: state });
  }

  withAccount<R>(accountKey: string, window: DateRange | null, op: (tx: AccountTransaction) => Promise<R>): Promise<R | AccountFailure> {
    return this.#withAccount(accountKey, window, 'open', (tx) => op(tx));
  }

  async #withAccount<R>(
    accountKey: string,
    window: DateRange | null,
    policy: SessionPolicy,
    op: (tx: AccountTransaction, sessionDiscarded: boolean) => Promise<R>,
  ): Promise<R | AccountFailure> {
    const rejected = this.#precheck(accountKey) ?? (isWindow(window) ? undefined : failed('invalidWindow'));
    if (rejected) return rejected;
    return this.#locked<R | AccountFailure>(async (tx, accountId, stage) => {
      if (await this.#hasUnfinishedRun(tx, accountId)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
      const state = await this.#load(tx, accountId, policy);
      const sessionDiscarded = policy !== 'open' && state.session === null && (await this.#hasSession(tx, accountId));
      stage.current = 'write';
      const runId = window === null ? null : await this.#startRun(accountId, window);

      const { value, outcome } = await runWithSingleCommit(
        (commit) => op(Object.freeze({ state, commit }), sessionDiscarded),
        (next, delivery) => this.#attempt(tx, accountId, runId, state, next, delivery),
      );
      if (runId === null) return value;
      if (outcome.kind !== 'committed')
        await this.#finishRun(tx, runId, outcome.kind === 'none' ? 'noChange' : 'rejected', null, resultReason(value));
      else if (outcome.staged.stateOnly)
        await tx.transaction((savepoint) => this.#recordReason(savepoint, runId, resultReason(value))).catch(() => {});
      return value;
    });
  }

  async recoverInterruptedRun(accountKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return failed('recoveryAcknowledgementRequired');
    const rejected = this.#precheck(accountKey);
    if (rejected) return rejected;
    return this.#locked<RecoveryResult>(async (tx, accountId, stage) => {
      stage.current = 'write';
      const now = new Date();
      const interrupted = await tx
        .update(syncRuns)
        .set({ finishedAt: now, result: 'interrupted', reason: 'interruptedRun' })
        .where(and(eq(syncRuns.accountId, accountId), isNull(syncRuns.finishedAt)))
        .returning({ id: syncRuns.id });
      if (interrupted.length === 0) return { kind: 'notNeeded' };
      await tx
        .insert(syncState)
        .values({ accountId, authHalted: true, updatedAt: now })
        .onConflictDoUpdate({ target: syncState.accountId, set: { authHalted: true, updatedAt: now } });
      return { kind: 'recovered' };
    });
  }

  async resetAuth(accountKey: string, options?: ResetOptions): Promise<{ readonly kind: 'reset' } | AccountFailure> {
    const policy = options?.discardSession === true ? 'discard' : 'discardUnreadable';
    return this.#withAccount<{ readonly kind: 'reset' }>(accountKey, null, policy, async ({ state, commit }, sessionDiscarded) => {
      if (state.authHalted || sessionDiscarded) await commit({ ...state, authHalted: false, session: null });
      return { kind: 'reset' };
    });
  }
}
