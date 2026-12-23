import { createHash } from 'node:crypto';
import { addDays, daysBetween } from '../dates/calendar-month';

/** The days after its last balance day that a path covers. */
export const pathDays = 180;

/** How many days the last balance day of a path may lie before the last read day. */
export const maxPathAgeDays = 7;

/** The most older versions of the series that one run forecasts for its accuracy. */
export const maxPathReplays = 6;

/** Changes since the balance at the end of `through`, one per day after it. */
export interface BalancePath {
  readonly through: string;
  readonly low: readonly bigint[];
  readonly middle: readonly bigint[];
  readonly high: readonly bigint[];
}

export interface StoredBalanceForecast {
  readonly accountsKey: string;
  readonly model: string;
  readonly madeAt: Date;
  /** The first day of the balances that the model read. */
  readonly historyFrom: string;
  readonly path: BalancePath;
  readonly accuracy: { readonly forecasts: number; readonly averageMissMinor: bigint } | null;
}

/** The last day that the path covers. */
export function pathEnd({ through }: Pick<BalancePath, 'through'>): string {
  return addDays(through, pathDays);
}

const daysPerMonth = 30.4375;

/** How many months of balances the model read, rounded. */
export function historyLengthMonths({ historyFrom, path }: StoredBalanceForecast): number {
  return Math.round((daysBetween(historyFrom, path.through) + 1) / daysPerMonth);
}

/** Stands for a set of accounts, whatever their order and case, without naming one. */
export function accountsKey(ids: readonly string[]): string {
  const sorted = [...new Set(ids.map((id) => id.toLowerCase()))].sort();
  return createHash('sha256').update(sorted.join(',')).digest('hex');
}
