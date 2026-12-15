import { ArrowDownRightIcon, ArrowUpRightIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type HistoryMonths, type Overview, useNetWorthHistory } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { allocationShares, depotPaidIn, historyBars, itemNames, type NetWorthTotal, previousMonthEnd } from '@/lib/net-worth-figures';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import type { DashboardViewOptions } from '@/lib/view-options';
import { AllocationBar, assetBuckets } from './AllocationBar';
import { NetWorthHistoryChart } from './NetWorthHistoryChart';

// The dashboard's net worth: the total per currency with its change since the
// last month end, the month-end history of the first currency, the assets'
// allocation and the breakdown by bucket.

const historyMonths = { '6m': 6, '12m': 12, '24m': 24, all: 36 } as const satisfies Record<DashboardViewOptions['history'], HistoryMonths>;

interface NetWorthCardProps {
  readonly options: DashboardViewOptions;
  /** The overview the page already read with the same counted buckets. */
  readonly overview: Overview;
}

export function NetWorthCard({ options, overview }: NetWorthCardProps) {
  const headingId = useId();
  const locale = useLocale();
  const today = todayInBerlin();
  const { totals, missing } = overview.netWorth;
  const [first] = totals;
  const missingNames = itemNames(overview, missing);

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Net worth
          </h2>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-5">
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
            {missingNames.length === 0 ? null : (
              <p className="text-sm text-muted-foreground">
                Not counted: {new Intl.ListFormat(locale, { type: 'conjunction' }).format(missingNames)}, no balance yet.
              </p>
            )}
            {first === undefined ? null : <History options={options} currency={first.currency} today={today} />}
            {totals.map((total) => (
              <Breakdown key={total.currency} total={total} overview={overview} named={totals.length > 1} />
            ))}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

type Direction = 'up' | 'down' | 'unchanged';

function directionOf(minor: string): Direction {
  const change = BigInt(minor);
  return change > 0n ? 'up' : change < 0n ? 'down' : 'unchanged';
}

const directionColour: Record<Direction, string | null> = { up: 'text-positive', down: 'text-negative', unchanged: null };

/** `amount` with a plus sign when it rises; a masked amount keeps no sign. */
function useSignedAmount(): (minor: string, currency: string) => string {
  const shown = useShownAmount();
  const hidden = useAmountsHidden();
  return (minor, currency) => (directionOf(minor) === 'up' && !hidden ? `+${shown(minor, currency)}` : shown(minor, currency));
}

/** One currency's total and its change since the last month end. */
function Headline({ total, since }: { readonly total: NetWorthTotal; readonly since: string }) {
  const shown = useShownAmount();
  const signed = useSignedAmount();
  const change = total.changeSinceMonthEnd;
  const direction = change === null ? null : directionOf(change.amountMinor);
  return (
    <>
      <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{shown(total.total.amountMinor, total.currency)}</p>
      {change === null || direction === null ? null : (
        <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm">
          <span className={cn('flex items-center gap-1 font-medium tabular-nums', directionColour[direction])}>
            {direction === 'up' ? <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} /> : null}
            {direction === 'down' ? <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} /> : null}
            {signed(change.amountMinor, change.currency)}
          </span>
          <span className="text-muted-foreground">since {since}</span>
        </p>
      )}
    </>
  );
}

interface HistoryProps {
  readonly options: DashboardViewOptions;
  readonly currency: string;
  readonly today: string;
}

/** The month-end history of `currency`, with its own loading and error states. */
function History({ options, currency, today }: HistoryProps) {
  const history = useNetWorthHistory(historyMonths[options.history], {
    investments: options.countInvestments,
    liabilities: options.subtractCreditCards,
  });
  if (history.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label="Net worth history, loading">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (history.isError) {
    return (
      <ErrorAlert
        title="Net worth history could not be loaded"
        message={messageFor(reasonOf(history.error))}
        onRetry={() => void history.refetch()}
      />
    );
  }
  const bars = historyBars(history.data.points, currency);
  return bars.length === 0 ? null : <NetWorthHistoryChart bars={bars} currency={currency} today={today} />;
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
  const signed = useSignedAmount();
  return (
    <dd className="mt-1 w-full pl-5 text-xs text-muted-foreground tabular-nums">
      <span>{shown(paidIn, currency)} paid in</span> ·{' '}
      <span className={cn(directionColour[directionOf(gain)])}>{signed(gain, currency)} gain</span>
    </dd>
  );
}
