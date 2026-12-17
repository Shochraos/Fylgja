import type { CoveredAccount, MonthCategorySum } from './forecast-types';
import { coversMonth } from './history-months';

export interface MonthFlow {
  readonly month: string;
  readonly incomeMinor: bigint;
  readonly spendingMinor: bigint;
}

/** Income and spending per month over the accounts that cover it, Transfer category left out (R2). */
export function monthlyFlows(
  sums: readonly MonthCategorySum[],
  history: readonly CoveredAccount[],
  months: readonly string[],
  currency: string,
): readonly MonthFlow[] {
  return months.map((month) => {
    const counted = countedSums(sums, history, month, currency).filter((sum) => !sum.transfer);
    let incomeMinor = 0n;
    let spendingMinor = 0n;
    const categoryNets = new Map<string, bigint>();
    for (const sum of counted) {
      if (sum.categoryId === null) {
        incomeMinor += sum.inMinor;
        spendingMinor -= sum.outMinor;
      } else categoryNets.set(sum.categoryId, (categoryNets.get(sum.categoryId) ?? 0n) + sum.inMinor + sum.outMinor);
    }
    for (const net of categoryNets.values()) {
      if (net > 0n) incomeMinor += net;
      else spendingMinor -= net;
    }
    return { month, incomeMinor, spendingMinor };
  });
}

/** The cash accounts' net flow per month, transfers included (R7). */
export function cashMonthlyNet(
  sums: readonly MonthCategorySum[],
  cash: readonly CoveredAccount[],
  months: readonly string[],
  currency: string,
): readonly bigint[] {
  return months.map((month) => countedSums(sums, cash, month, currency).reduce((net, sum) => net + sum.inMinor + sum.outMinor, 0n));
}

function countedSums(
  sums: readonly MonthCategorySum[],
  accounts: readonly CoveredAccount[],
  month: string,
  currency: string,
): readonly MonthCategorySum[] {
  const covering = new Set(accounts.filter((account) => coversMonth(account, month)).map((account) => account.id));
  return sums.filter((sum) => sum.month === month && sum.currency === currency && covering.has(sum.accountId));
}
