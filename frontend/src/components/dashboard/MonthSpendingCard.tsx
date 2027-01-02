import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { CategoryDonutChart } from '@/components/categories/CategoryDonutChart';
import { CoverageNote } from '@/components/categories/CoverageNote';
import { NoSpending } from '@/components/categories/NoSpending';
import { SpendingRanking } from '@/components/categories/SpendingRanking';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePeriodSpending } from '@/hooks/use-period-spending';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import type { Overview } from '@/lib/dashboard-reads';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { spendingAccounts } from '@/lib/spending-accounts';
import { coverage } from '@/lib/spending-coverage';
import { periodRange } from '@/lib/spending-periods';
import { cn } from '@/lib/utils';
import { type CategoriesViewOptions, useViewOptions } from '@/lib/view-options';

// The dashboard's Spending this month card: the Share and the Ranking of the
// Categories page for the current month, with that page's stored options, so
// both show the same figures. The size step, or the room at a set height, sets
// the donut's size.

const cardTitle = 'Spending this month';

interface MonthSpendingCardProps {
  /** The overview the page already read: the owned accounts and their sync coverage. */
  readonly overview: Overview;
  readonly step: number;
}

/** Waits for the Categories page's options, which decide what the figures count. */
export function MonthSpendingCard({ overview, step }: MonthSpendingCardProps) {
  const view = useViewOptions('categories');
  if (view.options !== undefined) return <MonthSpending overview={overview} options={view.options} step={step} />;
  return (
    <CardFrame description={null}>{view.isError ? <Failure error={view.error} onRetry={view.retry} /> : <Loading step={step} />}</CardFrame>
  );
}

interface MonthSpendingProps extends MonthSpendingCardProps {
  readonly options: CategoriesViewOptions;
}

function MonthSpending({ overview, options, step }: MonthSpendingProps) {
  const today = todayInBerlin();
  const range = periodRange({ kind: 'month', month: today.slice(0, 7) }, today);
  const accounts = spendingAccounts(ownedBankAccounts(overview));
  const { figures, period, description, error, retry } = usePeriodSpending({ accounts, range, today, options, currency: null });
  if (figures === undefined) {
    return <CardFrame description={null}>{error === null ? <Loading step={step} /> : <Failure error={error} onRetry={retry} />}</CardFrame>;
  }

  const { shape, categories } = figures;
  const covered = coverage(accounts.counted, range, today);
  if (shape === null || (shape.slices.length === 0 && shape.income.length === 0)) {
    return (
      <CardFrame description={description}>
        <NoSpending coverage={covered} range={range} today={today} />
      </CardFrame>
    );
  }
  return (
    <CardFrame description={description}>
      <div className="flex flex-col gap-5 set-height:grow">
        <CoverageNote coverage={covered} today={today} />
        <Tabs defaultValue="share" className="set-height:grow">
          <TabsList aria-label="Chart type" className="w-full @2xl/card:w-fit">
            <TabsTrigger value="share">Share</TabsTrigger>
            <TabsTrigger value="ranking">Ranking</TabsTrigger>
          </TabsList>
          <TabsContent value="share" className="set-height:flex set-height:flex-col">
            {shape.slices.length > 0 ? (
              <CategoryDonutChart shape={shape} period={period} step={step} />
            ) : (
              <NoSpending coverage={covered} range={range} today={today} noted />
            )}
          </TabsContent>
          <TabsContent value="ranking">
            <SpendingRanking
              title={cardTitle}
              shape={shape}
              categories={categories}
              range={range}
              accounts={accounts}
              today={today}
              period={period}
            />
          </TabsContent>
        </Tabs>
      </div>
    </CardFrame>
  );
}

function CardFrame({ description, children }: { readonly description: string | null; readonly children: ReactNode }) {
  const headingId = useId();
  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {cardTitle}
          </h2>
          {description === null ? null : <CardDescription>{description}</CardDescription>}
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
      <CardContent className="set-height:flex set-height:grow set-height:flex-col">{children}</CardContent>
    </GridCard>
  );
}

function Failure({ error, onRetry }: { readonly error: Error | null; readonly onRetry: () => void }) {
  return <ErrorAlert title="Spending could not be loaded" message={messageFor(reasonOf(error))} onRetry={onRetry} />;
}

function Loading({ step }: { readonly step: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={`${cardTitle}, loading`} className="flex flex-col gap-5 set-height:grow">
      <Skeleton className="h-9 w-full @2xl/card:w-80" />
      <Skeleton
        className={cn('w-full set-height:h-auto set-height:min-h-40 set-height:grow', step <= 0 ? 'h-40' : step === 1 ? 'h-52' : 'h-72')}
      />
      <Skeleton className="h-32 w-full set-height:hidden" />
    </div>
  );
}
