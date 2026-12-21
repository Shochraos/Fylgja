import type { SpendingTotal, UncategorizedIncome } from '../categories/spending';
import type { MonthSpending, PeriodSpending } from './spending-reads';

function totalJson({ currency, categoryId, pending, spentMinor, count }: SpendingTotal) {
  return { currency, categoryId, pending, spentMinor: spentMinor.toString(), count };
}

function incomeJson({ currency, pending, incomeMinor, count }: UncategorizedIncome) {
  return { currency, pending, incomeMinor: incomeMinor.toString(), count };
}

export function spendingJson({ totals, uncategorizedIncome }: PeriodSpending) {
  return { totals: totals.map(totalJson), uncategorizedIncome: uncategorizedIncome.map(incomeJson) };
}

export function monthlySpendingJson(months: readonly MonthSpending[]) {
  return { months: months.map(({ month, totals }) => ({ month, totals: totals.map(totalJson) })) };
}
