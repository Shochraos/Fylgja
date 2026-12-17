import { daysOfMonth } from '../dates/calendar-month';

/** Splits a month amount over its days: each day gets the share truncated toward zero, the earliest days one minor unit of the rest. */
export function spreadOverDays(monthlyMinor: bigint, month: string): readonly bigint[] {
  const count = daysOfMonth(month).length;
  const share = monthlyMinor / BigInt(count);
  const remainder = monthlyMinor - share * BigInt(count);
  const unit = remainder < 0n ? -1n : 1n;
  const extraDays = remainder < 0n ? -remainder : remainder;
  return Array.from({ length: count }, (_, index) => (BigInt(index) < extraDays ? share + unit : share));
}
