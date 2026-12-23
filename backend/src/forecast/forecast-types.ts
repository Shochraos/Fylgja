import type { StoredBalanceForecast } from './balance-path';
import type { RecurringChoice } from './recurring-choices';

export const spendingBases = ['lastMonth', '3m', '12m'] as const;
export type SpendingBasis = (typeof spendingBases)[number];
/** What a user can store: `automatic` takes the longest available average, and the model for the cash. */
export const spendingBasisChoices = ['automatic', ...spendingBases] as const;
export type SpendingBasisChoice = (typeof spendingBasisChoices)[number];
export const eventRepeats = ['once', 'yearly'] as const;
export type EventRepeat = (typeof eventRepeats)[number];
export type EntryKind = 'income' | 'payment' | 'transfer' | 'planned';
/** `other` is a booked booking outside every recurring run; no expected entry has it. */
export type DayEntryKind = EntryKind | 'other';

/** The months a forecast lists after the current one: the `months` query and the forecast page's horizon. */
export const forecastMonths = { min: 1, max: 36, fallback: 12 } as const;

export interface Assumptions {
  readonly spendingBasis: SpendingBasisChoice;
  readonly monthlyIncomeMinor: bigint | null;
  readonly investmentReturn: string;
  readonly cashWarningMinor: bigint | null;
}

export interface PlannedEvent {
  readonly id: string;
  readonly name: string;
  readonly day: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly repeat: EventRepeat;
}

export interface CoveredAccount {
  readonly id: string;
  readonly currency: string;
  readonly coveredFrom: string | null;
  readonly through: string | null;
}

export interface CashAccount extends CoveredAccount {
  readonly currentMinor: bigint | null;
}

/** `inMinor` ≥ 0 is the sum of inflows, `outMinor` ≤ 0 the sum of outflows. */
export interface MonthCategorySum {
  readonly accountId: string;
  readonly month: string;
  readonly currency: string;
  readonly categoryId: string | null;
  readonly transfer: boolean;
  readonly inMinor: bigint;
  readonly outMinor: bigint;
}

export interface HistoryBooking {
  readonly id: string;
  readonly accountId: string;
  readonly bookingDate: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly counterparty: string | null;
  readonly description: string | null;
  readonly transfer: boolean;
}

/** What makes the cash forecast: the model's stored path, or the averages and why. */
export type CashForecast =
  | { readonly method: 'model'; readonly forecast: StoredBalanceForecast }
  | { readonly method: 'rules'; readonly reason: 'off' | 'basisChosen' | 'none' };

/** What the model brings to a forecast. */
export interface ModelInput {
  readonly enabled: boolean;
  readonly stored: StoredBalanceForecast | null;
  /** The cash at the end of the last day through which every cash account was read; null when unknown. */
  readonly balanceAtAnchor: bigint | null;
}

export interface ForecastInput {
  readonly today: string;
  readonly months: number;
  readonly cashAccounts: readonly CashAccount[];
  readonly historyAccounts: readonly CoveredAccount[];
  readonly sums: readonly MonthCategorySum[];
  readonly bookings: readonly HistoryBooking[];
  readonly events: readonly PlannedEvent[];
  readonly assumptions: Assumptions;
  readonly model: ModelInput;
  /** The user's choices by payment ID. */
  readonly choices: ReadonlyMap<string, RecurringChoice>;
  readonly netWorthMinor: bigint;
  readonly investmentsMinor: bigint;
  readonly missing: readonly string[];
}

export interface RecurringEntry {
  readonly id: string;
  readonly accountId: string;
  readonly kind: Exclude<EntryKind, 'planned'>;
  readonly name: string;
  readonly amountMinor: bigint;
  readonly dayOfMonth: number;
  readonly newestMonth: string;
  readonly choice: RecurringChoice | null;
}

export interface ScheduledEntry {
  readonly day: string;
  readonly kind: EntryKind;
  readonly name: string;
  readonly amountMinor: bigint;
  readonly accountId: string | null;
  readonly sourceId: string;
}

/** An entry of one calendar day: a scheduled one, a booked booking (`sourceId` is its ID) or a planned event of a past day. */
export interface DayEntry extends Omit<ScheduledEntry, 'kind'> {
  readonly kind: DayEntryKind;
}

export interface BasisFigures {
  readonly basis: SpendingBasis;
  readonly available: boolean;
  readonly incomeMinor: bigint | null;
  readonly spendingMinor: bigint | null;
}

export interface CashRange {
  readonly lowMinor: bigint;
  readonly highMinor: bigint;
}

export interface ForecastDay {
  readonly day: string;
  readonly cashMinor: bigint;
  /** The model's likely range of the cash; null on the days that the rules project. */
  readonly range: CashRange | null;
  readonly netWorthMinor: bigint;
  readonly entries: readonly ScheduledEntry[];
}

export interface ForecastMonth {
  readonly month: string;
  readonly current: boolean;
  readonly netWorthMinor: bigint;
  readonly changeMinor: bigint;
  readonly lowMinor: bigint;
  readonly highMinor: bigint;
  readonly investmentGrowthMinor: bigint;
  readonly cashStartMinor: bigint;
  readonly cashEndMinor: bigint;
  /** The end-of-day cash of each projected day in the month, oldest first: the days after today in the current month. */
  readonly cashByDay: readonly bigint[];
  readonly cashLow: { readonly day: string; readonly amountMinor: bigint };
  readonly belowWarning: boolean;
  readonly plannedEvents: number;
}

export type ForecastResult =
  | { readonly status: 'notEnoughHistory'; readonly completeMonths: number; readonly requiredMonths: 2 }
  | {
      readonly status: 'ready';
      readonly currency: string;
      readonly today: string;
      /** The month of the earliest day a cash account is covered from, `YYYY-MM`. */
      readonly firstMonth: string;
      readonly anchor: string;
      readonly cash: CashForecast;
      readonly start: { readonly netWorthMinor: bigint; readonly cashMinor: bigint; readonly investmentsMinor: bigint };
      readonly missing: readonly string[];
      readonly bases: readonly BasisFigures[];
      readonly basis: SpendingBasis;
      readonly assumptions: Assumptions;
      readonly incomeMinor: bigint;
      readonly spendingMinor: bigint;
      readonly savedMinor: bigint;
      readonly recurring: readonly (RecurringEntry & { readonly cash: boolean })[];
      readonly plannedEvents: readonly PlannedEvent[];
      readonly days: readonly ForecastDay[];
      readonly months: readonly ForecastMonth[];
      readonly summary: {
        readonly netWorthMinor: bigint;
        readonly changeMinor: bigint;
        readonly lowMinor: bigint;
        readonly highMinor: bigint;
        readonly savedPerMonthMinor: bigint;
        readonly investmentGrowthMinor: bigint;
        readonly lowestCash: { readonly day: string; readonly amountMinor: bigint };
      };
    };
