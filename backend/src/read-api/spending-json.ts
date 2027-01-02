import type { SpendingTotal, UncategorizedIncome } from '../categories/spending';
import type { MonthSpending, PeriodSpending } from './spending-reads';

function totalJson({ currency, categoryId, spentMinor, count }: SpendingTotal) {
  return { currency, categoryId, spentMinor: spentMinor.toString(), count };
}

function incomeJson({ currency, incomeMinor, count }: UncategorizedIncome) {
  return { currency, incomeMinor: incomeMinor.toString(), count };
}

export function spendingJson({ totals, uncategorizedIncome }: PeriodSpending) {
  return { totals: totals.map(totalJson), uncategorizedIncome: uncategorizedIncome.map(incomeJson) };
}

export function monthlySpendingJson(months: readonly MonthSpending[]) {
  return { months: months.map(({ month, totals }) => ({ month, totals: totals.map(totalJson) })) };
}
