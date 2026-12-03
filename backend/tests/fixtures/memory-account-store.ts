import type {
  AccountFailure,
  AccountState,
  AccountStore,
  AccountTransaction,
  DateRange,
  Delivery,
  RecoveryResult,
  StoredBooking,
  StoreFailure,
} from '../../src/banking/account-store';
import { ValidationError } from '../../src/banking/fints/checks';
import type { FailureReason } from '../../src/banking/fints/types';
import { isAccountKey } from '../../src/banking/state-values';
import { evidenceRows, isDelivery, isNextState, isWindow, sameCommitted, sameState } from '../../src/storage/account-store-checks';

export type CommitFailure = 'rejected' | 'lost';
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
  checkpoint: { readonly window: DateRange; readonly through: string } | null;
  bookings: Map<string, StoredBooking>;
  balances: MemoryBalance[];
  runs: MemoryRun[];
}

interface Staged {
  readonly data: Omit<MemoryAccountData, 'held' | 'runs'>;
  readonly result: RunResult;
}

type Outcome = Staged | 'rejected';

export function emptyAccountData(): MemoryAccountData {
  return { held: false, authHalted: false, session: null, checkpoint: null, bookings: new Map(), balances: [], runs: [] };
}

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

function loadState(data: Staged['data']): AccountState {
  if (data.checkpoint === null) return { authHalted: data.authHalted, session: data.session, committed: null };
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
    session: data.session,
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
  readonly #accountKey: string;
  readonly #currency: string;
  readonly #failures: CommitFailure[] = [];

  constructor(accountKey: string, data: MemoryAccountData = emptyAccountData(), currency = 'EUR') {
    this.#accountKey = accountKey;
    this.data = data;
    this.#currency = currency;
  }

  failNextCommit(failure: CommitFailure = 'rejected'): void {
    this.#failures.push(failure);
  }

  reopen(): MemoryAccountStore {
    return new MemoryAccountStore(this.#accountKey, this.data, this.#currency);
  }

  state(): AccountState {
    return loadState(this.data);
  }

  #precheck(accountKey: string): StoreFailure | undefined {
    if (!isAccountKey(accountKey)) return failed('invalidWindow');
    if (accountKey !== this.#accountKey) return failed('accountKeyMismatch');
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

  async #stage(state: AccountState, next: AccountState, delivery: Delivery | undefined): Promise<Outcome> {
    await Promise.resolve();
    if (delivery !== undefined) this.attempts.push(delivery);
    const failure = this.#failures.shift();
    if (failure === 'lost') throw new ValidationError('stateWriteFailed');
    if (failure === 'rejected' || !isNextState(next)) return 'rejected';
    const bookings = new Map(this.data.bookings);
    const balances = [...this.data.balances];
    if (delivery === undefined) {
      if (!sameCommitted(next.committed, state.committed)) return 'rejected';
    } else {
      if (next.committed === null || !isDelivery(delivery, this.#currency)) return 'rejected';
      const taken = new Map([...bookings.values()].map((booking) => [`${booking.matchKey}/${booking.occurrence}`, booking.id]));
      for (const booking of delivery.bookings) {
        const slot = `${booking.matchKey}/${booking.occurrence}`;
        if ((taken.get(slot) ?? booking.id) !== booking.id) return 'rejected';
        const previous = bookings.get(booking.id);
        if (previous && (previous.matchKey !== booking.matchKey || previous.occurrence !== booking.occurrence)) return 'rejected';
        taken.set(slot, booking.id);
        bookings.set(booking.id, Object.freeze({ ...booking }));
      }
      const { amountMinor, currency, observedAt } = delivery.balance;
      balances.push({ amountMinor, currency, observedAt: new Date(observedAt).toISOString() });
    }
    const committed = next.committed;
    const data = {
      authHalted: next.authHalted,
      session: next.session,
      checkpoint: committed === null ? null : { window: { ...committed.window }, through: committed.through },
      bookings,
      balances,
    };
    try {
      if (!sameState(loadState(data), next)) return 'rejected';
    } catch {
      return 'rejected';
    }
    if (delivery !== undefined) this.deliveries.push(delivery);
    return { data, result: delivery === undefined ? 'stateUpdated' : 'complete' };
  }

  async withAccount<R>(
    accountKey: string,
    window: DateRange | null,
    op: (tx: AccountTransaction) => Promise<R>,
  ): Promise<R | AccountFailure> {
    const rejected = this.#precheck(accountKey) ?? (isWindow(window) ? undefined : failed('invalidWindow'));
    if (rejected) return rejected;
    return this.#locked<R | AccountFailure>(async () => {
      if (this.data.runs.some((run) => run.result === null)) return { kind: 'recoveryRequired', reason: 'interruptedRun' };
      let state: AccountState;
      try {
        state = loadState(this.data);
      } catch {
        return failed('stateUnreadable');
      }
      const run: MemoryRun | undefined = window === null ? undefined : { window: { ...window }, result: null };
      if (run) this.data.runs.push(run);

      let active = true;
      let settled = false;
      let attempt: Promise<Outcome> | undefined;
      const commit = (next: AccountState, delivery?: Delivery): Promise<void> => {
        if (!active || attempt) return Promise.reject(new ValidationError('stateWriteFailed'));
        const current = this.#stage(state, next, delivery);
        attempt = current;
        current.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        return current.then((outcome) => {
          if (outcome === 'rejected') throw new ValidationError('stateWriteFailed');
        });
      };
      let result: { readonly value: R } | undefined;
      try {
        result = { value: await op(Object.freeze({ state, commit })) };
      } catch {
        result = undefined;
      }
      active = false;
      const observed = settled;
      const outcome = attempt === undefined ? undefined : await attempt.catch(() => 'lost' as const);
      if (result === undefined || outcome === 'lost' || (outcome === 'rejected' && !observed)) return failed('stateWriteFailed');
      if (outcome !== undefined && outcome !== 'rejected') Object.assign(this.data, outcome.data);
      if (run) run.result = outcome === undefined ? 'noChange' : outcome === 'rejected' ? 'rejected' : outcome.result;
      return result.value;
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

  async resetAuth(accountKey: string): Promise<{ readonly kind: 'reset' } | AccountFailure> {
    return this.withAccount<{ readonly kind: 'reset' }>(accountKey, null, async ({ state, commit }) => {
      if (state.authHalted) await commit({ ...state, authHalted: false, session: null });
      return { kind: 'reset' };
    });
  }
}
