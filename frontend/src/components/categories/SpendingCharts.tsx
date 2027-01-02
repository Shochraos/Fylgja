import { ChartColumnStackedIcon, ChartNoAxesColumnIcon, ChartPieIcon, DiagramSankeyIcon, LayoutPanelLeftIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { FullText } from '@/components/FullText';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePeriodSpending } from '@/hooks/use-period-spending';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type AccountTransfers, type Category, type UncategorizedIncome, useMonthlySpending } from '@/lib/category-reads';
import type { Overview } from '@/lib/dashboard-reads';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { askedAccounts, type SpendingAccounts, spendingAccounts } from '@/lib/spending-accounts';
import { coverage, monthCoverage } from '@/lib/spending-coverage';
import { shapeFlow } from '@/lib/spending-flow';
import { overTimeMonths, type PeriodChoice, type PeriodRange, periodRange } from '@/lib/spending-periods';
import type { SpendingShape } from '@/lib/spending-shape';
import type { CategoriesViewOptions } from '@/lib/view-options';
import { CategoryDonutChart } from './CategoryDonutChart';
import { NoOwnAccounts } from './CategoryEmpty';
import { CategoryFlowChart } from './CategoryFlowChart';
import { CategoryTimelineChart, timelineOf } from './CategoryTimelineChart';
import { CategoryTreemap } from './CategoryTreemap';
import { ChartLoading } from './ChartLoading';
import { CoverageNote } from './CoverageNote';
import { NoSpending } from './NoSpending';
import { PeriodSelect } from './PeriodSelect';
import { SpendingRanking } from './SpendingRanking';

// The Categories page's spending card: what the counted accounts spent in the
// chosen period, in one currency, as Share, Ranking, Over time, Map and Flow. The
// period belongs to the page, which the transactions table reads too; it, the
// view and the currency reset per visit (ruling 5); grouping comes
// from the page's stored view options. Charts count the accounts that
// `lib/spending-accounts.ts` gives, whatever the transactions table shows (ruling 4). The size step, or the room
// at a set height, sets the charts' height.

type View = 'share' | 'ranking' | 'time' | 'map' | 'flow';

const views: readonly { readonly value: View; readonly label: string; readonly icon: typeof ChartPieIcon }[] = [
  { value: 'share', label: 'Share', icon: ChartPieIcon },
  { value: 'ranking', label: 'Ranking', icon: ChartNoAxesColumnIcon },
  { value: 'time', label: 'Over time', icon: ChartColumnStackedIcon },
  { value: 'map', label: 'Map', icon: LayoutPanelLeftIcon },
  { value: 'flow', label: 'Flow', icon: DiagramSankeyIcon },
];

const cardTitle = 'Where the money went';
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
  const accounts = spendingAccounts(ownedBankAccounts(overview));
  const owns = accounts.counted.length > 0;
  const [chosenCurrency, setChosenCurrency] = useState<string | null>(null);
  // Kept here, so that the view stays while another period loads.
  const [view, setView] = useState<View>('flow');
  const range = periodRange(choice, today);
  const { figures, currency, currencies, period, description, error, retry } = usePeriodSpending({
    accounts,
    range,
    today,
    options,
    currency: chosenCurrency,
  });

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {cardTitle}
          </h2>
          {!owns || description === null ? null : <CardDescription>{description}</CardDescription>}
          {owns ? (
            <CardAction>
              <div className="flex items-center gap-2">
                {currencies.length > 1 && currency !== null ? (
                  <Select value={currency} onValueChange={setChosenCurrency}>
                    <SelectTrigger aria-label={`Currency: ${currency}`} size="sm">
                      <FullText>
                        <SelectValue />
                      </FullText>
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
      }
    >
      <CardContent className="set-height:flex set-height:grow set-height:flex-col">
        {!owns ? (
          <NoOwnAccounts />
        ) : figures !== undefined ? (
          <Spending
            {...figures}
            view={view}
            onViewChange={setView}
            period={period}
            options={options}
            range={range}
            accounts={accounts}
            today={today}
            step={step}
          />
        ) : error !== null ? (
          <ErrorAlert title={failureTitle} message={messageFor(reasonOf(error))} onRetry={retry} />
        ) : (
          <Loading />
        )}
      </CardContent>
    </GridCard>
  );
}

function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label={`${cardTitle}, loading`} className="flex flex-col gap-4 set-height:grow">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-9 w-full @2xl/card:w-80" />
      <Skeleton className="h-52 w-full set-height:h-auto set-height:min-h-40 set-height:grow" />
    </div>
  );
}

interface SpendingProps {
  readonly view: View;
  readonly onViewChange: (view: View) => void;
  /** The period's figures in one currency; `null` when there is no currency to show. */
  readonly shape: SpendingShape | null;
  /** The period's uncategorised inflow in the shape's currency, which Flow adds to the income. */
  readonly income: readonly UncategorizedIncome[];
  /** The period's transfers on every owned account, which Flow names. */
  readonly transfers: readonly AccountTransfers[];
  /** “from 1 to 18 November”. */
  readonly period: string;
  readonly categories: readonly Category[];
  readonly options: CategoriesViewOptions;
  readonly range: PeriodRange;
  readonly accounts: SpendingAccounts;
  readonly today: string;
  /** The card's size step: the charts' height, step 1 as before steps; Ranking lists rows and keeps its size. */
  readonly step: number;
}

/**
 * The period's figures in one currency, or why there are none. A period with income but no spending keeps
 * the views: Flow draws it, Ranking lists the income categories, and the others say nothing was spent.
 */
function Spending({
  view,
  onViewChange,
  shape,
  income,
  transfers,
  period,
  categories,
  options,
  range,
  accounts,
  today,
  step,
}: SpendingProps) {
  const covered = coverage(accounts.counted, range, today);

  if (shape === null || (shape.slices.length === 0 && shape.income.length === 0 && income.length === 0))
    return <NoSpending coverage={covered} range={range} today={today} />;
  const spends = shape.slices.length > 0;
  // The coverage note above the views already names the synced days.
  const nothing = <NoSpending coverage={covered} range={range} today={today} noted />;

  return (
    <div className="flex flex-col gap-5 set-height:grow">
      {/* A savings account that is not synced hides its transfers from Flow. */}
      <CoverageNote
        coverage={view === 'flow' ? coverage([...accounts.counted, ...accounts.savings], range, today) : covered}
        today={today}
      />
      <Tabs value={view} onValueChange={(next) => onViewChange(next as View)} className="set-height:grow">
        <TabsList aria-label="Chart type" className="w-full @2xl/card:w-fit">
          {views.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value}>
              <Icon aria-hidden="true" strokeWidth={1.75} className="@max-2xl/card:hidden" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="share" className="set-height:flex set-height:flex-col">
          {spends ? <CategoryDonutChart shape={shape} period={period} step={step} /> : nothing}
        </TabsContent>
        <TabsContent value="ranking">
          {spends || shape.income.length > 0 ? (
            <SpendingRanking
              title={cardTitle}
              shape={shape}
              categories={categories}
              range={range}
              accounts={accounts}
              today={today}
              period={period}
            />
          ) : (
            nothing
          )}
        </TabsContent>
        <TabsContent value="time" className="set-height:flex set-height:flex-col">
          {spends ? (
            <TimelineView
              shape={shape}
              categories={categories}
              range={range}
              accounts={accounts}
              today={today}
              heightClassName={step <= 0 ? 'h-40' : step === 1 ? 'h-64' : 'h-80'}
            />
          ) : (
            nothing
          )}
        </TabsContent>
        <TabsContent value="map" className="set-height:flex set-height:flex-col">
          {spends ? (
            <CategoryTreemap shape={shape} period={period} heightClassName={step <= 0 ? 'h-40' : step === 1 ? 'h-80' : 'h-96'} />
          ) : (
            nothing
          )}
        </TabsContent>
        <TabsContent value="flow" className="set-height:flex set-height:flex-col">
          <CategoryFlowChart
            flow={shapeFlow({ shape, income, transfers, accounts, groupSmallShares: options.groupSmallShares })}
            currency={shape.currency}
            step={step}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

interface TimelineViewProps {
  readonly shape: SpendingShape;
  readonly categories: readonly Category[];
  readonly range: PeriodRange;
  readonly accounts: SpendingAccounts;
  readonly today: string;
  readonly heightClassName: string;
}

/** Over time with its monthly read; each month is marked by how much of it is synced. */
function TimelineView({ shape, categories, range, accounts, today, heightClassName }: TimelineViewProps) {
  const months = overTimeMonths(range);
  const monthly = useMonthlySpending(months, askedAccounts(accounts));
  if (monthly.isError) {
    return <ErrorAlert title={failureTitle} message={messageFor(reasonOf(monthly.error))} onRetry={() => void monthly.refetch()} />;
  }
  if (monthly.data === undefined) return <ChartLoading title={cardTitle} />;
  const timeline = timelineOf(monthly.data, {
    currency: shape.currency,
    categories,
    grouped: shape.grouped,
  });
  const synced = new Map(timeline.columns.map(({ month }) => [month, monthCoverage(accounts.counted, month, today)]));
  return <CategoryTimelineChart timeline={timeline} currency={shape.currency} synced={synced} heightClassName={heightClassName} />;
}
