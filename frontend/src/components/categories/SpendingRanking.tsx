import { ErrorAlert } from '@/components/states/ErrorAlert';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type Category, useSpending } from '@/lib/category-reads';
import { askedAccounts, type SpendingAccounts } from '@/lib/spending-accounts';
import { coverage } from '@/lib/spending-coverage';
import type { PeriodRange } from '@/lib/spending-periods';
import type { SpendingShape } from '@/lib/spending-shape';
import { CategoryRankingChart, comparisonOf } from './CategoryRankingChart';
import { ChartLoading } from './ChartLoading';

interface SpendingRankingProps {
  /** The card's title, which names the loading state. */
  readonly title: string;
  readonly shape: SpendingShape;
  readonly categories: readonly Category[];
  readonly range: PeriodRange;
  readonly accounts: SpendingAccounts;
  readonly today: string;
  /** “from 1 to 18 November”. */
  readonly period: string;
}

/** Ranking with the comparison period's read; a comparison period that is not covered compares with nothing. */
export function SpendingRanking({ title, shape, categories, range, accounts, today, period }: SpendingRankingProps) {
  const unsynced = coverage(accounts.counted, range.comparison, today).state === 'partial';
  const before = useSpending(range.comparison, { accounts: askedAccounts(accounts), enabled: !unsynced });
  if (unsynced) return <CategoryRankingChart shape={shape} comparison="unsynced" period={period} />;
  if (before.isError) {
    return (
      <ErrorAlert title="Spending could not be loaded" message={messageFor(reasonOf(before.error))} onRetry={() => void before.refetch()} />
    );
  }
  if (before.data === undefined) return <ChartLoading title={title} />;
  return <CategoryRankingChart shape={shape} comparison={comparisonOf(before.data.totals, shape, categories)} period={period} />;
}
