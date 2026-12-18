import type {
  AccountFailure,
  AccountRunOptions,
  AccountState,
  AccountTransaction,
  BankStore,
  DateRange,
  Delivery,
  LoginState,
  LoginTransaction,
  RecoveryResult,
  ResetOptions,
  StoredBooking,
  StoreFailure,
} from '../../src/banking/account-store';
import {
  closesOnRunEnd,
  evidenceRows,
  isDelivery,
  isLoginState,
  isNextState,
  isWindow,
  type LoginProfile,
  loginProfile,
  type StoreAccount,
  sameCommitted,
  sameState,
  storeFailureReason,
} from '../../src/banking/account-store-checks';
import { type CommitAttempt, runWithSingleCommit } from '../../src/banking/commit-outcome';
import { ValidationError } from '../../src/banking/fints/checks';
import type { ClosingBalance, FailureReason, PendingEntry } from '../../src/banking/fints/types';
import { LoginScopes, mayOpenJournal, startLoginWrite } from '../../src/banking/login-scope';
import { isAccountKey, isSession } from '../../src/banking/state-values';

export type CommitFailure = 'rejected' | 'lost';
export type MemoryBooking = StoredBooking & { readonly firstSeenRun: number; readonly lastSeenRun: number };
export type RunResult = 'complete' | 'stateUpdated' | 'noChange' | 'rejected' | 'interrupted';

export interface MemoryRun {
  readonly window: DateRange;
  result: RunResult | null;
}

export interface MemoryBalance {
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly observedAt: string;
}

export interface MemoryLoginData {
  readonly loginKey: string;
  held: boolean;
  authHalted: boolean;
  session: string | null;
  sessionKey: string | null;
  journalOpen: boolean;
}

export interface MemoryAccountData {
  held: boolean;
  readonly login: MemoryLoginData;
  readonly iban: string;
  checkpoint: { readonly window: DateRange; readonly through: string } | null;
  bookings: Map<string, MemoryBooking>;
  balances: MemoryBalance[];
  pending: readonly PendingEntry[];
  closingBalances: ClosingBalance[];
  runs: MemoryRun[];
}

export interface MemoryBankData {
  readonly logins: Map<string, MemoryLoginData>;
  readonly accounts: Map<string, MemoryAccountData>;
}

type LoginFields = Pick<MemoryLoginData, 'authHalted' | 'session' | 'sessionKey'>;
type AccountFields = Pick<MemoryAccountData, 'checkpoint' | 'bookings' | 'balances' | 'pending' | 'closingBalances'>;
type LoginWrite = { readonly kind: 'state'; readonly next: LoginState } | { readonly kind: 'session'; readonly session: string };
type Saved = 'saved' | 'halted';

interface Staged {
  readonly login: LoginFields;
  readonly account: AccountFields;
  readonly result: RunResult;
}

interface StagedLogin {
  readonly login: (LoginFields & { readonly journalOpen?: false }) | null;
  readonly saved: Saved;
}

const defaultProfile = { bankCode: '50010517', iban: 'DE02500105170000000000', currency: 'EUR' } as const;
const defaultSessionKey = 'memory-session-key';

type SessionPolicy = 'open' | 'discardUnreadable' | 'discard';

export function emptyBankData(): MemoryBankData {
  return { logins: new Map(), accounts: new Map() };
}

function withoutText(booking: MemoryBooking): MemoryBooking {
  const { description: _description, bankReference: _bankReference, counterparty: _counterparty, ...rest } = booking;
  return rest;
}

function pendingRows(pending: readonly PendingEntry[]): readonly PendingEntry[] {
  return Object.freeze(
    pending.map(({ amountMinor, currency, bookingDate, valueDate, bankReference, description }) =>
      Object.freeze({
        amountMinor,
        currency,
        ...(bookingDate === undefined ? {} : { bookingDate }),
        ...(valueDate === undefined ? {} : { valueDate }),
        ...(bankReference === undefined ? {} : { bankReference }),
        ...(description === undefined ? {} : { description }),
      }),
    ),
  );
}

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

function loadLogin(login: LoginFields, sessionKey: string, policy: SessionPolicy = 'open'): LoginState {
  const readable = login.session === null || login.sessionKey === sessionKey;
  if (!readable && policy === 'open') throw new ValidationError('sessionUnreadable');
  return { authHalted: login.authHalted, session: readable && policy !== 'discard' ? login.session : null };
}

function loadState(login: LoginFields, account: AccountFields, sessionKey: string): AccountState {
  const { authHalted, session } = loadLogin(login, sessionKey);
  if (account.checkpoint === null) return { authHalted, session, committed: null };
  const latest = account.balances.at(-1);
  const rows = evidenceRows(
    [...account.bookings.values()]
      .sort((a, b) => (a.matchKey === b.matchKey ? a.occurrence - b.occurrence : a.matchKey < b.matchKey ? -1 : 1))
      .map(({ bookingDate, matchKey, occurrence, textDigest, referenceDigest }) => ({
        date: bookingDate,
        key: matchKey,
        occurrence,
        text: textDigest,
        reference: referenceDigest,
      })),
    account.checkpoint.through,
  );
  if (!latest || !rows) throw new ValidationError('stateUnreadable');
  return {
    authHalted,
    session,
    committed: {
      window: { ...account.checkpoint.window },
      through: account.checkpoint.through,
      rows,
      balance: { amountMinor: latest.amountMinor.toString(), currency: latest.currency, observedAt: latest.observedAt },
    },
  };
}

function loginFields(login: LoginFields): LoginFields {
  return { authHalted: login.authHalted, session: login.session, sessionKey: login.sessionKey };
}

function sameLoginFields(a: LoginFields, b: LoginFields): boolean {
  return a.authHalted === b.authHalted && a.session === b.session && a.sessionKey === b.sessionKey;
}

function configuredAccounts(accounts: string | StoreAccount | readonly StoreAccount[]): StoreAccount | readonly StoreAccount[] {
  return typeof accounts === 'string' ? { accountKey: accounts, ...defaultProfile } : accounts;
}

export class MemoryAccountStore implements BankStore {
  readonly bank: MemoryBankData;
  readonly attempts: Delivery[] = [];
  readonly deliveries: Delivery[] = [];
  readonly #configured: StoreAccount | readonly StoreAccount[];
  readonly #loginBankCode: string | undefined;
  readonly #profile: LoginProfile;
  readonly #sessionKey: string;
  readonly #failures: CommitFailure[] = [];
  readonly #scopes = new LoginScopes();
  #loginProbeFails = false;

  constructor(
    accounts: string | StoreAccount | readonly StoreAccount[],
    data: MemoryBankData = emptyBankData(),
    sessionKey = defaultSessionKey,
    loginBankCode?: string,
  ) {
    this.#configured = configuredAccounts(accounts);
    this.#loginBankCode = loginBankCode;
    this.#profile = loginProfile(
      this.#configured,
      loginBankCode === undefined ? undefined : { loginKey: loginBankCode, bankCode: loginBankCode },
    );
    this.bank = data;
    this.#sessionKey = sessionKey;
    if (!this.#profile.valid) return;
    const { loginKey } = this.#profile;
    if (!data.logins.has(loginKey))
      data.logins.set(loginKey, { loginKey, held: false, authHalted: false, session: null, sessionKey: null, journalOpen: false });
    for (const { accountKey, iban } of this.#profile.accounts) {
      if (data.accounts.has(accountKey) || this.#loginAccounts().some((account) => account.iban === iban)) continue;
      data.accounts.set(accountKey, {
        held: false,
        login: this.login,
        iban,
        checkpoint: null,
        bookings: new Map(),
        balances: [],
        pending: Object.freeze([]),
        closingBalances: [],
        runs: [],
      });
    }
  }

  get login(): MemoryLoginData {
    const login = this.bank.logins.get(this.#profile.loginKey);
    if (!login) throw new Error('memory login missing');
    return login;
  }

  get data(): MemoryAccountData {
    return this.account(this.#profile.accounts[0]?.accountKey ?? '');
  }

  account(accountKey: string): MemoryAccountData {
    const account = this.bank.accounts.get(accountKey);
    if (!account) throw new Error('memory account missing');
    return account;
  }

  failNextCommit(failure: CommitFailure = 'rejected'): void {
    this.#failures.push(failure);
  }

  failNextLoginProbe(): void {
    this.#loginProbeFails = true;
  }

  async #loginAlive(): Promise<boolean> {
    await Promise.resolve();
    const alive = !this.#loginProbeFails;
    this.#loginProbeFails = false;
    return alive;
  }

  reopen(): MemoryAccountStore {
    return new MemoryAccountStore(this.#configured, this.bank, this.#sessionKey, this.#loginBankCode);
  }

  state(accountKey?: string): AccountState {
    const account = accountKey === undefined ? this.data : this.account(accountKey);
    return loadState(account.login, account, this.#sessionKey);
  }

  #precheck(accountKey: string): StoreFailure | undefined {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (!this.#profile.valid) return failed('invalidProfile');
    const configured = this.#profile.accounts.find((account) => account.accountKey === accountKey);
    if (!configured) return failed('accountKeyMismatch');
    const stored = this.bank.accounts.get(accountKey);
    if (stored?.login !== this.login || stored.iban !== configured.iban) return failed('accountKeyMismatch');
    return undefined;
  }

  #loginPrecheck(loginKey: string): StoreFailure | undefined {
    if (!isAccountKey(loginKey)) return failed('invalidWindow');
    if (!this.#profile.valid) return failed('invalidProfile');
    if (loginKey !== this.#profile.loginKey) return failed('accountKeyMismatch');
    const login = this.login;
    const mismatched = ({ accountKey, iban }: StoreAccount) => {
      const stored = this.bank.accounts.get(accountKey);
      return stored?.login !== login || stored.iban !== iban;
    };
    if (this.#profile.accounts.some(mismatched)) return failed('accountKeyMismatch');
    return undefined;
  }

  async #locked<R>(locks: readonly { held: boolean }[], operation: () => Promise<R>): Promise<R | StoreFailure> {
    if (locks.some((lock) => lock.held)) return { kind: 'busy' };
    for (const lock of locks) lock.held = true;
    try {
      return await operation();
    } finally {
      for (const lock of locks) lock.held = false;
    }
  }

  #upsert(bookings: Map<string, MemoryBooking>, delivery: Delivery, runId: number): boolean {
    const taken = new Map([...bookings.values()].map((booking) => [`${booking.matchKey}/${booking.occurrence}`, booking.id]));
    for (const booking of delivery.bookings) {
      const previous = bookings.get(booking.id);
      const { description, bankReference, counterparty, textDigest, referenceDigest } = booking;
      const stored: MemoryBooking = previous
        ? Object.freeze({
            ...withoutText(previous),
            ...(description === undefined ? {} : { description }),
            ...(bankReference === undefined ? {} : { bankReference }),
            ...(counterparty === undefined ? {} : { counterparty }),
            textDigest,
            referenceDigest,
            lastSeenRun: runId,
          })
        : Object.freeze({ ...booking, firstSeenRun: runId, lastSeenRun: runId });
      const slot = `${stored.matchKey}/${stored.occurrence}`;
      if ((taken.get(slot) ?? stored.id) !== stored.id) return false;
      taken.set(slot, stored.id);
      bookings.set(stored.id, stored);
    }
    return true;
  }

  async #failure(): Promise<CommitAttempt<never> | undefined> {
    await Promise.resolve();
    const failure = this.#failures.shift();
    return failure === undefined ? undefined : { kind: failure };
  }

  async #stage(
    target: MemoryAccountData,
    currency: string,
    loaded: LoginFields,
    state: AccountState,
    runId: number | null,
    next: AccountState,
    delivery: Delivery | undefined,
  ): Promise<CommitAttempt<Staged>> {
    await Promise.resolve();
    if (delivery !== undefined) this.attempts.push(delivery);
    const failure = await this.#failure();
    if (failure) return failure;
    const rejected = { kind: 'rejected' } as const;
    if (!isNextState(next) || !sameLoginFields(target.login, loaded)) return rejected;
    const bookings = new Map(target.bookings);
    const balances = [...target.balances];
    let pending = target.pending;
    const closingBalances = [...target.closingBalances];
    if (delivery === undefined) {
      if (!sameCommitted(next.committed, state.committed)) return rejected;
    } else {
      if (runId === null || next.committed === null || !isDelivery(delivery, currency)) return rejected;
      const run = target.runs[runId - 1];
      if (run === undefined || !closesOnRunEnd(delivery, run.window)) return rejected;
      if (!this.#upsert(bookings, delivery, runId)) return rejected;
      if (delivery.balance !== undefined) {
        const { amountMinor, currency: balanceCurrency, observedAt } = delivery.balance;
        balances.push({ amountMinor, currency: balanceCurrency, observedAt: new Date(observedAt).toISOString() });
      }
      if (delivery.pending !== undefined) pending = pendingRows(delivery.pending);
      if (delivery.closingBalance !== undefined) {
        const { day, amountMinor, currency: closingCurrency } = delivery.closingBalance;
        closingBalances.push(Object.freeze({ day, amountMinor, currency: closingCurrency }));
      }
    }
    const committed = next.committed;
    const login = { authHalted: next.authHalted, session: next.session, sessionKey: next.session === null ? null : this.#sessionKey };
    const account = {
      checkpoint: committed === null ? null : { window: { ...committed.window }, through: committed.through },
      bookings,
      balances,
      pending,
      closingBalances,
    };
    try {
      if (!sameState(loadState(login, account, this.#sessionKey), next)) return rejected;
    } catch {
      return rejected;
    }
    if (delivery !== undefined) this.deliveries.push(delivery);
    return { kind: 'committed', staged: { login, account, result: delivery === undefined ? 'stateUpdated' : 'complete' } };
  }

  async withAccount<R>(
    accountKey: string,
    window: DateRange | null,
    op: (tx: AccountTransaction) => Promise<R>,
    _options?: AccountRunOptions,
  ): Promise<R | AccountFailure> {
    const rejected = this.#precheck(accountKey) ?? (isWindow(window) ? undefined : failed('invalidWindow'));
    if (rejected) return rejected;
    const target = this.account(accountKey);
    const currency = this.#profile.accounts.find((account) => account.accountKey === accountKey)?.currency ?? '';
    return this.#scopes.account(async (loginAlive) => {
      if (loginAlive && !(await loginAlive())) return failed('stateWriteFailed');
      const insideLogin = loginAlive !== undefined;
      return this.#locked<R | AccountFailure>(insideLogin ? [target] : [target.login, target], () =>
        this.#runAccount(target, currency, window, op, insideLogin),
      );
    });
  }

  #interrupted(target: MemoryAccountData, insideLogin: boolean): boolean {
    if (insideLogin) return target.runs.some((run) => run.result === null);
    return this.#loginInterrupted();
  }

  #loginInterrupted(): boolean {
    return this.login.journalOpen || this.#loginAccounts().some((account) => account.runs.some((run) => run.result === null));
  }

  async #runAccount<R>(
    target: MemoryAccountData,
    currency: string,
    window: DateRange | null,
    op: (tx: AccountTransaction) => Promise<R>,
    insideLogin: boolean,
  ): Promise<R | AccountFailure> {
    if (this.#interrupted(target, insideLogin)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
    let state: AccountState;
    const loaded = loginFields(target.login);
    try {
      state = loadState(target.login, target, this.#sessionKey);
    } catch (error) {
      return failed(storeFailureReason(error, 'stateUnreadable'));
    }
    const run: MemoryRun | undefined = window === null ? undefined : { window: { ...window }, result: null };
    if (run) target.runs.push(run);
    const runId = run ? target.runs.length : null;
    try {
      const { value, outcome } = await runWithSingleCommit(
        (commit) => op(Object.freeze({ state, commit })),
        (next, delivery) => this.#stage(target, currency, loaded, state, runId, next, delivery),
      );
      if (outcome.kind === 'committed') {
        Object.assign(target.login, outcome.staged.login);
        Object.assign(target, outcome.staged.account);
      }
      if (run) run.result = outcome.kind === 'none' ? 'noChange' : outcome.kind === 'rejected' ? 'rejected' : outcome.staged.result;
      return value;
    } catch (error) {
      return failed(storeFailureReason(error, 'stateWriteFailed'));
    }
  }

  #checkEvidence(accountKey: string): void {
    loadState({ authHalted: false, session: null, sessionKey: null }, this.account(accountKey), this.#sessionKey);
  }

  #loginAccounts(): MemoryAccountData[] {
    const login = this.login;
    return [...this.bank.accounts.values()].filter((account) => account.login === login);
  }

  async #stageLogin(write: LoginWrite, loaded: LoginFields): Promise<CommitAttempt<StagedLogin>> {
    const failure = await this.#failure();
    if (failure) return failure;
    const rejected = { kind: 'rejected' } as const;
    if (write.kind === 'session') {
      if (!isSession(write.session)) return rejected;
      if (this.login.authHalted) return { kind: 'committed', staged: { login: null, saved: 'halted' } };
      const login = { authHalted: false, session: write.session, sessionKey: this.#sessionKey };
      return { kind: 'committed', staged: { login, saved: 'saved' } };
    }
    if (!isLoginState(write.next) || !sameLoginFields(this.login, loaded)) return rejected;
    const { authHalted, session } = write.next;
    const login = { authHalted, session, sessionKey: session === null ? null : this.#sessionKey, journalOpen: false as const };
    return { kind: 'committed', staged: { login, saved: 'saved' } };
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
    const login = this.login;
    return this.#locked<R | StoreFailure>([login], async () => {
      const interrupted = this.#loginInterrupted();
      if (interrupted && whenInterrupted !== undefined) return whenInterrupted;
      const loaded = loginFields(login);
      let state: LoginState;
      try {
        state =
          interrupted && policy === 'open' ? { authHalted: login.authHalted, session: null } : loadLogin(login, this.#sessionKey, policy);
        if (policy !== 'open') for (const { accountKey } of this.#profile.accounts) this.#checkEvidence(accountKey);
      } catch (error) {
        return failed(storeFailureReason(error, 'stateUnreadable'));
      }
      const sessionDiscarded = login.session !== null && state.session === null;
      let saved: Saved = 'saved';
      try {
        const { value, outcome } = await runWithSingleCommit<R, StagedLogin, LoginWrite, never>(
          (write) =>
            this.#scopes.run(
              () => this.#loginAlive(),
              (scope) =>
                op(
                  Object.freeze({
                    state: Object.freeze(state),
                    interrupted,
                    openJournal: async () => {
                      await Promise.resolve();
                      if (interrupted || !mayOpenJournal(scope)) throw new ValidationError('stateWriteFailed');
                      login.journalOpen = true;
                    },
                    commit: (next: LoginState) =>
                      !interrupted && startLoginWrite(scope)
                        ? write({ kind: 'state', next })
                        : Promise.reject(new ValidationError('stateWriteFailed')),
                    saveSession: async (session: string) => {
                      if (interrupted || !startLoginWrite(scope)) throw new ValidationError('stateWriteFailed');
                      await write({ kind: 'session', session });
                      return saved;
                    },
                  }),
                  sessionDiscarded,
                ),
            ),
          async (write) => {
            const attempt = await this.#stageLogin(write, loaded);
            if (attempt.kind === 'committed') saved = attempt.staged.saved;
            return attempt;
          },
        );
        if (outcome.kind === 'committed' && outcome.staged.login) Object.assign(login, outcome.staged.login);
        return value;
      } catch (error) {
        return failed(storeFailureReason(error, 'stateWriteFailed'));
      }
    });
  }

  async recoverInterruptedRun(loginKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(loginKey)) return failed('invalidWindow');
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return failed('recoveryAcknowledgementRequired');
    const rejected = this.#loginPrecheck(loginKey);
    if (rejected) return rejected;
    const login = this.login;
    return this.#locked<RecoveryResult>([login], async () => {
      const open = this.#loginAccounts().flatMap((account) => account.runs.filter((run) => run.result === null));
      if (open.length === 0 && !login.journalOpen) return { kind: 'notNeeded' };
      for (const run of open) run.result = 'interrupted';
      login.authHalted = true;
      login.journalOpen = false;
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
