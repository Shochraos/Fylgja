import type { BookedBalance, Booking, ClosingBalance, FailureReason, PendingEntry } from './fints/types';

export interface DateRange {
  readonly from: string;
  readonly to: string;
}

export interface BookingOccurrence {
  readonly text: string;
  readonly reference: string | null;
}

export interface BookingEvidence {
  readonly date: string;
  readonly key: string;
  readonly occurrences: readonly BookingOccurrence[];
}

export interface CommittedState {
  readonly window: DateRange;
  readonly through: string;
  readonly rows: readonly BookingEvidence[];
  readonly balance: { readonly amountMinor: string; readonly currency: string; readonly observedAt: string };
}

export interface AccountState {
  readonly authHalted: boolean;
  readonly session: string | null;
  readonly committed: CommittedState | null;
}

export interface StoredBooking extends Booking {
  readonly id: string;
  readonly matchKey: string;
  readonly occurrence: number;
  readonly textDigest: string;
  readonly referenceDigest: string | null;
}

export interface Delivery {
  readonly bookings: readonly StoredBooking[];
  readonly balance?: BookedBalance;
  readonly added: number;
  readonly pending?: readonly PendingEntry[];
  readonly closingBalance?: ClosingBalance;
}

export interface AccountTransaction {
  readonly state: AccountState;
  commit(next: AccountState, delivery?: Delivery): Promise<void>;
}

export type StoreFailure = { readonly kind: 'busy' } | { readonly kind: 'failed'; readonly reason: FailureReason };
export type AccountFailure = StoreFailure | { readonly kind: 'recoveryRequired'; readonly reason: FailureReason };
export type ResetOptions = { readonly discardSession?: true };
export type RecoveryResult = { readonly kind: 'recovered' } | { readonly kind: 'notNeeded' } | StoreFailure;

export interface LoginState {
  readonly authHalted: boolean;
  readonly session: string | null;
}

export interface LoginTransaction {
  readonly state: LoginState;
  readonly interrupted: boolean;
  openJournal(): Promise<void>;
  commit(next: LoginState): Promise<void>;
  saveSession(session: string): Promise<'saved' | 'halted'>;
}

export interface AccountRunOptions {
  readonly kind: 'import';
}

export interface AccountStore {
  withAccount<R>(
    accountKey: string,
    window: DateRange | null,
    op: (tx: AccountTransaction) => Promise<R>,
    options?: AccountRunOptions,
  ): Promise<R | AccountFailure>;
}

export interface LoginStore {
  withLogin<R>(loginKey: string, op: (tx: LoginTransaction) => Promise<R>): Promise<R | StoreFailure>;
  resetAuth(loginKey: string, options?: ResetOptions): Promise<{ readonly kind: 'reset' } | AccountFailure>;
  recoverInterruptedRun(loginKey: string, acknowledgement: { readonly acknowledgeUnknownOutcome: true }): Promise<RecoveryResult>;
}

export type BankStore = AccountStore & LoginStore;
