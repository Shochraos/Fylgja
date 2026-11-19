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
  | { readonly kind: 'complete'; readonly bookings: readonly Booking[]; readonly balance: BookedBalance; readonly session: string }
  | { readonly kind: 'actionRequired' }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'failed'; readonly authRejected: boolean };

export type ReadAccount = (window: ReadWindow, previousSession?: string) => Promise<ReadResult>;
