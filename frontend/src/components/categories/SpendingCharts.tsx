import { Link } from '@tanstack/react-router';
import {
  CalendarClockIcon,
  ChartColumnStackedIcon,
  ChartNoAxesColumnIcon,
  ChartPieIcon,
  LandmarkIcon,
  LayoutPanelLeftIcon,
  ReceiptTextIcon,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { HeadlineAmount } from '@/components/dashboard/HeadlineAmount';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type Category, type SpendingTotal, useCategories, useMonthlySpending, useSpending } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { type Coverage, coverage, type OverviewAccount } from '@/lib/spending-coverage';
import { coverageText, dayText, rangeText } from '@/lib/spending-labels';
import { monthDays, overTimeMonths, type PeriodChoice, type PeriodRange, periodRange } from '@/lib/spending-periods';
import { chooseCurrency, type SpendingShape, shapeSpending, spendingCurrencies } from '@/lib/spending-shape';
import type { CategoriesViewOptions } from '@/lib/view-options';
import { CategoryDonutChart } from './CategoryDonutChart';
import { CategoryRankingChart, comparisonOf } from './CategoryRankingChart';
import { CategoryTimelineChart, timelineOf } from './CategoryTimelineChart';
import { CategoryTreemap } from './CategoryTreemap';
import { CoverageNote } from './CoverageNote';
import { PeriodSelect } from './PeriodSelect';

// The Categories page's spending card: what the owned accounts spent in the
// chosen period, in one currency, as Share, Ranking, Over time and Map. The
// period, the view and the currency reset per visit (ruling 5); grouping and
// pending come from the page's stored view options. Charts cover every owned
// account, whatever the transactions table shows (ruling 4).

type View = 'share' | 'ranking' | 'time' | 'map';

const views: readonly { readonly value: View; readonly label: string; readonly icon: typeof ChartPieIcon }[] = [
  { value: 'share', label: 'Share', icon: ChartPieIcon },
  { value: 'ranking', label: 'Ranking', icon: ChartNoAxesColumnIcon },
  { value: 'time', label: 'Over time', icon: ChartColumnStackedIcon },
  { value: 'map', label: 'Map', icon: LayoutPanelLeftIcon },
];

const failureTitle = 'Spending could not be loaded';

interface SpendingChartsProps {
  /** The overview the page already read: the owned accounts and their sync coverage. */
  readonly overview: Overview;
  readonly options: CategoriesViewOptions;
}

export function SpendingCharts({ overview, options }: SpendingChartsProps) {
  const headingId = useId();
  const today = todayInBerlin();
  const accounts = ownedBankAccounts(overview);
  const owns = accounts.length > 0;
  const [choice, setChoice] = useState<PeriodChoice>({ kind: 'month', month: today.slice(0, 7) });
  const [chosenCurrency, setChosenCurrency] = useState<string | null>(null);
  const range = periodRange(choice, today);
  const spending = useSpending(range, { pending: options.includePending, enabled: owns });
  const categories = useCategories();

  const totals = spending.data?.totals;
  const currencies = totals === undefined ? [] : spendingCurrencies(totals);
  const currency =
    chosenCurrency !== null && currencies.includes(chosenCurrency) ? chosenCurrency : totals === undefined ? null : chooseCurrency(totals);

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Where the money went
          </h2>
          {owns ? (
            <CardAction>
              <div className="flex items-center gap-2">
                {currencies.length > 1 && currency !== null ? (
                  <Select value={currency} onValueChange={setChosenCurrency}>
                    <SelectTrigger aria-label="Currency" size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      {currencies.map((code) => (
                        <SelectItem key={code} value={code}>
                          {code}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                <PeriodSelect choice={choice} today={today} onChange={setChoice} />
              </div>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {!owns ? (
            <NoOwnAccounts />
          ) : totals !== undefined && categories.data !== undefined ? (
            <Spending
              totals={totals}
              currency={currency}
              categories={categories.data.categories}
              options={options}
              range={range}
              accounts={accounts}
              today={today}
            />
          ) : spending.isError || categories.isError ? (
            <ErrorAlert
              title={failureTitle}
              message={messageFor(reasonOf(spending.error ?? categories.error))}
              onRetry={() => {
                if (spending.isError) void spending.refetch();
                if (categories.isError) void categories.refetch();
              }}
            />
          ) : (
            <Loading />
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Where the money went, loading" className="flex flex-col gap-4">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-9 w-full @2xl/main:w-80" />
      <Skeleton className="h-52 w-full" />
    </div>
  );
}

/** Items, but no bank account of the user's own: nothing to sum (ruling 19). */
function NoOwnAccounts() {
  return (
    <EmptyBlock icon={<LandmarkIcon aria-hidden="true" strokeWidth={1.75} />} title="No bank accounts of your own">
      <EmptyContent>
        <Button asChild variant="outline" size="sm">
          <Link to="/settings/banks">Banks and sync</Link>
        </Button>
      </EmptyContent>
    </EmptyBlock>
  );
}

interface EmptyBlockProps {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly children?: ReactNode;
}

function EmptyBlock({ icon, title, description, children }: EmptyBlockProps) {
  return (
    <Empty>
      <EmptyMedia>{icon}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level={3}>
          {title}
        </EmptyTitle>
        {description === undefined ? null : <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children}
    </Empty>
  );
}

interface SpendingProps {
  readonly totals: readonly SpendingTotal[];
  readonly currency: string | null;
  readonly categories: readonly Category[];
  readonly options: CategoriesViewOptions;
  readonly range: PeriodRange;
  readonly accounts: readonly OverviewAccount[];
  readonly today: string;
}

/** The period's figures in one currency, or why there are none. */
function Spending({ totals, currency, categories, options, range, accounts, today }: SpendingProps) {
  const locale = useLocale();
  const [view, setView] = useState<View>('share');
  const covered = coverage(accounts, range, today);
  const shape =
    currency === null
      ? null
      : shapeSpending(totals, { currency, groupSmallShares: options.groupSmallShares, includePending: options.includePending, categories });
  const period = `from ${rangeText(range.from, range.labelTo, locale, today)}`;

  if (shape === null || shape.slices.length === 0) return <NoSpending coverage={covered} range={range} today={today} />;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <HeadlineAmount amountMinor={shape.totalMinor.toString()} currency={shape.currency} />
        <p className="text-sm text-muted-foreground">spent {period}</p>
        <CoverageNote coverage={covered} today={today} />
      </div>
      <Tabs value={view} onValueChange={(next) => setView(next as View)}>
        <TabsList aria-label="Chart type" className="w-full @2xl/main:w-fit">
          {views.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value}>
              <Icon aria-hidden="true" strokeWidth={1.75} className="@max-2xl/main:hidden" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="share">
          <CategoryDonutChart shape={shape} period={period} />
        </TabsContent>
        <TabsContent value="ranking">
          <RankingView shape={shape} categories={categories} range={range} accounts={accounts} today={today} period={period} />
        </TabsContent>
        <TabsContent value="time">
          <TimelineView shape={shape} categories={categories} options={options} range={range} accounts={accounts} today={today} />
        </TabsContent>
        <TabsContent value="map">
          <CategoryTreemap shape={shape} period={period} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

interface NoSpendingProps {
  readonly coverage: Coverage;
  readonly range: PeriodRange;
  readonly today: string;
}

/** Nothing spent: confirmed only for a covered period; otherwise what is not synced yet. */
function NoSpending({ coverage: covered, range, today }: NoSpendingProps) {
  const locale = useLocale();
  if (covered.state !== 'partial') {
    return (
      <EmptyBlock
        icon={<ReceiptTextIcon aria-hidden="true" strokeWidth={1.75} />}
        title={`Nothing spent from ${rangeText(range.from, range.labelTo, locale, today)}`}
      />
    );
  }
  const needed = range.to < today ? range.to : today;
  const description =
    covered.to === null
      ? undefined
      : covered.to < needed
        ? `Bookings after ${dayText(covered.to, locale, today)} are not synced yet`
        : (coverageText(covered, locale, today) ?? undefined);
  return (
    <EmptyBlock
      icon={<CalendarClockIcon aria-hidden="true" strokeWidth={1.75} />}
      title="Not synced yet"
      {...(description === undefined ? {} : { description })}
    />
  );
}

interface RankingViewProps {
  readonly shape: SpendingShape;
  readonly categories: readonly Category[];
  readonly range: PeriodRange;
  readonly accounts: readonly OverviewAccount[];
  readonly today: string;
  readonly period: string;
}

/** Ranking with the comparison period's read; a comparison period that is not covered compares with nothing. */
function RankingView({ shape, categories, range, accounts, today, period }: RankingViewProps) {
  const unsynced = coverage(accounts, range.comparison, today).state === 'partial';
  const before = useSpending(range.comparison, { pending: false, enabled: !unsynced });
  if (unsynced) return <CategoryRankingChart shape={shape} comparison="unsynced" period={period} />;
  if (before.isError) {
    return <ErrorAlert title={failureTitle} message={messageFor(reasonOf(before.error))} onRetry={() => void before.refetch()} />;
  }
  if (before.data === undefined) return <ViewLoading />;
  return <CategoryRankingChart shape={shape} comparison={comparisonOf(before.data.totals, shape, categories)} period={period} />;
}

interface TimelineViewProps {
  readonly shape: SpendingShape;
  readonly categories: readonly Category[];
  readonly options: CategoriesViewOptions;
  readonly range: PeriodRange;
  readonly accounts: readonly OverviewAccount[];
  readonly today: string;
}

/** Over time with its monthly read; the months not fully synced are marked. */
function TimelineView({ shape, categories, options, range, accounts, today }: TimelineViewProps) {
  const months = overTimeMonths(range);
  const monthly = useMonthlySpending(months, { pending: options.includePending });
  if (monthly.isError) {
    return <ErrorAlert title={failureTitle} message={messageFor(reasonOf(monthly.error))} onRetry={() => void monthly.refetch()} />;
  }
  if (monthly.data === undefined) return <ViewLoading />;
  const timeline = timelineOf(monthly.data, {
    currency: shape.currency,
    includePending: options.includePending,
    categories,
    grouped: shape.grouped,
  });
  const unsynced = new Set(
    timeline.columns.map(({ month }) => month).filter((month) => coverage(accounts, monthDays(month), today).state === 'partial'),
  );
  return <CategoryTimelineChart timeline={timeline} currency={shape.currency} unsynced={unsynced} />;
}

function ViewLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Where the money went, loading">
      <Skeleton className="h-52 w-full" />
    </div>
  );
}
