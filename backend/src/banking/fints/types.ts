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
  'statementUnreadable',
  'bookingInvalid',
  'bookingOutsideWindow',
  'balanceInvalid',
  'balanceBeforeWindowEnd',
  'pendingInvalid',
  'pendingIncomplete',
  'depotInvalid',
  'depotIncomplete',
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
  readonly entryStatus: 'booked';
  readonly bankReference?: string;
  readonly description?: string;
  readonly counterparty?: string;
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

export interface ClosingBalance {
  readonly day: string;
  readonly amountMinor: bigint;
  readonly currency: string;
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
      readonly closingBalance: ClosingBalance;
      readonly session: string;
    }
  | { readonly kind: 'actionRequired'; readonly reason: FailureReason }
  | { readonly kind: 'incomplete'; readonly reason: FailureReason }
  | { readonly kind: 'failed'; readonly authRejected: boolean; readonly reason: FailureReason };

export interface DecimalValue {
  readonly value: string;
  readonly currency: string;
}

export type DepotPrice =
  | { readonly kind: 'amount'; readonly value: string; readonly currency: string }
  | { readonly kind: 'percent'; readonly value: string };

export interface DepotHolding {
  readonly isin?: string;
  readonly wkn?: string;
  readonly name?: string;
  readonly quantity: string;
  readonly quantityKind: 'units' | 'nominal';
  readonly price?: DepotPrice;
  readonly priceDate?: string;
  readonly value?: Money;
  readonly acquisitionPrice?: DecimalValue;
}

export interface DepotStatement {
  readonly statementDate: string;
  readonly holdings: readonly DepotHolding[];
  readonly total?: Money;
}

export type DepotReadResult =
  | { readonly kind: 'complete'; readonly statement: DepotStatement; readonly session: string }
  | Exclude<ReadResult, { kind: 'complete' }>;

export type ReadAccount = (window: ReadWindow, previousSession?: string) => Promise<ReadResult>;
