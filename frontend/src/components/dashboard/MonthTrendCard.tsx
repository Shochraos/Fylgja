import { ArrowDownRightIcon, ArrowUpRightIcon, RefreshCwIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { GridCard } from '@/components/layout/GridCard';
import { usePagePanelOpener } from '@/components/shell/page-panel-opener';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useTrendProjection } from '@/hooks/use-trend-projection';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useSyncLogins } from '@/lib/bank-login-actions';
import { useBankLogins } from '@/lib/bank-logins';
import { todayInBerlin } from '@/lib/berlin-day';
import { type CashBalance, type Overview, useCashBalance } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import {
  chartDays,
  chartProjection,
  type MonthTrend,
  monthTrend,
  oldestTrendMonth,
  shiftMonth,
  type TrendProjection,
  trendLogins,
} from '@/lib/month-trend';
import { useShownChange } from '@/lib/shown-amount';
import type { BankLogin } from '@/lib/sync-state';
import { cn } from '@/lib/utils';
import type { DashboardViewOptions } from '@/lib/view-options';
import { AfterPendingLine } from './AfterPendingLine';
import { BalanceTrendChart } from './BalanceTrendChart';
import { changeTone } from './change-tone';
import { HeadlineAmount } from './HeadlineAmount';
import { MonthPager, monthLabel } from './MonthPager';
import { ProjectionFigures } from './ProjectionFigures';
import { TrendLegend } from './TrendLegend';
import { directionOf, useTrendFinding } from './trend-finding';

// The dashboard's month trend: the cash balance of one month, its figures,
// the stepped chart and the state the month's data is in; in the current
// month also the projection to the month end.

interface MonthTrendCardProps {
  readonly options: DashboardViewOptions;
  /** The overview the page already read: which bank logins sit behind the trend's accounts. */
  readonly overview: Overview;
  /** The card's size step: the chart's height. */
  readonly step: number;
  /** Coming up's entry count, so the projection shares its read. */
  readonly upcomingLimit: number;
}

export function MonthTrendCard({ options, overview, step, upcomingLimit }: MonthTrendCardProps) {
  const locale = useLocale();
  const headingId = useId();
  const today = todayInBerlin();
  const newest = today.slice(0, 7);
  const [month, setMonth] = useState(newest);
  const cash = useCashBalance(month, options.trendAccounts);
  const trend = cash.data === undefined ? null : monthTrend(cash.data, today);
  const charted = trend !== null && trend.state !== 'notSynced' && trend.state !== 'noAccounts';
  const { projection, stale } = useTrendProjection({
    month,
    current: newest,
    shown: options.showProjection,
    overview,
    trendAccounts: options.trendAccounts,
    upcomingLimit,
    currency: cash.data?.currency ?? null,
  });

  return (
    <GridCard
      labelledBy={headingId}
      busy={cash.isPlaceholderData || stale}
      header={
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5">
          <h2 id={headingId} className="sr-only">
            Cash balance in {monthLabel(month, locale)}
          </h2>
          <MonthPager month={month} newest={newest} oldest={oldestTrendMonth(newest)} onChange={setMonth} />
          {charted ? (
            <TrendLegend
              projected={projection?.state === 'ready'}
              previous={options.showPreviousMonth ? monthName(shiftMonth(month, -1), locale) : null}
            />
          ) : null}
        </div>
      }
    >
      <CardContent className="set-height:flex set-height:grow set-height:flex-col">
        <div className="flex flex-col gap-5 set-height:grow">
          {cash.isPending ? (
            <TrendSkeleton step={step} />
          ) : cash.isError ? (
            <ErrorAlert
              title="Cash balance could not be loaded"
              message={messageFor(reasonOf(cash.error))}
              onRetry={() => void cash.refetch()}
            />
          ) : trend === null ? null : (
            <TrendBody
              cash={cash.data}
              trend={trend}
              today={today}
              options={options}
              overview={overview}
              projection={projection}
              step={step}
            />
          )}
        </div>
      </CardContent>
    </GridCard>
  );
}

/** `"2026-11"` → `"November"`. */
function monthName(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

/** The loading state; the chart's place is as high as the chart at the card's size step. */
function TrendSkeleton({ step }: { readonly step: number }) {
  return (
    <div role="status" aria-busy="true" aria-label="Cash balance, loading" className="flex flex-col gap-5 set-height:grow">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-32" />
      </div>
      <Skeleton
        className={cn(
          'w-full set-height:h-auto set-height:min-h-32 set-height:grow',
          step <= 0 ? 'h-40' : step === 1 ? 'h-48 @2xl/card:h-60' : 'h-64 @2xl/card:h-80',
        )}
      />
    </div>
  );
}

interface TrendBodyProps {
  readonly cash: CashBalance;
  readonly trend: MonthTrend;
  readonly today: string;
  readonly options: DashboardViewOptions;
  readonly overview: Overview;
  /** The current month's projection; `null` in a past month, with the option off or before it is read. */
  readonly projection: TrendProjection | null;
  /** The card's size step: the chart's height, step 1 as before steps. */
  readonly step: number;
}

/** The card below its pager, in the state the month's data is in. */
function TrendBody({ cash, trend, today, options, overview, projection, step }: TrendBodyProps) {
  const locale = useLocale();
  const label = useTrendFinding('Cash balance', cash, trend, today);
  const isCurrent = cash.month === today.slice(0, 7);
  const name = monthLabel(cash.month, locale);
  const { currency } = cash;
  if (currency === null) return <NoTrendAccounts />;
  if (trend.headline === null || label === null) {
    return <NotSynced name={name} loginsOf={isCurrent ? (logins) => trendLogins(overview, logins, options.trendAccounts) : null} />;
  }

  const day = (iso: string) => formatDay(iso, locale, today);
  const drawn = { ...cash, currency, days: chartDays(cash, today) };
  const first = `${cash.month}-01`;
  const monthEnd = cash.days.at(-1)?.day ?? first;
  const { amountMinor, asOf } = trend.headline;
  return (
    <>
      <div className="flex flex-col gap-4 @5xl/card:flex-row @5xl/card:items-end @5xl/card:justify-between">
        <div className="shrink-0">
          <HeadlineAmount amountMinor={amountMinor} currency={currency} />
          <p className="mt-2 text-sm text-muted-foreground">
            {asOf !== null ? `as of ${day(asOf)}` : isCurrent ? `Today, ${day(today)}` : `Month end, ${day(monthEnd)}`}
          </p>
          {/* The headline of the current month is `current`; a past month has no pending figure. */}
          {isCurrent && cash.current?.afterPendingMinor != null ? (
            <AfterPendingLine amountMinor={cash.current.afterPendingMinor} currency={currency} />
          ) : null}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm @xl/card:grid-cols-4 @5xl/card:gap-x-8 @5xl/card:whitespace-nowrap">
          {isCurrent ? (
            <>
              <Figure label={`Since ${day(first)}`} amountMinor={trend.sinceFirst} currency={currency} />
              {trend.versus === null ? null : (
                <Figure label={`Versus ${day(trend.versus.day)}`} amountMinor={trend.versus.amountMinor} currency={currency} />
              )}
              {projection === null ? null : <ProjectionFigures projection={projection} currency={currency} today={today} />}
            </>
          ) : (
            <Figure label={`Over ${monthName(cash.month, locale)}`} amountMinor={trend.overMonth} currency={currency} />
          )}
        </dl>
      </div>
      {trend.syncedThrough !== null ? (
        <p className="text-sm text-muted-foreground">Synced through {day(trend.syncedThrough)}.</p>
      ) : trend.state === 'unchanged' ? (
        <p className="text-sm text-muted-foreground">The balance did not change in {name}.</p>
      ) : null}
      <BalanceTrendChart
        cash={drawn}
        today={isCurrent ? today : null}
        compare={options.showPreviousMonth}
        shadeWeekends={options.shadeWeekends}
        previousLabel={monthName(shiftMonth(cash.month, -1), locale)}
        label={label}
        projection={isCurrent && projection?.state === 'ready' ? chartProjection(drawn, projection, today) : null}
        heightClassName={step <= 0 ? 'h-40' : step === 1 ? 'h-48 @2xl/card:h-60' : 'h-64 @2xl/card:h-80'}
      />
    </>
  );
}

interface FigureProps {
  readonly label: string;
  readonly amountMinor: string | null;
  readonly currency: string;
}

/** One change figure; a figure without both sides is not shown. */
function Figure({ label, amountMinor, currency }: FigureProps) {
  const signed = useShownChange();
  if (amountMinor === null) return null;
  const direction = directionOf(amountMinor);
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-1 flex items-center gap-1 font-medium tabular-nums', changeTone(amountMinor))}>
        {direction === 'up' ? <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {direction === 'down' ? <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {signed(amountMinor, currency)}
      </dd>
    </div>
  );
}

/** No account in the trend: the page settings choose them. */
function NoTrendAccounts() {
  const openPanel = usePagePanelOpener();
  return (
    <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center @2xl/card:min-h-60 set-height:min-h-0 set-height:grow">
      <p className="text-sm text-muted-foreground">Choose accounts for the trend in the page settings.</p>
      {openPanel === null ? null : (
        <Button type="button" variant="outline" size="sm" onClick={openPanel}>
          <SlidersHorizontalIcon aria-hidden="true" strokeWidth={1.75} />
          Open page settings
        </Button>
      )}
    </div>
  );
}

interface NotSyncedProps {
  readonly name: string;
  /** The logins a Sync now starts, from the user's logins; `null` in a past month, which a sync never reaches. */
  readonly loginsOf: ((logins: readonly BankLogin[]) => readonly string[]) | null;
}

/** A month without any balance: before the first sync, or not read yet. */
function NotSynced({ name, loginsOf }: NotSyncedProps) {
  return (
    <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center @2xl/card:min-h-60 set-height:min-h-0 set-height:grow">
      <p className="text-sm text-muted-foreground">No balance for {name} yet.</p>
      {loginsOf === null ? null : <TrendSyncNow loginsOf={loginsOf} />}
    </div>
  );
}

/** Sync now for every login behind the trend whose next action is Sync now; nothing without one. */
function TrendSyncNow({ loginsOf }: { readonly loginsOf: (logins: readonly BankLogin[]) => readonly string[] }) {
  const logins = useBankLogins();
  const sync = useSyncLogins();
  const loginIds = loginsOf(logins.data ?? []);
  if (loginIds.length === 0) return null;
  return (
    <>
      <Button type="button" size="sm" aria-disabled={sync.isPending || undefined} onClick={() => sync.mutate(loginIds)}>
        <RefreshCwIcon aria-hidden="true" strokeWidth={1.75} />
        Sync now
      </Button>
      {sync.isError ? <p className="text-sm text-destructive">{messageFor(reasonOf(sync.error))}</p> : null}
    </>
  );
}
