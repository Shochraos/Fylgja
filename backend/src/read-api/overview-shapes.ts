export interface Subtotal {
  readonly currency: string;
  readonly amountMinor: bigint;
}

export interface ManualBank {
  readonly id: string;
  readonly name: string;
}
