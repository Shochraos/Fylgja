import type { AccountTransfers, SpendingTotal, UncategorizedIncome } from '../categories/spending';
import type { MonthSpending, PeriodSpending } from './spending-reads';

function totalJson({ currency, categoryId, spentMinor, count }: SpendingTotal) {
  return { currency, categoryId, spentMinor: spentMinor.toString(), count };
}

function incomeJson({ currency, incomeMinor, count }: UncategorizedIncome) {
  return { currency, incomeMinor: incomeMinor.toString(), count };
}

function transfersJson({ accountId, currency, netMinor }: AccountTransfers) {
  return { accountId, currency, netMinor: netMinor.toString() };
}

export function spendingJson({ totals, uncategorizedIncome, transfers }: PeriodSpending) {
  return {
    totals: totals.map(totalJson),
    uncategorizedIncome: uncategorizedIncome.map(incomeJson),
    transfers: transfers.map(transfersJson),
  };
}

export function monthlySpendingJson(months: readonly MonthSpending[]) {
  return { months: months.map(({ month, totals }) => ({ month, totals: totals.map(totalJson) })) };
}
