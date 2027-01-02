import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { useId } from 'react';
import { NotSyncedYet } from '@/components/categories/CategoryEmpty';
import { CategoryMark } from '@/components/categories/CategoryMark';
import { CategoryTimelineChart, timelineOf } from '@/components/categories/CategoryTimelineChart';
import { CoverageNote } from '@/components/categories/CoverageNote';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type Category, type MonthlySpending, useCategories, useMonthlySpending } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { type BankAccount, ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { askedAccounts, spendingAccounts } from '@/lib/spending-accounts';
import { coverage, monthCoverage } from '@/lib/spending-coverage';
import { rangeText } from '@/lib/spending-labels';
import { overTimeMonths, type PeriodRange, periodRange } from '@/lib/spending-periods';
import { chooseMonthCurrency, shapeSpending } from '@/lib/spending-shape';
import { cn } from '@/lib/utils';
import { HeadlineAmount } from './HeadlineAmount';

// The dashboard's Category card: what one of the user's own categories cost
// this month and in each of the last six months, summed as the Categories page
// sums it. One read gives both, so the figure and the last column agree.
// The size step sets the chart's height.

interface CategoryCardProps {
  /** `undefined` while the categories are not read: the card then loads, or says that the read failed. */
  readonly category: Category | undefined;
  /** The overview the page already read: the owned accounts and their sync coverage. */
  readonly overview: Overview;
  readonly step: number;
}

export function CategoryCard({ category, overview, step }: CategoryCardProps) {
  const headingId = useId();
  const today = todayInBerlin();
  const range = periodRange({ kind: 'month', month: today.slice(0, 7) }, today);
  const accounts = spendingAccounts(ownedBankAccounts(overview));
  const monthly = useMonthlySpending(overTimeMonths(range), askedAccounts(accounts));
  const categories = useCategories();
  const reads = [monthly, categories];
  const failed = reads.find((read) => read.isError);
  const title = category?.name ?? 'Category';
  const heightClassName = step <= 0 ? 'h-40' : step === 1 ? 'h-52' : 'h-72';

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <div className="flex min-w-0 items-center gap-1.5">
            {category === undefined ? null : <CategoryMark category={category} />}
            <h2 id={headingId} className="min-w-0 text-base leading-snug font-semibold wrap-anywhere">
              {title}
            </h2>
          </div>
          <CardAction>
            <Button asChild size="sm" variant="ghost" className="-mr-2">
              <Link to="/categories">
                Categories
                <ArrowRightIcon aria-hidden="true" strokeWidth={1.75} />
              </Link>
            </Button>
          </CardAction>
        </CardHeader>
      }
    >
      <CardContent className="set-height:flex set-height:grow set-height:flex-col">
        {category !== undefined && monthly.data !== undefined ? (
          <CategoryFigures
            category={category}
            monthly={monthly.data}
            range={range}
            accounts={accounts.counted}
            today={today}
            heightClassName={heightClassName}
          />
        ) : failed !== undefined ? (
          <ErrorAlert
            title="Category could not be loaded"
            message={messageFor(reasonOf(failed.error))}
            onRetry={() => {
              for (const read of reads) if (read.isError) void read.refetch();
            }}
          />
        ) : (
          <div role="status" aria-busy="true" aria-label={`${title}, loading`} className="flex flex-col gap-4 set-height:grow">
            <Skeleton className="h-8 w-40" />
            <Skeleton className={cn('w-full set-height:h-auto set-height:min-h-40 set-height:grow', heightClassName)} />
          </div>
        )}
      </CardContent>
    </GridCard>
  );
}

interface CategoryFiguresProps {
  readonly category: Category;
  readonly monthly: MonthlySpending;
  /** This month. */
  readonly range: PeriodRange;
  readonly accounts: readonly BankAccount[];
  readonly today: string;
  readonly heightClassName: string;
}

/**
 * This month's figure and the six months, in the currency the category cost most in this month, or in the six months
 * when it cost nothing this month. Without spending in any of them there is no chart.
 */
function CategoryFigures({ category, monthly, range, accounts, today, heightClassName }: CategoryFiguresProps) {
  const locale = useLocale();
  const months = monthly.months.map(({ month, totals }) => ({
    month,
    totals: totals.filter(({ categoryId }) => categoryId === category.id),
  }));
  const thisMonth = months.at(-1)?.totals ?? [];
  const currency = chooseMonthCurrency(
    thisMonth,
    months.flatMap(({ totals }) => totals),
  );
  const covered = coverage(accounts, range, today);
  const period = `from ${rangeText(range.from, range.labelTo, locale, today)}`;
  const nothing =
    covered.state === 'partial' ? (
      <NotSyncedYet coverage={covered} range={range} today={today} subject="totals" />
    ) : (
      <p className="text-sm text-muted-foreground">Nothing spent {period}</p>
    );
  if (currency === null) return nothing;

  const options = { currency, categories: [category] };
  const { slices, income } = shapeSpending(thisMonth, { ...options, groupSmallShares: false });
  const spent = slices[0]?.minor;
  const received = income[0]?.minor;
  const timeline = timelineOf({ months }, { ...options, grouped: [] });
  return (
    <div className="flex flex-col gap-4 set-height:grow">
      {spent === undefined && received === undefined ? (
        nothing
      ) : (
        <>
          <div>
            <HeadlineAmount amountMinor={String(spent ?? -(received ?? 0n))} currency={currency} plus={spent === undefined} />
            <p className="mt-2 text-sm text-muted-foreground">
              {spent === undefined ? 'received' : 'spent'} {period}
            </p>
          </div>
          <CoverageNote coverage={covered} today={today} />
        </>
      )}
      {timeline.series.length === 0 ? null : (
        <CategoryTimelineChart
          timeline={timeline}
          currency={currency}
          synced={new Map(months.map(({ month }) => [month, monthCoverage(accounts, month, today)]))}
          heightClassName={heightClassName}
          category={category.name}
        />
      )}
    </div>
  );
}
