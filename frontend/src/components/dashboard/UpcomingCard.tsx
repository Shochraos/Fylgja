import { Link } from '@tanstack/react-router';
import { ArrowRightIcon } from 'lucide-react';
import { useId } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type Overview, useForecastUpcoming } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { type ForecastEntry, forecastAccounts } from '@/lib/month-trend';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// The dashboard's Coming up card: the next entries the forecast expects on the
// trend's cash accounts, planned events included, in the order the API answers.
// The forecast reads only accounts the user owns and a login still syncs, so a
// trend with any other account gets the same line as too little history.

interface UpcomingCardProps {
  /** The overview the page already read: the names of the cash accounts and whether the forecast can read them. */
  readonly overview: Overview;
  /** The trend's accounts from the page options; `null` means the owned checking accounts. */
  readonly trendAccounts: readonly string[] | null;
}

export function UpcomingCard({ overview, trendAccounts }: UpcomingCardProps) {
  const headingId = useId();
  const accounts = forecastAccounts(overview, trendAccounts);
  const upcoming = useForecastUpcoming(accounts ?? [], accounts !== null);

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            Coming up
          </h2>
          <CardDescription>From your monthly payments</CardDescription>
          <CardAction>
            <Button asChild size="sm" variant="ghost" className="-mr-2">
              <Link to="/forecast">
                Forecast
                <ArrowRightIcon aria-hidden="true" strokeWidth={1.75} />
              </Link>
            </Button>
          </CardAction>
        </CardHeader>
        {accounts === null || upcoming.data?.status === 'notEnoughHistory' ? (
          <OneLine text="Not enough history yet" />
        ) : upcoming.data !== undefined ? (
          upcoming.data.entries.length === 0 ? (
            <OneLine text="Nothing expected" />
          ) : (
            <Entries entries={upcoming.data.entries} currency={upcoming.data.currency} overview={overview} />
          )
        ) : upcoming.isError ? (
          <CardContent>
            <ErrorAlert
              title="Coming up could not be loaded"
              message={messageFor(reasonOf(upcoming.error))}
              onRetry={() => void upcoming.refetch()}
            />
          </CardContent>
        ) : (
          <CardContent>
            <div role="status" aria-busy="true" aria-label="Coming up, loading" className="flex flex-col gap-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </CardContent>
        )}
      </Card>
    </section>
  );
}

function OneLine({ text }: { readonly text: string }) {
  return (
    <CardContent>
      <p className="text-sm text-muted-foreground">{text}</p>
    </CardContent>
  );
}

interface EntriesProps {
  readonly entries: readonly ForecastEntry[];
  readonly currency: string;
  readonly overview: Overview;
}

function Entries({ entries, currency, overview }: EntriesProps) {
  const names = new Map(ownedBankAccounts(overview).map(({ id, displayName }) => [id, displayName]));
  return (
    <ul className="flex flex-col px-2">
      {entries.map((entry) => (
        <EntryRow
          key={`${entry.sourceId}-${entry.day}`}
          entry={entry}
          currency={currency}
          account={entry.kind === 'planned' ? 'Planned' : entry.accountId === null ? undefined : names.get(entry.accountId)}
        />
      ))}
    </ul>
  );
}

interface EntryRowProps {
  readonly entry: ForecastEntry;
  readonly currency: string;
  /** The cash account's name, or Planned for a planned event; none when the overview no longer lists the account. */
  readonly account: string | undefined;
}

function EntryRow({ entry, currency, account }: EntryRowProps) {
  const titleId = useId();
  const locale = useLocale();
  const signed = useShownChange();
  const rises = BigInt(entry.amountMinor) > 0n;

  return (
    <li aria-labelledby={titleId}>
      <Item size="sm">
        <ItemMedia className="w-10">
          <time dateTime={entry.day} className="flex flex-col items-center text-xs text-muted-foreground">
            <span>{monthOf(entry.day, locale)}</span>
            <span className="text-sm font-semibold text-foreground tabular-nums">{Number(entry.day.slice(8))}</span>
          </time>
        </ItemMedia>
        <ItemContent>
          <ItemTitle id={titleId}>{entry.name}</ItemTitle>
          {account === undefined ? null : <ItemDescription>{account}</ItemDescription>}
        </ItemContent>
        <ItemActions>
          {/* The tone keeps the direction while amounts are hidden, as on the other cards. */}
          <span className={cn('font-medium tabular-nums', rises && 'text-positive')}>{signed(entry.amountMinor, currency)}</span>
        </ItemActions>
      </Item>
    </li>
  );
}

/** `"2026-12-27"` → `"Dec"` in the user's locale. */
function monthOf(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}
