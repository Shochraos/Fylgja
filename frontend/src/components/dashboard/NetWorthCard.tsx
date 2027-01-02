import { ArrowDownRightIcon, ArrowUpRightIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { useFullForm } from '@/components/layout/card-room';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type HistoryMonths, type Overview, useNetWorthHistory } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { allocationShares, depotPaidIn, historyBars, type NetWorthTotal, previousMonthEnd } from '@/lib/net-worth-figures';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import type { DashboardViewOptions } from '@/lib/view-options';
import { AfterPendingLine } from './AfterPendingLine';
import { AllocationBar, assetBuckets } from './AllocationBar';
import { changeTone } from './change-tone';
import { HeadlineAmount } from './HeadlineAmount';
import { NetWorthHistoryChart } from './NetWorthHistoryChart';
import { NotCountedNote } from './NotCountedNote';

// The dashboard's net worth: the total per currency with its change since the
// last month end, the month-end history of the first currency, the assets'
// allocation and the breakdown by bucket. The smallest size step leaves the
// history out, and so does a set height without room for it.

const historyMonths = { '6m': 6, '12m': 12, '24m': 24, all: 36 } as const satisfies Record<DashboardViewOptions['history'], HistoryMonths>;

interface NetWorthCardProps {
  readonly options: DashboardViewOptions;
  /** The page's overview, read for the same counted buckets. */
  readonly overview: Overview;
  /** `overview` is still the answer from before the last option change. */
  readonly stale: boolean;
  /** The card's size step: no history at 0, a taller history at 2. */
  readonly step: number;
}

export function NetWorthCard({ options, overview, stale, step }: NetWorthCardProps) {
  const headingId = useId();
  const locale = useLocale();
  const today = todayInBerlin();
  const { totals, missing } = overview.netWorth;
  const [first] = totals;
  const counted = { investments: options.countInvestments, liabilities: options.subtractCreditCards };
  const withHistory = first !== undefined && step > 0;
  const history = useNetWorthHistory(historyMonths[options.history], counted, withHistory);

  return (
    <GridCard
      labelledBy={headingId}
      busy={stale || (withHistory && history.isPlaceholderData)}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Net worth
          </h2>
        </CardHeader>
      }
    >
      {/* Grows for the history alone: without it the height that is left stays below the breakdown. */}
      <CardContent className="set-height:flex set-height:flex-col set-height:has-data-full-form:grow">
        <div className="flex flex-col gap-5 set-height:has-data-full-form:grow">
          {first === undefined ? (
            <p className="text-sm text-muted-foreground">No balance yet.</p>
          ) : (
            <ul aria-label="Totals" className="flex flex-col gap-3">
              {totals.map((total) => (
                <li key={total.currency}>
                  <Headline total={total} since={formatDay(previousMonthEnd(today), locale, today)} />
                </li>
              ))}
            </ul>
          )}
          <NotCountedNote overview={overview} missing={missing} />
          {withHistory ? <History history={history} currency={first.currency} today={today} tall={step > 1} /> : null}
          {totals.map((total) => (
            <Breakdown key={total.currency} total={total} overview={overview} named={totals.length > 1} />
          ))}
        </div>
      </CardContent>
    </GridCard>
  );
}

type Direction = 'up' | 'down' | 'unchanged';

function directionOf(minor: string): Direction {
  const change = BigInt(minor);
  return change > 0n ? 'up' : change < 0n ? 'down' : 'unchanged';
}

/** One currency's total and its change since the last month end. */
function Headline({ total, since }: { readonly total: NetWorthTotal; readonly since: string }) {
  const signed = useShownChange();
  const change = total.changeSinceMonthEnd;
  const direction = change === null ? null : directionOf(change.amountMinor);
  return (
    <>
      <HeadlineAmount amountMinor={total.total.amountMinor} currency={total.currency} />
      {change === null || direction === null ? null : (
        <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm">
          <span className={cn('flex items-center gap-1 font-medium tabular-nums', changeTone(change.amountMinor))}>
            {direction === 'up' ? <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} /> : null}
            {direction === 'down' ? <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} /> : null}
            {signed(change.amountMinor, change.currency)}
          </span>
          <span className="text-muted-foreground">since {since}</span>
        </p>
      )}
      {total.afterPending === null ? null : <AfterPendingLine amountMinor={total.afterPending.amountMinor} currency={total.currency} />}
    </>
  );
}

interface HistoryProps {
  /** The card's read of the history. */
  readonly history: ReturnType<typeof useNetWorthHistory>;
  readonly currency: string;
  readonly today: string;
  /** The taller history of the largest size step. */
  readonly tall: boolean;
}

/** The smallest history chart (`min-h-24`) and the gap beside it, in pixels. */
const historyRoom = 96 + 20;

/** The month-end history of `currency` while the card has room for it, with its own loading and error states. */
function History({ history, currency, today, tall }: HistoryProps) {
  const fits = useFullForm(historyRoom);
  if (!fits) return null;
  if (history.isPending) {
    return (
      <div
        data-full-form=""
        role="status"
        aria-busy="true"
        aria-label="Net worth history, loading"
        className="set-height:flex set-height:grow set-height:flex-col"
      >
        <Skeleton className={cn('w-full set-height:h-auto set-height:min-h-24 set-height:grow', tall ? 'h-48' : 'h-32')} />
      </div>
    );
  }
  if (history.isError) {
    return (
      <div data-full-form="" className="set-height:grow">
        <ErrorAlert
          title="Net worth history could not be loaded"
          message={messageFor(reasonOf(history.error))}
          onRetry={() => void history.refetch()}
        />
      </div>
    );
  }
  const bars = historyBars(history.data.points, currency);
  return bars.length === 0 ? null : (
    <div data-full-form="" className="set-height:flex set-height:grow set-height:flex-col">
      <NetWorthHistoryChart bars={bars} currency={currency} today={today} heightClassName={tall ? 'h-48' : 'h-32'} />
    </div>
  );
}

const otherBuckets = [
  { key: 'liabilities', label: 'Credit cards', swatch: 'bg-chart-3' },
  { key: 'other', label: 'Other', swatch: 'bg-chart-5' },
] as const;

interface BreakdownProps {
  readonly total: NetWorthTotal;
  readonly overview: Overview;
  /** More than one currency: each breakdown names its own. */
  readonly named: boolean;
}

/** One currency's allocation bar and its buckets; a bucket the API leaves out is not listed. */
function Breakdown({ total, overview, named }: BreakdownProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { split, currency } = total;
  const assets = split.cash !== null || split.savings !== null || split.investments !== null;
  const percent = new Intl.NumberFormat(locale, { style: 'percent' });
  // The same whole-percent shares the allocation bar states.
  const shares = allocationShares(split);
  const holdings = depotPaidIn(overview, currency);
  return (
    <div className="flex flex-col gap-3">
      {named ? <p className="text-xs font-medium text-muted-foreground">{currency}</p> : null}
      {assets ? <AllocationBar split={split} /> : null}
      <dl className="flex flex-col text-sm">
        {assetBuckets.map(({ key, label, swatch }) => {
          const amount = split[key];
          if (amount === null) return null;
          return (
            <BucketRow
              key={key}
              label={label}
              swatch={swatch}
              share={percent.format(shares[key] / 100)}
              amount={shown(amount.amountMinor, currency)}
            >
              {key === 'investments' && holdings !== null ? <PaidIn {...holdings} currency={currency} /> : null}
            </BucketRow>
          );
        })}
        {otherBuckets.map(({ key, label, swatch }) => {
          const amount = split[key];
          return amount === null ? null : (
            <BucketRow key={key} label={label} swatch={swatch} share={null} amount={shown(amount.amountMinor, currency)} />
          );
        })}
      </dl>
    </div>
  );
}

interface BucketRowProps {
  readonly label: string;
  readonly swatch: string;
  readonly share: string | null;
  readonly amount: string;
  readonly children?: ReactNode;
}

function BucketRow({ label, swatch, share, amount, children }: BucketRowProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 border-b py-2.5 last:border-b-0">
      <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', swatch)} />
      <dt className="flex-1">{label}</dt>
      {share === null ? null : <dd className="text-muted-foreground tabular-nums">{share}</dd>}
      <dd className="min-w-24 text-right font-medium tabular-nums">{amount}</dd>
      {children}
    </div>
  );
}

interface PaidInProps {
  readonly paidIn: string;
  readonly gain: string;
  readonly currency: string;
}

/** What the counted holdings were bought for, and what they gained. */
function PaidIn({ paidIn, gain, currency }: PaidInProps) {
  const shown = useShownAmount();
  const signed = useShownChange();
  return (
    <dd className="mt-1 w-full pl-5 text-xs text-muted-foreground tabular-nums">
      <span>{shown(paidIn, currency)} paid in</span> · <span className={cn(changeTone(gain))}>{signed(gain, currency)} gain</span>
    </dd>
  );
}
