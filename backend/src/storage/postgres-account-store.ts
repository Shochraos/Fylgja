import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  AccountFailure,
  AccountState,
  AccountTransaction,
  BankStore,
  CommittedState,
  DateRange,
  Delivery,
  LoginState,
  LoginTransaction,
  RecoveryResult,
  ResetOptions,
  StoreFailure,
} from '../banking/account-store';
import {
  type CheckedDelivery,
  evidenceRows,
  isDelivery,
  isLoginState,
  isNextState,
  isWindow,
  type LoginProfile,
  loginProfile,
  resultReason,
  type StoreAccount,
  sameCommitted,
  sameLoginState,
  sameState,
  storeFailureReason,
} from '../banking/account-store-checks';
import { type CommitAttempt, runWithSingleCommit } from '../banking/commit-outcome';
import { requireValid } from '../banking/fints/checks';
import type { FailureReason } from '../banking/fints/types';
import { isAccountKey, isCurrency, isSession } from '../banking/state-values';
import type { Database } from './database';
import { accounts, balanceSnapshots, bankLogins, bookings, syncRuns, syncState } from './schema';
import { openSession, sealSession } from './session-cipher';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Stage = { current: 'read' | 'write' };
type SessionPolicy = 'open' | 'discardUnreadable' | 'discard';
type LoginWrite = { readonly kind: 'state'; readonly next: LoginState } | { readonly kind: 'session'; readonly session: string };
type Saved = 'saved' | 'halted';
interface Target {
  readonly loginLock: boolean;
  readonly account?: StoreAccount;
}
interface Ids {
  readonly loginId: string;
  readonly accountId: string;
}

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

export class PostgresAccountStore implements BankStore {
  readonly #db: Database;
  readonly #key: CryptoKey;
  readonly #profile: LoginProfile;
  readonly #accountIds = new Map<string, Promise<string>>();
  #loginId: Promise<string> | undefined;
  #loginDepth = 0;

  constructor(db: Database, sessionKey: CryptoKey, accounts: StoreAccount | readonly StoreAccount[], loginBankCode?: string) {
    this.#db = db;
    this.#key = sessionKey;
    this.#profile = loginProfile(accounts, loginBankCode);
  }

  #precheck(accountKey: string): StoreFailure | undefined {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (!this.#profile.valid) return failed('invalidProfile');
    if (!this.#account(accountKey)) return failed('accountKeyMismatch');
    return undefined;
  }

  #loginPrecheck(loginKey: string): StoreFailure | undefined {
    if (!isAccountKey(loginKey)) return failed('invalidWindow');
    if (!this.#profile.valid) return failed('invalidProfile');
    if (loginKey !== this.#profile.loginKey) return failed('accountKeyMismatch');
    return undefined;
  }

  #account(accountKey: string): StoreAccount | undefined {
    return this.#profile.accounts.find((account) => account.accountKey === accountKey);
  }

  #ensureLogin(): Promise<string> {
    this.#loginId ??= this.#upsertLogin().catch((error: unknown) => {
      this.#loginId = undefined;
      throw error;
    });
    return this.#loginId;
  }

  async #upsertLogin(): Promise<string> {
    const { loginKey } = this.#profile;
    await this.#db
      .insert(bankLogins)
      .values({ loginKey, bankCode: loginKey, updatedAt: new Date() })
      .onConflictDoNothing({ target: bankLogins.loginKey });
    const [row] = await this.#db
      .select({ id: bankLogins.id, bankCode: bankLogins.bankCode })
      .from(bankLogins)
      .where(eq(bankLogins.loginKey, loginKey));
    requireValid(row && row.bankCode === loginKey, 'accountKeyMismatch');
    return row.id;
  }

  #ensureAccount(account: StoreAccount, loginId: string): Promise<string> {
    let id = this.#accountIds.get(account.accountKey);
    if (id === undefined) {
      id = this.#upsertAccount(account, loginId).catch((error: unknown) => {
        this.#accountIds.delete(account.accountKey);
        throw error;
      });
      this.#accountIds.set(account.accountKey, id);
    }
    return id;
  }

  async #upsertAccount(account: StoreAccount, loginId: string): Promise<string> {
    const { accountKey, bankCode, iban, currency } = account;
    await this.#db
      .insert(accounts)
      .values({ accountKey, bankCode, iban, currency, loginId, createdAt: new Date() })
      .onConflictDoNothing({ target: accounts.accountKey });
    const [row] = await this.#db.select().from(accounts).where(eq(accounts.accountKey, accountKey));
    requireValid(
      row && row.bankCode === bankCode && row.iban === iban && row.currency === currency && row.loginId === loginId,
      'accountKeyMismatch',
    );
    return row.id;
  }

  async #tryLock(tx: Transaction, query: ReturnType<typeof sql>): Promise<boolean> {
    const rows = (await tx.execute(query)) as unknown as readonly { locked: unknown }[];
    requireValid(rows.length === 1, 'stateUnreadable');
    return rows[0]?.locked === true;
  }

  async #locked<R>(target: Target, operation: (tx: Transaction, ids: Ids, stage: Stage) => Promise<R>): Promise<R | StoreFailure> {
    const stage: Stage = { current: 'read' };
    let running: Promise<unknown> | undefined;
    try {
      const loginId = await this.#ensureLogin();
      if (!target.account) for (const account of this.#profile.accounts) await this.#ensureAccount(account, loginId);
      const accountId = target.account ? await this.#ensureAccount(target.account, loginId) : '';
      return await this.#db.transaction(
        async (tx) => {
          const loginLock = () => sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker-login:' || login_key, 0)) as locked
            from bank_logins where id = ${loginId}`;
          if (target.loginLock && !(await this.#tryLock(tx, loginLock()))) return { kind: 'busy' } as const;
          const accountLock = () => sql`select pg_try_advisory_xact_lock(hashtextextended('finance-tracker:' || account_key, 0)) as locked
            from accounts where id = ${accountId}`;
          if (target.account && !(await this.#tryLock(tx, accountLock()))) return { kind: 'busy' } as const;
          await tx.execute(sql`set local idle_in_transaction_session_timeout = '10min'`);
          await tx.execute(sql`select set_config('transaction_timeout', '0', true) from pg_settings where name = 'transaction_timeout'`);
          const current = operation(tx, { loginId, accountId }, stage);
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

  #loginAccounts(tx: Transaction, loginId: string) {
    return tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.loginId, loginId));
  }

  async #hasUnfinishedLoginRun(tx: Transaction, loginId: string): Promise<boolean> {
    const rows = await tx
      .select({ id: syncRuns.id })
      .from(syncRuns)
      .where(and(inArray(syncRuns.accountId, this.#loginAccounts(tx, loginId)), isNull(syncRuns.finishedAt)))
      .limit(1);
    return rows.length > 0;
  }

  async #loadLogin(tx: Transaction, loginId: string, policy: SessionPolicy = 'open'): Promise<LoginState & { readonly stored: boolean }> {
    const [row] = await tx
      .select({ authHalted: bankLogins.authHalted, sessionCiphertext: bankLogins.sessionCiphertext })
      .from(bankLogins)
      .where(eq(bankLogins.id, loginId));
    requireValid(row, 'stateUnreadable');
    let session: string | null = null;
    if (row.sessionCiphertext !== null && policy !== 'discard') {
      const opened = await openSession(this.#key, this.#profile.loginKey, row.sessionCiphertext);
      requireValid(opened.kind !== 'unknownFormat', 'sessionFormatUnknown');
      const readable = opened.kind === 'opened' && isSession(opened.session);
      requireValid(readable || policy === 'discardUnreadable', 'sessionUnreadable');
      session = readable ? opened.session : null;
    }
    return { authHalted: row.authHalted, session, stored: row.sessionCiphertext !== null };
  }

  async #load(tx: Transaction, ids: Ids, account: StoreAccount): Promise<AccountState> {
    const { authHalted, session } = await this.#loadLogin(tx, ids.loginId);
    return { authHalted, session, committed: await this.#loadCommitted(tx, ids.accountId, account) };
  }

  async #loadCommitted(tx: Transaction, accountId: string, account: StoreAccount): Promise<CommittedState | null> {
    const [row] = await tx.select().from(syncState).where(eq(syncState.accountId, accountId));
    if (!row) return null;
    const { windowFrom, windowTo, through } = row;
    if (through === null) {
      requireValid(windowFrom === null && windowTo === null, 'stateUnreadable');
      return null;
    }
    requireValid(windowFrom !== null && windowTo !== null, 'stateUnreadable');
    const [snapshot] = await tx
      .select()
      .from(balanceSnapshots)
      .where(eq(balanceSnapshots.accountId, accountId))
      .orderBy(desc(balanceSnapshots.id))
      .limit(1);
    requireValid(snapshot && isCurrency(snapshot.currency) && snapshot.currency === account.currency, 'stateUnreadable');
    const rows = evidenceRows(await this.#loadEvidence(tx, accountId), through);
    requireValid(rows, 'stateUnreadable');
    return {
      window: { from: windowFrom, to: windowTo },
      through,
      rows,
      balance: {
        amountMinor: snapshot.amountMinor.toString(),
        currency: snapshot.currency,
        observedAt: snapshot.observedAt.toISOString(),
      },
    };
  }

  async #checkEvidence(tx: Transaction): Promise<void> {
    for (const account of this.#profile.accounts) {
      const accountId = await this.#accountIds.get(account.accountKey);
      requireValid(accountId !== undefined, 'stateUnreadable');
      await this.#loadCommitted(tx, accountId, account);
    }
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

  async #commit(
    tx: Transaction,
    ids: Ids,
    account: StoreAccount,
    runId: number | null,
    state: AccountState,
    next: AccountState,
    delivery?: Delivery,
  ) {
    requireValid(isNextState(next), 'stateWriteFailed');
    if (delivery === undefined) {
      requireValid(sameCommitted(next.committed, state.committed), 'stateWriteFailed');
    } else {
      requireValid(runId !== null && next.committed !== null && isDelivery(delivery, account.currency), 'stateWriteFailed');
      await this.#writeDelivery(tx, ids.accountId, runId, delivery);
    }
    await this.#writeLogin(tx, ids.loginId, next);
    await this.#writeState(tx, ids.accountId, next);
    requireValid(sameState(await this.#load(tx, ids, account), next), 'stateWriteFailed');
    if (runId !== null) await this.#finishRun(tx, runId, delivery ? 'complete' : 'stateUpdated', delivery ? delivery.added : null, null);
  }

  async #savepoint<T>(tx: Transaction, write: (savepoint: Transaction) => Promise<T>): Promise<CommitAttempt<T>> {
    try {
      return { kind: 'committed', staged: await tx.transaction(write) };
    } catch {
      return tx.execute(sql`select 1`).then(
        () => ({ kind: 'rejected' }) as const,
        () => ({ kind: 'lost' }) as const,
      );
    }
  }

  #attempt(
    tx: Transaction,
    ids: Ids,
    account: StoreAccount,
    runId: number | null,
    state: AccountState,
    next: AccountState,
    delivery?: Delivery,
  ): Promise<CommitAttempt<{ readonly stateOnly: boolean }>> {
    return this.#savepoint(tx, async (savepoint) => {
      await this.#commit(savepoint, ids, account, runId, state, next, delivery);
      return { stateOnly: delivery === undefined };
    });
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

  async #writeLogin(tx: Transaction, loginId: string, next: LoginState): Promise<void> {
    const sessionCiphertext = next.session === null ? null : await sealSession(this.#key, this.#profile.loginKey, next.session);
    const written = await tx
      .update(bankLogins)
      .set({ authHalted: next.authHalted, sessionCiphertext, updatedAt: new Date() })
      .where(eq(bankLogins.id, loginId))
      .returning({ id: bankLogins.id });
    requireValid(written.length === 1, 'stateWriteFailed');
  }

  async #writeState(tx: Transaction, accountId: string, next: AccountState): Promise<void> {
    const state = {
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

  async #writeSession(tx: Transaction, loginId: string, session: string): Promise<Saved> {
    requireValid(isSession(session), 'stateWriteFailed');
    const [row] = await tx.select({ authHalted: bankLogins.authHalted }).from(bankLogins).where(eq(bankLogins.id, loginId)).for('update');
    requireValid(row, 'stateWriteFailed');
    if (row.authHalted) return 'halted';
    const sessionCiphertext = await sealSession(this.#key, this.#profile.loginKey, session);
    await tx.update(bankLogins).set({ sessionCiphertext, updatedAt: new Date() }).where(eq(bankLogins.id, loginId));
    requireValid(sameLoginState(await this.#loadLogin(tx, loginId), { authHalted: false, session }), 'stateWriteFailed');
    return 'saved';
  }

  #attemptLogin(tx: Transaction, loginId: string, write: LoginWrite): Promise<CommitAttempt<Saved>> {
    return this.#savepoint(tx, async (savepoint) => {
      if (write.kind === 'session') return this.#writeSession(savepoint, loginId, write.session);
      requireValid(isLoginState(write.next), 'stateWriteFailed');
      await this.#writeLogin(savepoint, loginId, write.next);
      requireValid(sameLoginState(await this.#loadLogin(savepoint, loginId), write.next), 'stateWriteFailed');
      return 'saved';
    });
  }

  withAccount<R>(accountKey: string, window: DateRange | null, op: (tx: AccountTransaction) => Promise<R>): Promise<R | AccountFailure> {
    const rejected = this.#precheck(accountKey) ?? (isWindow(window) ? undefined : failed('invalidWindow'));
    if (rejected) return Promise.resolve(rejected);
    const account = this.#account(accountKey) as StoreAccount;
    return this.#locked<R | AccountFailure>({ loginLock: this.#loginDepth === 0, account }, async (tx, ids, stage) => {
      if (await this.#hasUnfinishedRun(tx, ids.accountId)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
      const state = await this.#load(tx, ids, account);
      stage.current = 'write';
      const runId = window === null ? null : await this.#startRun(ids.accountId, window);

      const { value, outcome } = await runWithSingleCommit(
        (commit) => op(Object.freeze({ state, commit })),
        (next, delivery) => this.#attempt(tx, ids, account, runId, state, next, delivery),
      );
      if (runId === null) return value;
      if (outcome.kind !== 'committed')
        await this.#finishRun(tx, runId, outcome.kind === 'none' ? 'noChange' : 'rejected', null, resultReason(value));
      else if (outcome.staged.stateOnly)
        await tx.transaction((savepoint) => this.#recordReason(savepoint, runId, resultReason(value))).catch(() => {});
      return value;
    });
  }

  withLogin<R>(loginKey: string, op: (tx: LoginTransaction) => Promise<R>): Promise<R | StoreFailure> {
    return this.#withLogin(loginKey, 'open', (tx) => op(tx));
  }

  async #withLogin<R>(
    loginKey: string,
    policy: SessionPolicy,
    op: (tx: LoginTransaction, sessionDiscarded: boolean) => Promise<R>,
    whenInterrupted?: R,
  ): Promise<R | StoreFailure> {
    const rejected = this.#loginPrecheck(loginKey);
    if (rejected) return rejected;
    return this.#locked<R>({ loginLock: true }, async (tx, { loginId }, stage) => {
      const interrupted = await this.#hasUnfinishedLoginRun(tx, loginId);
      if (interrupted && whenInterrupted !== undefined) return whenInterrupted;
      const { stored, ...state } = await this.#loadLogin(tx, loginId, policy);
      if (policy !== 'open') await this.#checkEvidence(tx);
      const sessionDiscarded = stored && state.session === null;
      stage.current = 'write';
      let saved: Saved = 'saved';
      this.#loginDepth += 1;
      try {
        const { value } = await runWithSingleCommit<R, Saved, LoginWrite, never>(
          (write) =>
            op(
              Object.freeze({
                state: Object.freeze(state),
                interrupted,
                commit: (next: LoginState) => write({ kind: 'state', next }),
                saveSession: async (session: string) => {
                  await write({ kind: 'session', session });
                  return saved;
                },
              }),
              sessionDiscarded,
            ),
          async (write) => {
            const attempt = await this.#attemptLogin(tx, loginId, write);
            if (attempt.kind === 'committed') saved = attempt.staged;
            return attempt;
          },
        );
        return value;
      } finally {
        this.#loginDepth -= 1;
      }
    });
  }

  async recoverInterruptedRun(loginKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(loginKey)) return failed('invalidWindow');
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return failed('recoveryAcknowledgementRequired');
    const rejected = this.#loginPrecheck(loginKey);
    if (rejected) return rejected;
    return this.#locked<RecoveryResult>({ loginLock: true }, async (tx, { loginId }, stage) => {
      stage.current = 'write';
      const now = new Date();
      const interrupted = await tx
        .update(syncRuns)
        .set({ finishedAt: now, result: 'interrupted', reason: 'interruptedRun' })
        .where(and(inArray(syncRuns.accountId, this.#loginAccounts(tx, loginId)), isNull(syncRuns.finishedAt)))
        .returning({ id: syncRuns.id });
      if (interrupted.length === 0) return { kind: 'notNeeded' };
      const halted = await tx
        .update(bankLogins)
        .set({ authHalted: true, updatedAt: now })
        .where(eq(bankLogins.id, loginId))
        .returning({ id: bankLogins.id });
      requireValid(halted.length === 1, 'stateWriteFailed');
      return { kind: 'recovered' };
    });
  }

  async resetAuth(loginKey: string, options?: ResetOptions): Promise<{ readonly kind: 'reset' } | AccountFailure> {
    const policy = options?.discardSession === true ? 'discard' : 'discardUnreadable';
    return this.#withLogin<{ readonly kind: 'reset' } | AccountFailure>(
      loginKey,
      policy,
      async (tx, sessionDiscarded) => {
        if (tx.state.authHalted || sessionDiscarded) await tx.commit({ authHalted: false, session: null });
        return { kind: 'reset' };
      },
      { kind: 'recoveryRequired', reason: 'interruptedRun' },
    );
  }
}
