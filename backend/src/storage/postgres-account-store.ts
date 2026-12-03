import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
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
  isNextState,
  isWindow,
  type LoginProfile,
  loginProfile,
  resultReason,
  type StoreAccount,
  sameCommitted,
  sameState,
  storeFailureReason,
} from '../banking/account-store-checks';
import { type CommitAttempt, runWithSingleCommit } from '../banking/commit-outcome';
import { requireValid, ValidationError } from '../banking/fints/checks';
import type { FailureReason, PendingEntry } from '../banking/fints/types';
import { LoginScopes, mayOpenJournal, startLoginWrite } from '../banking/login-scope';
import { isAccountKey, isCurrency } from '../banking/state-values';
import type { Database } from './database';
import { type LoadedLogin, LoginRows, type Saved, type SessionPolicy, type Transaction } from './postgres-login-rows';
import { accounts, balanceSnapshots, bankLogins, bookings, pendingBookings, syncRuns, syncState } from './schema';

type Stage = { current: 'read' | 'write' };
type LoginWrite = { readonly kind: 'state'; readonly next: LoginState } | { readonly kind: 'session'; readonly session: string };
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

type PendingRow = Omit<typeof pendingBookings.$inferSelect, 'id' | 'accountId' | 'syncRunId'>;

function samePending(rows: readonly PendingRow[], pending: readonly PendingEntry[]): boolean {
  return (
    rows.length === pending.length &&
    pending.every((entry, index) => {
      const row = rows[index];
      return (
        row !== undefined &&
        row.position === index + 1 &&
        row.amountMinor === entry.amountMinor &&
        row.currency === entry.currency &&
        row.bookingDate === (entry.bookingDate ?? null) &&
        row.valueDate === (entry.valueDate ?? null) &&
        row.description === (entry.description ?? null) &&
        row.bankReference === (entry.bankReference ?? null)
      );
    })
  );
}

export class PostgresAccountStore implements BankStore {
  readonly #db: Database;
  readonly #profile: LoginProfile;
  readonly #accountIds = new Map<string, Promise<string>>();
  readonly #rows: LoginRows;
  readonly #scopes = new LoginScopes();
  #loginId: Promise<string> | undefined;

  constructor(db: Database, sessionKey: CryptoKey, accounts: StoreAccount | readonly StoreAccount[], loginBankCode?: string) {
    this.#db = db;
    this.#profile = loginProfile(accounts, loginBankCode);
    this.#rows = new LoginRows(sessionKey, this.#profile.loginKey);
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
    const [stored] = await this.#db.select({ id: accounts.id }).from(accounts).where(eq(accounts.accountKey, accountKey));
    if (!stored) {
      const sameIban = await this.#db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.loginId, loginId), eq(accounts.iban, iban)))
        .limit(1);
      requireValid(sameIban.length === 0, 'accountKeyMismatch');
      await this.#db
        .insert(accounts)
        .values({ accountKey, bankCode, iban, currency, loginId, createdAt: new Date() })
        .onConflictDoNothing({ target: accounts.accountKey });
    }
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

  async #load(tx: Transaction, ids: Ids, account: StoreAccount): Promise<{ readonly state: AccountState; readonly login: LoadedLogin }> {
    const login = await this.#rows.load(tx, ids.loginId);
    const committed = await this.#loadCommitted(tx, ids.accountId, account);
    return { state: { authHalted: login.authHalted, session: login.session, committed }, login };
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
    loaded: { readonly state: AccountState; readonly login: LoadedLogin },
    next: AccountState,
    delivery?: Delivery,
  ) {
    const { state } = loaded;
    requireValid(isNextState(next), 'stateWriteFailed');
    if (delivery === undefined) {
      requireValid(sameCommitted(next.committed, state.committed), 'stateWriteFailed');
    } else {
      requireValid(runId !== null && next.committed !== null && isDelivery(delivery, account.currency), 'stateWriteFailed');
      await this.#writeDelivery(tx, ids.accountId, runId, delivery);
    }
    await this.#rows.write(tx, ids.loginId, loaded.login, next, false);
    await this.#writeState(tx, ids.accountId, next);
    requireValid(sameState((await this.#load(tx, ids, account)).state, next), 'stateWriteFailed');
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
    loaded: { readonly state: AccountState; readonly login: LoadedLogin },
    next: AccountState,
    delivery?: Delivery,
  ): Promise<CommitAttempt<{ readonly stateOnly: boolean }>> {
    return this.#savepoint(tx, async (savepoint) => {
      await this.#commit(savepoint, ids, account, runId, loaded, next, delivery);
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
    if (delivery.balance !== undefined) {
      const { amountMinor, currency, observedAt } = delivery.balance;
      await tx
        .insert(balanceSnapshots)
        .values({ accountId, kind: 'booked', amountMinor, currency, observedAt: new Date(observedAt), syncRunId: runId });
    }
    if (delivery.pending !== undefined) await this.#replacePending(tx, accountId, runId, delivery.pending);
  }

  async #replacePending(tx: Transaction, accountId: string, runId: number, pending: readonly PendingEntry[]): Promise<void> {
    await tx.delete(pendingBookings).where(eq(pendingBookings.accountId, accountId));
    if (pending.length > 0) {
      await tx.insert(pendingBookings).values(
        pending.map((entry, index) => ({
          accountId,
          syncRunId: runId,
          position: index + 1,
          bookingDate: entry.bookingDate ?? null,
          valueDate: entry.valueDate ?? null,
          amountMinor: entry.amountMinor,
          currency: entry.currency,
          description: entry.description ?? null,
          bankReference: entry.bankReference ?? null,
        })),
      );
    }
    const stored = await tx
      .select({
        position: pendingBookings.position,
        bookingDate: pendingBookings.bookingDate,
        valueDate: pendingBookings.valueDate,
        amountMinor: pendingBookings.amountMinor,
        currency: pendingBookings.currency,
        description: pendingBookings.description,
        bankReference: pendingBookings.bankReference,
      })
      .from(pendingBookings)
      .where(eq(pendingBookings.accountId, accountId))
      .orderBy(asc(pendingBookings.position));
    requireValid(samePending(stored, pending), 'stateWriteFailed');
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

  withAccount<R>(accountKey: string, window: DateRange | null, op: (tx: AccountTransaction) => Promise<R>): Promise<R | AccountFailure> {
    const rejected = this.#precheck(accountKey) ?? (isWindow(window) ? undefined : failed('invalidWindow'));
    if (rejected) return Promise.resolve(rejected);
    const account = this.#account(accountKey) as StoreAccount;
    return this.#scopes.account(async (loginAlive) => {
      if (loginAlive && !(await loginAlive())) return failed('stateWriteFailed');
      const insideLogin = loginAlive !== undefined;
      return this.#locked<R | AccountFailure>({ loginLock: !insideLogin, account }, (tx, ids, stage) =>
        this.#runAccount(tx, ids, stage, account, window, op, insideLogin),
      );
    });
  }

  #interrupted(tx: Transaction, ids: Ids, insideLogin: boolean): Promise<boolean> {
    return insideLogin ? this.#hasUnfinishedRun(tx, ids.accountId) : this.#rows.interrupted(tx, ids.loginId);
  }

  async #runAccount<R>(
    tx: Transaction,
    ids: Ids,
    stage: Stage,
    account: StoreAccount,
    window: DateRange | null,
    op: (tx: AccountTransaction) => Promise<R>,
    insideLogin: boolean,
  ): Promise<R | AccountFailure> {
    if (await this.#interrupted(tx, ids, insideLogin)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
    const loaded = await this.#load(tx, ids, account);
    const { state } = loaded;
    stage.current = 'write';
    const runId = window === null ? null : await this.#startRun(ids.accountId, window);

    const { value, outcome } = await runWithSingleCommit(
      (commit) => op(Object.freeze({ state, commit })),
      (next, delivery) => this.#attempt(tx, ids, account, runId, loaded, next, delivery),
    );
    if (runId === null) return value;
    if (outcome.kind !== 'committed')
      await this.#finishRun(tx, runId, outcome.kind === 'none' ? 'noChange' : 'rejected', null, resultReason(value));
    else if (outcome.staged.stateOnly)
      await tx.transaction((savepoint) => this.#recordReason(savepoint, runId, resultReason(value))).catch(() => {});
    return value;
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
      const interrupted = await this.#rows.interrupted(tx, loginId);
      if (interrupted && whenInterrupted !== undefined) return whenInterrupted;
      const loaded = await this.#rows.load(tx, loginId, interrupted && policy === 'open' ? 'unopened' : policy);
      if (policy !== 'open') await this.#checkEvidence(tx);
      const state: LoginState = Object.freeze({ authHalted: loaded.authHalted, session: loaded.session });
      const sessionDiscarded = loaded.ciphertext !== null && loaded.session === null;
      stage.current = 'write';
      let saved: Saved = 'saved';
      const { value } = await runWithSingleCommit<R, Saved, LoginWrite, never>(
        (write) =>
          this.#scopes.run(
            () =>
              tx.execute(sql`select 1`).then(
                () => true,
                () => false,
              ),
            (scope) =>
              op(
                Object.freeze({
                  state,
                  interrupted,
                  openJournal: async () => {
                    requireValid(!interrupted && mayOpenJournal(scope), 'stateWriteFailed');
                    await this.#rows.openJournal(this.#db, loginId).catch(() => {
                      throw new ValidationError('stateWriteFailed');
                    });
                  },
                  commit: (next: LoginState) =>
                    !interrupted && startLoginWrite(scope)
                      ? write({ kind: 'state', next })
                      : Promise.reject(new ValidationError('stateWriteFailed')),
                  saveSession: async (session: string) => {
                    requireValid(!interrupted && startLoginWrite(scope), 'stateWriteFailed');
                    await write({ kind: 'session', session });
                    return saved;
                  },
                }),
                sessionDiscarded,
              ),
          ),
        async (write) => {
          const attempt = await this.#savepoint(tx, (savepoint) =>
            write.kind === 'session'
              ? this.#rows.saveSession(savepoint, loginId, write.session)
              : this.#rows.commit(savepoint, loginId, loaded, write.next).then(() => 'saved' as const),
          );
          if (attempt.kind === 'committed') saved = attempt.staged;
          return attempt;
        },
      );
      return value;
    });
  }

  async recoverInterruptedRun(loginKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(loginKey)) return failed('invalidWindow');
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return failed('recoveryAcknowledgementRequired');
    const rejected = this.#loginPrecheck(loginKey);
    if (rejected) return rejected;
    return this.#locked<RecoveryResult>({ loginLock: true }, async (tx, { loginId }, stage) => {
      stage.current = 'write';
      return (await this.#rows.recover(tx, loginId)) ? { kind: 'recovered' } : { kind: 'notNeeded' };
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
