import {
  ChartColumnStackedIcon,
  ChartNoAxesColumnIcon,
  ChartPieIcon,
  DiagramSankeyIcon,
  LayoutPanelLeftIcon,
  ReceiptTextIcon,
} from 'lucide-react';
import { useId, useState } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type Category, type UncategorizedIncome, useCategories, useMonthlySpending, useSpending } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { useShownAmount } from '@/lib/shown-amount';
import { type Coverage, coverage, monthCoverage, type OverviewAccount } from '@/lib/spending-coverage';
import { shapeFlow } from '@/lib/spending-flow';
import { rangeText } from '@/lib/spending-labels';
import { overTimeMonths, type PeriodChoice, type PeriodRange, periodRange } from '@/lib/spending-periods';
import { chooseCurrency, type SpendingShape, shapeSpending, spendingCurrencies } from '@/lib/spending-shape';
import type { CategoriesViewOptions } from '@/lib/view-options';
import { CategoryDonutChart } from './CategoryDonutChart';
import { EmptyBlock, NoOwnAccounts, NotSyncedYet } from './CategoryEmpty';
import { CategoryFlowChart } from './CategoryFlowChart';
import { CategoryRankingChart, comparisonOf } from './CategoryRankingChart';
import { CategoryTimelineChart, timelineOf } from './CategoryTimelineChart';
import { CategoryTreemap } from './CategoryTreemap';
import { CoverageNote } from './CoverageNote';
import { PeriodSelect } from './PeriodSelect';

// The Categories page's spending card: what the owned accounts spent in the
// chosen period, in one currency, as Share, Ranking, Over time, Map and Flow. The
// period belongs to the page, which the transactions table reads too; it, the
// view and the currency reset per visit (ruling 5); grouping and pending come
// from the page's stored view options. Charts cover every owned account,
// whatever the transactions table shows (ruling 4). The size step sets the
// charts' height.

type View = 'share' | 'ranking' | 'time' | 'map' | 'flow';

const views: readonly { readonly value: View; readonly label: string; readonly icon: typeof ChartPieIcon }[] = [
  { value: 'share', label: 'Share', icon: ChartPieIcon },
  { value: 'ranking', label: 'Ranking', icon: ChartNoAxesColumnIcon },
  { value: 'time', label: 'Over time', icon: ChartColumnStackedIcon },
  { value: 'map', label: 'Map', icon: LayoutPanelLeftIcon },
  { value: 'flow', label: 'Flow', icon: DiagramSankeyIcon },
];

const failureTitle = 'Spending could not be loaded';

interface SpendingChartsProps {
  /** The overview the page already read: the owned accounts and their sync coverage. */
  readonly overview: Overview;
  readonly options: CategoriesViewOptions;
  /** The page's period, which the transactions table shares. */
  readonly choice: PeriodChoice;
  readonly onChoiceChange: (choice: PeriodChoice) => void;
  /** Today in Berlin, as the page reads it. */
  readonly today: string;
  /** The card's size step: the charts' height. */
  readonly step: number;
}

export function SpendingCharts({ overview, options, choice, onChoiceChange, today, step }: SpendingChartsProps) {
  const headingId = useId();
  const accounts = ownedBankAccounts(overview);
  const owns = accounts.length > 0;
  const [chosenCurrency, setChosenCurrency] = useState<string | null>(null);
  const range = periodRange(choice, today);
  const spending = useSpending(range, { pending: options.includePending, enabled: owns });
  const categories = useCategories();

  const totals = spending.data?.totals;
  const currencies = totals === undefined ? [] : spendingCurrencies(totals);
  const currency =
    chosenCurrency !== null && currencies.includes(chosenCurrency) ? chosenCurrency : totals === undefined ? null : chooseCurrency(totals);
  const locale = useLocale();
  const shown = useShownAmount();
  const shape =
    totals === undefined || currency === null || categories.data === undefined
      ? null
      : shapeSpending(totals, {
          currency,
          groupSmallShares: options.groupSmallShares,
          includePending: options.includePending,
          categories: categories.data.categories,
        });
  const period = `from ${rangeText(range.from, range.labelTo, locale, today)}`;
  // The mockup names the total once, in the description: “€2,822.92 spent from 1–18 November”. A period with
  // only income keeps its charts (Ranking lists the income), so the description says nothing was spent; only
  // for a covered period, as the empty state does.
  const spent =
    !owns || shape === null
      ? null
      : shape.slices.length > 0
        ? `${shown(shape.totalMinor.toString(), shape.currency)} spent ${period}`
        : shape.income.length > 0 && coverage(accounts, range, today).state !== 'partial'
          ? `Nothing spent ${period}`
          : null;

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Where the money went
          </h2>
          {spent === null ? null : <CardDescription>{spent}</CardDescription>}
          {owns ? (
            <CardAction>
              <div className="flex items-center gap-2">
                {currencies.length > 1 && currency !== null ? (
                  <Select value={currency} onValueChange={setChosenCurrency}>
                    <SelectTrigger aria-label={`Currency: ${currency}`} size="sm">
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
                <PeriodSelect choice={choice} today={today} onChange={onChoiceChange} />
              </div>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {!owns ? (
            <NoOwnAccounts />
          ) : totals !== undefined && categories.data !== undefined ? (
            <Spending
              shape={shape}
              income={spending.data?.uncategorizedIncome ?? []}
              period={period}
              categories={categories.data.categories}
              options={options}
              range={range}
              accounts={accounts}
              today={today}
              step={step}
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
      <Skeleton className="h-9 w-full @2xl/card:w-80" />
      <Skeleton className="h-52 w-full" />
    </div>
  );
}

interface SpendingProps {
  /** The period's figures in one currency; `null` when there is no currency to show. */
  readonly shape: SpendingShape | null;
  /** The period's uncategorised inflow, which Flow adds to the income. */
  readonly income: readonly UncategorizedIncome[];
  /** “from 1 to 18 November”. */
  readonly period: string;
  readonly categories: readonly Category[];
  readonly options: CategoriesViewOptions;
  readonly range: PeriodRange;
  readonly accounts: readonly OverviewAccount[];
  readonly today: string;
  /** The card's size step: the charts' height, step 1 as before steps; Ranking lists rows and keeps its size. */
  readonly step: number;
}

/**
 * The period's figures in one currency, or why there are none. A period with income but no spending keeps
 * the views: Ranking lists the income, Flow draws it as saved, the others say nothing was spent.
 */
function Spending({ shape, income, period, categories, options, range, accounts, today, step }: SpendingProps) {
  const [view, setView] = useState<View>('share');
  const covered = coverage(accounts, range, today);

  if (shape === null || (shape.slices.length === 0 && shape.income.length === 0))
    return <NoSpending coverage={covered} range={range} today={today} />;
  const spends = shape.slices.length > 0;
  // The coverage note above the views already names the synced days.
  const nothing = <NoSpending coverage={covered} range={range} today={today} noted />;

  return (
    <div className="flex flex-col gap-5">
      <CoverageNote coverage={covered} today={today} />
      <Tabs value={view} onValueChange={(next) => setView(next as View)}>
        <TabsList aria-label="Chart type" className="w-full @2xl/card:w-fit">
          {views.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value}>
              <Icon aria-hidden="true" strokeWidth={1.75} className="@max-2xl/card:hidden" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="share">
          {spends ? (
            <CategoryDonutChart shape={shape} period={period} sizeClassName={step <= 0 ? 'size-40' : step === 1 ? 'size-52' : 'size-72'} />
          ) : (
            nothing
          )}
        </TabsContent>
        <TabsContent value="ranking">
          <RankingView shape={shape} categories={categories} range={range} accounts={accounts} today={today} period={period} />
        </TabsContent>
        <TabsContent value="time">
          {spends ? (
            <TimelineView
              shape={shape}
              categories={categories}
              options={options}
              range={range}
              accounts={accounts}
              today={today}
              heightClassName={step <= 0 ? 'h-40' : step === 1 ? 'h-64' : 'h-80'}
            />
          ) : (
            nothing
          )}
        </TabsContent>
        <TabsContent value="map">
          {spends ? (
            <CategoryTreemap shape={shape} period={period} heightClassName={step <= 0 ? 'h-40' : step === 1 ? 'h-80' : 'h-96'} />
          ) : (
            nothing
          )}
        </TabsContent>
        <TabsContent value="flow">
          <CategoryFlowChart
            flow={shapeFlow(shape, income, { includePending: options.includePending, groupSmallShares: options.groupSmallShares })}
            currency={shape.currency}
            step={step}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

interface NoSpendingProps {
  readonly coverage: Coverage;
  readonly range: PeriodRange;
  readonly today: string;
  /** A coverage note above already names the synced days, so a not synced state leaves them out. */
  readonly noted?: boolean;
}

/** Nothing spent: confirmed only for a covered period; otherwise what is not synced yet. */
function NoSpending({ coverage: covered, range, today, noted = false }: NoSpendingProps) {
  const locale = useLocale();
  if (covered.state !== 'partial') {
    return (
      <EmptyBlock
        icon={<ReceiptTextIcon aria-hidden="true" strokeWidth={1.75} />}
        title={`Nothing spent from ${rangeText(range.from, range.labelTo, locale, today)}`}
      />
    );
  }
  return <NotSyncedYet coverage={covered} range={range} today={today} subject="totals" described={!noted} />;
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
  readonly heightClassName: string;
}

/** Over time with its monthly read; each month is marked by how much of it is synced. */
function TimelineView({ shape, categories, options, range, accounts, today, heightClassName }: TimelineViewProps) {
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
  const synced = new Map(timeline.columns.map(({ month }) => [month, monthCoverage(accounts, month, today)]));
  return <CategoryTimelineChart timeline={timeline} currency={shape.currency} synced={synced} heightClassName={heightClassName} />;
}

function ViewLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Where the money went, loading">
      <Skeleton className="h-52 w-full" />
    </div>
  );
}
