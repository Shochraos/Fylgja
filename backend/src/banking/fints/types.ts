export const failureReasons = Object.freeze([
  'invalidProfile',
  'invalidWindow',
  'invalidSession',
  'windowSkipsCheckpoint',
  'accountKeyMismatch',
  'transportFailed',
  'replyMalformed',
  'replyUncorrelated',
  'unexpectedBankAnswer',
  'tooManyExchanges',
  'approvalRequired',
  'loginRejected',
  'initializationRefused',
  'loginReplyUnreadable',
  'accountNotFound',
  'accountNotSupported',
  'ordersUnavailable',
  'lookbackExceeded',
  'statementAccountMismatch',
  'statementSequenceBroken',
  'statementUnbalanced',
  'statementEndNotCovered',
  'bookingInvalid',
  'bookingOutsideWindow',
  'balanceInvalid',
  'balanceBeforeWindowEnd',
  'pendingInvalid',
  'pendingIncomplete',
  'readResultInvalid',
  'readerThrew',
  'deliveryFailed',
  'stateUnreadable',
  'stateWriteFailed',
  'sessionUnreadable',
  'sessionFormatUnknown',
  'unexpectedError',
  'committedBookingMissing',
  'referenceReused',
  'interruptedRun',
  'recoveryAcknowledgementRequired',
] as const);

export type FailureReason = (typeof failureReasons)[number];

export function isFailureReason(value: unknown): value is FailureReason {
  return failureReasons.some((reason) => reason === value);
}

export interface Money {
  readonly amountMinor: bigint;
  readonly currency: string;
}

export interface Booking extends Money {
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly entryStatus: 'booked' | 'pending';
  readonly bankReference?: string;
  readonly description?: string;
}

export interface PendingEntry extends Money {
  readonly bookingDate?: string;
  readonly valueDate?: string;
  readonly bankReference?: string;
  readonly description?: string;
}

export interface BookedBalance extends Money {
  readonly kind: 'booked';
  readonly observedAt: string;
}

export interface ReadWindow {
  readonly accountKey: string;
  readonly from: string;
  readonly to: string;
}

export type ReadResult =
  | {
      readonly kind: 'complete';
      readonly bookings: readonly Booking[];
      readonly pending: readonly PendingEntry[];
      readonly balance: BookedBalance;
      readonly session: string;
    }
  | { readonly kind: 'actionRequired'; readonly reason: FailureReason }
  | { readonly kind: 'incomplete'; readonly reason: FailureReason }
  | { readonly kind: 'failed'; readonly authRejected: boolean; readonly reason: FailureReason };

export type ReadAccount = (window: ReadWindow, previousSession?: string) => Promise<ReadResult>;
