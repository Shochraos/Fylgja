import { useId } from 'react';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { atStep, holdingLimits } from '@/lib/card-layout/card-steps';
import { type DepotLatest, useDepotLatest } from '@/lib/dashboard-reads';
import { formatDecimal } from '@/lib/decimal-text';
import type { DepotCardDepot } from '@/lib/depot-card-depots';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { hiddenAmount, useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { DetailParts } from './DetailParts';
import { HeadlineAmount } from './HeadlineAmount';

// The dashboard's Depot card: one depot the user can see, with the overview's
// value (the figure the banks card shows) and the holdings of its newest
// statement. The size step sets how many holdings it lists.

type Holding = DepotLatest['holdings'][number];

interface DepotCardProps {
  readonly depot: DepotCardDepot;
  /** The card's size step: 3, 8 or all holdings. */
  readonly step: number;
}

export function DepotCard({ depot, step }: DepotCardProps) {
  const headingId = useId();
  const locale = useLocale();
  const today = todayInBerlin();
  const latest = useDepotLatest(depot.id);
  const { value } = depot.depot;
  // Without a value for each holding the overview has none for the depot; the statement still has its day.
  const day = value?.statementDate ?? latest.data?.statement?.statementDate;

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold wrap-anywhere">
            {depot.label}
          </h2>
          <CardDescription>
            <DetailParts parts={depot.detailParts} />
          </CardDescription>
        </CardHeader>
      }
    >
      {day === undefined ? null : (
        <CardContent>
          <div className="flex flex-col gap-2">
            {value === null ? null : <HeadlineAmount amountMinor={value.amountMinor} currency={value.currency} />}
            <p className="text-sm text-muted-foreground">as of {formatDay(day, locale, today)}</p>
          </div>
        </CardContent>
      )}
      {latest.data !== undefined ? (
        <Holdings latest={latest.data} limit={atStep(holdingLimits, step)} />
      ) : latest.isError ? (
        <CardContent>
          <ErrorAlert
            title="Holdings could not be loaded"
            message={messageFor(reasonOf(latest.error))}
            onRetry={() => void latest.refetch()}
          />
        </CardContent>
      ) : (
        <CardContent>
          <div role="status" aria-busy="true" aria-label={`${depot.label}, loading`} className="flex flex-col gap-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </CardContent>
      )}
    </GridCard>
  );
}

/** Largest value first, then those without a value; equal ones in the statement's order. */
function byValue(a: Holding, b: Holding): number {
  if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null) || a.position - b.position;
  const difference = BigInt(b.value.amountMinor) - BigInt(a.value.amountMinor);
  return difference > 0n ? 1 : difference < 0n ? -1 : a.position - b.position;
}

interface HoldingsProps {
  readonly latest: DepotLatest;
  readonly limit: number;
}

function Holdings({ latest, limit }: HoldingsProps) {
  const count = latest.holdings.length;
  if (latest.statement === null || count === 0) {
    return (
      <CardContent>
        <p className="text-sm text-muted-foreground">{latest.statement === null ? 'Not synced yet.' : 'No holdings.'}</p>
      </CardContent>
    );
  }
  const more = count - limit;
  return (
    <>
      <ul className="flex flex-col px-2">
        {[...latest.holdings]
          .sort(byValue)
          .slice(0, limit)
          .map((holding) => (
            <HoldingRow key={holding.position} holding={holding} />
          ))}
      </ul>
      {more > 0 ? (
        <CardContent>
          <p className="text-sm text-muted-foreground">
            {more} more {more === 1 ? 'holding' : 'holdings'}
          </p>
        </CardContent>
      ) : null}
    </>
  );
}

function HoldingRow({ holding }: { readonly holding: Holding }) {
  const titleId = useId();
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const { name, isin, wkn, quantity, quantityKind, value } = holding;
  // Hidden with the amounts: a nominal is one, and units times the public price give the value away. So does "unit",
  // which stands for exactly one.
  const count = hidden ? hiddenAmount : formatDecimal(quantity, locale);
  const kind = quantityKind === 'nominal' ? 'nominal' : !hidden && quantity === '1' ? 'unit' : 'units';

  return (
    <li aria-labelledby={titleId}>
      <Item size="sm">
        <ItemContent>
          <ItemTitle id={titleId}>
            {/* The name wraps rather than truncating: two funds can differ only at the end of it. */}
            <span className="wrap-anywhere whitespace-normal">{name ?? isin ?? wkn}</span>
          </ItemTitle>
          <ItemDescription>
            <span className="tabular-nums">
              {count} {kind}
            </span>
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {value === null ? (
            <span className="text-xs text-muted-foreground">No value</span>
          ) : (
            <span className="font-medium tabular-nums">{shown(value.amountMinor, value.currency)}</span>
          )}
        </ItemActions>
      </Item>
    </li>
  );
}
