import { ArrowDownRightIcon, ArrowUpRightIcon, RefreshCwIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { usePagePanelOpener } from '@/components/shell/page-panel-opener';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useSyncNow } from '@/lib/bank-login-actions';
import { useBankLogins } from '@/lib/bank-logins';
import { todayInBerlin } from '@/lib/berlin-day';
import { type CashBalance, type Overview, useCashBalance } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { type MonthTrend, monthTrend, oldestTrendMonth, shiftMonth, trendLogins } from '@/lib/month-trend';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import type { BankLogin } from '@/lib/sync-state';
import { cn } from '@/lib/utils';
import type { DashboardViewOptions } from '@/lib/view-options';
import { BalanceTrendChart } from './BalanceTrendChart';
import { MonthPager, monthLabel } from './MonthPager';

// The dashboard's month trend: the cash balance of one month, its figures,
// the stepped chart and the state the month's data is in.

interface MonthTrendCardProps {
  readonly options: DashboardViewOptions;
  /** The overview the page already read: which bank logins sit behind the trend's accounts. */
  readonly overview: Overview;
}

export function MonthTrendCard({ options, overview }: MonthTrendCardProps) {
  const locale = useLocale();
  const headingId = useId();
  const today = todayInBerlin();
  const newest = today.slice(0, 7);
  const [month, setMonth] = useState(newest);
  const cash = useCashBalance(month, options.trendAccounts);
  const trend = cash.data === undefined ? null : monthTrend(cash.data, today);
  const charted = trend !== null && trend.state !== 'notSynced' && trend.state !== 'noAccounts';

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5">
          <h2 id={headingId} className="sr-only">
            Cash balance in {monthLabel(month, locale)}
          </h2>
          <MonthPager month={month} newest={newest} oldest={oldestTrendMonth(newest)} onChange={setMonth} />
          {charted ? <TrendLegend previous={options.compareLastMonth ? monthName(shiftMonth(month, -1), locale) : null} /> : null}
        </div>
        <CardContent>
          <div className="flex flex-col gap-5">
            {cash.isPending ? (
              <TrendSkeleton />
            ) : cash.isError ? (
              <ErrorAlert
                title="Cash balance could not be loaded"
                message={messageFor(reasonOf(cash.error))}
                onRetry={() => void cash.refetch()}
              />
            ) : trend === null ? null : (
              <TrendBody cash={cash.data} trend={trend} today={today} options={options} overview={overview} />
            )}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

/** `"2026-11"` → `"November"`. */
function monthName(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

function TrendLegend({ previous }: { readonly previous: string | null }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-0.5 w-4 rounded-full bg-chart-1" />
        Balance
      </li>
      {previous === null ? null : (
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="w-4 border-t-2 border-dotted border-muted-foreground/60" />
          {previous}
        </li>
      )}
    </ul>
  );
}

function TrendSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Cash balance, loading" className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-32" />
      </div>
      <Skeleton className="h-48 w-full @2xl/main:h-60" />
    </div>
  );
}

interface TrendBodyProps {
  readonly cash: CashBalance;
  readonly trend: MonthTrend;
  readonly today: string;
  readonly options: DashboardViewOptions;
  readonly overview: Overview;
}

/** The card below its pager, in the state the month's data is in. */
function TrendBody({ cash, trend, today, options, overview }: TrendBodyProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const hidden = useAmountsHidden();
  const isCurrent = cash.month === today.slice(0, 7);
  const name = monthLabel(cash.month, locale);
  const { currency } = cash;
  if (currency === null) return <NoTrendAccounts />;
  if (trend.headline === null) {
    return <NotSynced name={name} loginsOf={isCurrent ? (logins) => trendLogins(overview, logins, options.trendAccounts) : null} />;
  }

  const day = (iso: string) => formatDay(iso, locale, today);
  const first = `${cash.month}-01`;
  const monthEnd = cash.days.at(-1)?.day ?? first;
  const { amountMinor, asOf } = trend.headline;
  const change = isCurrent ? trend.sinceFirst : trend.overMonth;
  const finding = {
    month: name,
    amount: hidden ? null : shown(amountMinor, currency),
    day: day(asOf ?? (isCurrent ? today : monthEnd)),
    change: change === null ? null : { direction: directionOf(change), amount: hidden ? null : shown(absolute(change), currency) },
    since: day(first),
  };
  return (
    <>
      <div className="flex flex-col gap-4 @5xl/main:flex-row @5xl/main:items-end @5xl/main:justify-between">
        <div className="shrink-0">
          <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{shown(amountMinor, currency)}</p>
          <p className="mt-2 text-sm text-muted-foreground">
            {asOf !== null ? `as of ${day(asOf)}` : isCurrent ? `Today, ${day(today)}` : `Month end, ${day(monthEnd)}`}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm @xl/main:grid-cols-4 @5xl/main:gap-x-8 @5xl/main:whitespace-nowrap">
          {isCurrent ? (
            <>
              <Figure label={`Since ${day(first)}`} amountMinor={trend.sinceFirst} currency={currency} />
              {trend.versus === null ? null : (
                <Figure label={`Versus ${day(trend.versus.day)}`} amountMinor={trend.versus.amountMinor} currency={currency} />
              )}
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
        cash={{ ...cash, currency }}
        today={isCurrent ? today : null}
        compare={options.compareLastMonth}
        shadeWeekends={options.shadeWeekends}
        previousLabel={monthName(shiftMonth(cash.month, -1), locale)}
        label={trendFinding(finding)}
      />
    </>
  );
}

type Direction = 'up' | 'down' | 'unchanged';

function directionOf(minor: string): Direction {
  const change = BigInt(minor);
  return change > 0n ? 'up' : change < 0n ? 'down' : 'unchanged';
}

function absolute(minor: string): string {
  return minor.startsWith('-') ? minor.slice(1) : minor;
}

interface Finding {
  readonly month: string;
  /** The headline balance as shown; `null` while amounts are hidden. */
  readonly amount: string | null;
  readonly day: string;
  readonly change: { readonly direction: Direction; readonly amount: string | null } | null;
  readonly since: string;
}

/**
 * The chart's text alternative: "Cash balance in December 2026: €1,284.50 on
 * 15 Dec, down €412.10 since 1 Dec." With amounts hidden it keeps the direction
 * only: "Cash balance in December 2026 on 15 Dec, down since 1 Dec."
 */
function trendFinding({ month, amount, day, change, since }: Finding): string {
  const balance = amount === null ? `Cash balance in ${month} on ${day}` : `Cash balance in ${month}: ${amount} on ${day}`;
  if (change === null) return `${balance}.`;
  if (change.direction === 'unchanged') return `${balance}, unchanged since ${since}.`;
  const moved = change.amount === null ? change.direction : `${change.direction} ${change.amount}`;
  return `${balance}, ${moved} since ${since}.`;
}

interface FigureProps {
  readonly label: string;
  readonly amountMinor: string | null;
  readonly currency: string;
}

/** One change figure; a figure without both sides is not shown. */
function Figure({ label, amountMinor, currency }: FigureProps) {
  const shown = useShownAmount();
  const hidden = useAmountsHidden();
  if (amountMinor === null) return null;
  const direction = directionOf(amountMinor);
  const text = shown(amountMinor, currency);
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'mt-1 flex items-center gap-1 font-medium tabular-nums',
          direction === 'up' ? 'text-positive' : direction === 'down' ? 'text-negative' : null,
        )}
      >
        {direction === 'up' ? <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {direction === 'down' ? <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {direction === 'up' && !hidden ? `+${text}` : text}
      </dd>
    </div>
  );
}

/** No account in the trend: the page settings choose them. */
function NoTrendAccounts() {
  const openPanel = usePagePanelOpener();
  return (
    <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center @2xl/main:min-h-60">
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
    <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center @2xl/main:min-h-60">
      <p className="text-sm text-muted-foreground">No balance for {name} yet.</p>
      {loginsOf === null ? null : <TrendSyncNow loginsOf={loginsOf} />}
    </div>
  );
}

/** Sync now for every login behind the trend whose next action is Sync now; nothing without one. */
function TrendSyncNow({ loginsOf }: { readonly loginsOf: (logins: readonly BankLogin[]) => readonly string[] }) {
  const logins = useBankLogins();
  const sync = useSyncNow();
  const loginIds = loginsOf(logins.data ?? []);
  if (loginIds.length === 0) return null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        aria-disabled={sync.isPending || undefined}
        onClick={() => {
          for (const loginId of loginIds) sync.mutate(loginId);
        }}
      >
        <RefreshCwIcon aria-hidden="true" strokeWidth={1.75} />
        Sync now
      </Button>
      {sync.isError ? <p className="text-sm text-destructive">{messageFor(reasonOf(sync.error))}</p> : null}
    </>
  );
}
