export interface DayWindow {
  readonly from: string;
  readonly to: string;
}

export interface DailySum {
  readonly day: string;
  readonly amountMinor: bigint;
}

export interface AccountHistory {
  readonly closingDay: string;
  readonly closingMinor: bigint;
  readonly coverageFrom: string;
  readonly dailySums: readonly DailySum[];
}

export interface ManualEntryFigures {
  readonly day: string;
  readonly amountMinor: bigint;
  readonly paidInMinor: bigint | null;
}

export interface HoldingFigures {
  readonly quantity: string;
  readonly quantityKind: 'units' | 'nominal';
  readonly valueMinor: bigint | null;
  readonly valueCurrency: string | null;
  readonly acquisitionPrice: string | null;
  readonly acquisitionCurrency: string | null;
}

export interface DepotStatementFigures {
  readonly statementDate: string;
  readonly observedAt: Date;
  readonly totalMinor: bigint | null;
  readonly totalCurrency: string | null;
  readonly holdings: readonly HoldingFigures[];
}

export type Bucket = 'cash' | 'savings' | 'investments' | 'liabilities' | 'other';

export interface NetWorthOptions {
  readonly investments: boolean;
  readonly liabilities: boolean;
}

export interface ItemFigure {
  readonly id: string;
  readonly bucket: Bucket;
  readonly owned: boolean;
  readonly currency: string;
  readonly amountMinor: bigint | null;
}

export interface CurrencyTotal {
  readonly currency: string;
  readonly totalMinor: bigint;
  readonly split: Readonly<Record<Bucket, bigint | null>>;
}

export interface NetWorthResult {
  readonly totals: readonly CurrencyTotal[];
  readonly missing: readonly string[];
}

export interface NetWorthChange {
  readonly changes: readonly { readonly currency: string; readonly amountMinor: bigint }[];
  readonly missing: readonly string[];
}
