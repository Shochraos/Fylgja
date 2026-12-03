import type {
  AccountFailure,
  AccountState,
  AccountStore,
  AccountTransaction,
  DateRange,
  Delivery,
  RecoveryResult,
  ResetOptions,
  StoredBooking,
  StoreFailure,
} from '../../src/banking/account-store';
import {
  evidenceRows,
  isDelivery,
  isNextState,
  isProfile,
  isWindow,
  type StoreAccount,
  sameCommitted,
  sameState,
  storeFailureReason,
} from '../../src/banking/account-store-checks';
import { type CommitAttempt, runWithSingleCommit } from '../../src/banking/commit-outcome';
import { ValidationError } from '../../src/banking/fints/checks';
import type { FailureReason } from '../../src/banking/fints/types';
import { isAccountKey } from '../../src/banking/state-values';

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

export interface MemoryAccountData {
  held: boolean;
  authHalted: boolean;
  session: string | null;
  sessionKey: string | null;
  checkpoint: { readonly window: DateRange; readonly through: string } | null;
  bookings: Map<string, MemoryBooking>;
  balances: MemoryBalance[];
  runs: MemoryRun[];
}

interface Staged {
  readonly data: Omit<MemoryAccountData, 'held' | 'runs'>;
  readonly result: RunResult;
}

const defaultProfile = { bankCode: '50010517', iban: 'DE02500105170000000000', currency: 'EUR' } as const;
const defaultSessionKey = 'memory-session-key';

type SessionPolicy = 'open' | 'discardUnreadable' | 'discard';

export function emptyAccountData(): MemoryAccountData {
  return { held: false, authHalted: false, session: null, sessionKey: null, checkpoint: null, bookings: new Map(), balances: [], runs: [] };
}

function withoutText(booking: MemoryBooking): MemoryBooking {
  const { description: _description, bankReference: _bankReference, ...rest } = booking;
  return rest;
}

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

function loadState(data: Staged['data'], sessionKey: string, policy: SessionPolicy = 'open'): AccountState {
  const readable = data.session === null || data.sessionKey === sessionKey;
  if (!readable && policy === 'open') throw new ValidationError('sessionUnreadable');
  const session = readable && policy !== 'discard' ? data.session : null;
  if (data.checkpoint === null) return { authHalted: data.authHalted, session, committed: null };
  const latest = data.balances.at(-1);
  const rows = evidenceRows(
    [...data.bookings.values()]
      .sort((a, b) => (a.matchKey === b.matchKey ? a.occurrence - b.occurrence : a.matchKey < b.matchKey ? -1 : 1))
      .map(({ bookingDate, matchKey, occurrence, textDigest, referenceDigest }) => ({
        date: bookingDate,
        key: matchKey,
        occurrence,
        text: textDigest,
        reference: referenceDigest,
      })),
    data.checkpoint.through,
  );
  if (!latest || !rows) throw new ValidationError('stateUnreadable');
  return {
    authHalted: data.authHalted,
    session,
    committed: {
      window: { ...data.checkpoint.window },
      through: data.checkpoint.through,
      rows,
      balance: { amountMinor: latest.amountMinor.toString(), currency: latest.currency, observedAt: latest.observedAt },
    },
  };
}

export class MemoryAccountStore implements AccountStore {
  readonly data: MemoryAccountData;
  readonly attempts: Delivery[] = [];
  readonly deliveries: Delivery[] = [];
  readonly #account: StoreAccount;
  readonly #sessionKey: string;
  readonly #failures: CommitFailure[] = [];

  constructor(account: string | StoreAccount, data: MemoryAccountData = emptyAccountData(), sessionKey = defaultSessionKey) {
    this.#account = Object.freeze(typeof account === 'string' ? { accountKey: account, ...defaultProfile } : { ...account });
    this.data = data;
    this.#sessionKey = sessionKey;
  }

  failNextCommit(failure: CommitFailure = 'rejected'): void {
    this.#failures.push(failure);
  }

  reopen(): MemoryAccountStore {
    return new MemoryAccountStore(this.#account, this.data, this.#sessionKey);
  }

  state(): AccountState {
    return loadState(this.data, this.#sessionKey);
  }

  #precheck(accountKey: string): StoreFailure | undefined {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (!isProfile(this.#account)) return failed('invalidProfile');
    if (accountKey !== this.#account.accountKey) return failed('accountKeyMismatch');
    return undefined;
  }

  async #locked<R>(operation: () => Promise<R>): Promise<R | StoreFailure> {
    if (this.data.held) return { kind: 'busy' };
    this.data.held = true;
    try {
      return await operation();
    } finally {
      this.data.held = false;
    }
  }

  #upsert(bookings: Map<string, MemoryBooking>, delivery: Delivery, runId: number): boolean {
    const taken = new Map([...bookings.values()].map((booking) => [`${booking.matchKey}/${booking.occurrence}`, booking.id]));
    for (const booking of delivery.bookings) {
      const previous = bookings.get(booking.id);
      const { description, bankReference, textDigest, referenceDigest } = booking;
      const stored: MemoryBooking = previous
        ? Object.freeze({
            ...withoutText(previous),
            ...(description === undefined ? {} : { description }),
            ...(bankReference === undefined ? {} : { bankReference }),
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

  async #stage(
    state: AccountState,
    runId: number | null,
    next: AccountState,
    delivery: Delivery | undefined,
  ): Promise<CommitAttempt<Staged>> {
    await Promise.resolve();
    if (delivery !== undefined) this.attempts.push(delivery);
    const failure = this.#failures.shift();
    if (failure === 'lost') return { kind: 'lost' };
    const rejected = { kind: 'rejected' } as const;
    if (failure === 'rejected' || !isNextState(next)) return rejected;
    const bookings = new Map(this.data.bookings);
    const balances = [...this.data.balances];
    if (delivery === undefined) {
      if (!sameCommitted(next.committed, state.committed)) return rejected;
    } else {
      if (runId === null || next.committed === null || !isDelivery(delivery, this.#account.currency)) return rejected;
      if (!this.#upsert(bookings, delivery, runId)) return rejected;
      if (delivery.balance !== undefined) {
        const { amountMinor, currency, observedAt } = delivery.balance;
        balances.push({ amountMinor, currency, observedAt: new Date(observedAt).toISOString() });
      }
    }
    const committed = next.committed;
    const data = {
      authHalted: next.authHalted,
      session: next.session,
      sessionKey: next.session === null ? null : this.#sessionKey,
      checkpoint: committed === null ? null : { window: { ...committed.window }, through: committed.through },
      bookings,
      balances,
    };
    try {
      if (!sameState(loadState(data, this.#sessionKey), next)) return rejected;
    } catch {
      return rejected;
    }
    if (delivery !== undefined) this.deliveries.push(delivery);
    return { kind: 'committed', staged: { data, result: delivery === undefined ? 'stateUpdated' : 'complete' } };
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
    return this.#locked<R | AccountFailure>(async () => {
      if (this.data.runs.some((run) => run.result === null)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
      let state: AccountState;
      try {
        state = loadState(this.data, this.#sessionKey, policy);
      } catch (error) {
        return failed(storeFailureReason(error, 'stateUnreadable'));
      }
      const run: MemoryRun | undefined = window === null ? undefined : { window: { ...window }, result: null };
      if (run) this.data.runs.push(run);
      const runId = run ? this.data.runs.length : null;
      try {
        const { value, outcome } = await runWithSingleCommit(
          (commit) => op(Object.freeze({ state, commit }), state.session === null && this.data.session !== null),
          (next, delivery) => this.#stage(state, runId, next, delivery),
        );
        if (outcome.kind === 'committed') Object.assign(this.data, outcome.staged.data);
        if (run) run.result = outcome.kind === 'none' ? 'noChange' : outcome.kind === 'rejected' ? 'rejected' : outcome.staged.result;
        return value;
      } catch (error) {
        return failed(storeFailureReason(error, 'stateWriteFailed'));
      }
    });
  }

  async recoverInterruptedRun(accountKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult> {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (acknowledgement?.acknowledgeUnknownOutcome !== true) return failed('recoveryAcknowledgementRequired');
    const rejected = this.#precheck(accountKey);
    if (rejected) return rejected;
    return this.#locked<RecoveryResult>(async () => {
      const open = this.data.runs.filter((run) => run.result === null);
      if (open.length === 0) return { kind: 'notNeeded' };
      for (const run of open) run.result = 'interrupted';
      this.data.authHalted = true;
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
