import type { SpendingTotal } from '../categories/spending';
import type { MonthSpending } from './spending-reads';

function totalJson({ currency, categoryId, pending, spentMinor }: SpendingTotal) {
  return { currency, categoryId, pending, spentMinor: spentMinor.toString() };
}

export function spendingJson(totals: readonly SpendingTotal[]) {
  return { totals: totals.map(totalJson) };
}

export function monthlySpendingJson(months: readonly MonthSpending[]) {
  return { months: months.map(({ month, totals }) => ({ month, totals: totals.map(totalJson) })) };
}
