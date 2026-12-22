import { ChevronLeftIcon, ChevronRightIcon, TriangleAlertIcon } from 'lucide-react';
import { useId } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card, CardAction, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type ForecastDays, useForecastDays } from '@/lib/dashboard-reads';
import { calendarWeeks } from '@/lib/forecast-calendar';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { formatDayMonth, formatMonth, formatWeekday } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { ForecastAgenda } from './ForecastAgenda';
import { ForecastDay, OutsideDay } from './ForecastDay';
import type { ForecastMonth } from './ForecastMonthTile';
import { entryKinds, KindIcon, kindOrder } from './forecast-kinds';

// The days of one forecast month: a Monday-first grid with the projected cash
// and the scheduled entries of each day, the lowest day marked, and below
// `@5xl` an agenda of the entries. Previous and next move within the months
// the forecast lists. The small size step shows only the agenda.

type ReadyDays = Extract<ForecastDays, { status: 'ready' }>;

interface ForecastCalendarProps {
  readonly forecast: ReadyForecast;
  /** The month shown, `YYYY-MM`; one the forecast lists. */
  readonly month: string;
  readonly onMonth: (month: string) => void;
  /** The cash accounts the forecast reads. */
  readonly accounts: readonly string[];
  /** The card's size step: 0 lists the entries instead of the day grid. */
  readonly step: number;
}

export function ForecastCalendar({ forecast, month, onMonth, accounts, step }: ForecastCalendarProps) {
  const headingId = useId();
  const locale = useLocale();
  const days = useForecastDays(month, accounts, true);
  const index = forecast.months.findIndex((figures) => figures.month === month);
  const figures = forecast.months[index];
  const previous = forecast.months[index - 1]?.month;
  const next = forecast.months[index + 1]?.month;
  const title = formatMonth(month, locale, 'long');
  const ready = days.data?.status === 'ready' ? days.data : undefined;
  const projected = ready?.days.filter((day) => !day.booked) ?? [];

  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {title}
          </h2>
          {ready === undefined || figures === undefined ? null : (
            <CardDescription>
              <MonthDescription figures={figures} lowest={ready.lowest} currency={forecast.currency} />
            </CardDescription>
          )}
          <CardAction>
            <ButtonGroup>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Previous month"
                aria-disabled={previous === undefined || undefined}
                onClick={() => {
                  if (previous !== undefined) onMonth(previous);
                }}
              >
                <ChevronLeftIcon aria-hidden="true" strokeWidth={1.75} />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Next month"
                aria-disabled={next === undefined || undefined}
                onClick={() => {
                  if (next !== undefined) onMonth(next);
                }}
              >
                <ChevronRightIcon aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </ButtonGroup>
          </CardAction>
        </CardHeader>
        <CardContent>
          {ready !== undefined ? (
            step > 0 ? (
              <div className="flex flex-col gap-4">
                <Legend />
                <MonthDays month={month} days={ready} headingId={headingId} />
                <ForecastAgenda month={month} days={projected} currency={ready.currency} alone={false} />
              </div>
            ) : (
              <ForecastAgenda month={month} days={projected} currency={ready.currency} alone />
            )
          ) : days.data?.status === 'notEnoughHistory' ? (
            <p className="text-sm text-muted-foreground">Not enough history yet</p>
          ) : days.isError ? (
            <ErrorAlert title="Month could not be loaded" message={messageFor(reasonOf(days.error))} onRetry={() => void days.refetch()} />
          ) : (
            <div role="status" aria-busy="true" aria-label={`${title}, loading`}>
              <Skeleton className={step > 0 ? 'h-72 w-full @3xl/card:h-176' : 'h-40 w-full'} />
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

interface MonthDescriptionProps {
  readonly figures: ForecastMonth;
  readonly lowest: ReadyDays['lowest'];
  readonly currency: string;
}

/** Where the month's cash starts (today's, in the current month), its lowest and where it ends. */
function MonthDescription({ figures, lowest, currency }: MonthDescriptionProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const start = `${figures.current ? 'Today' : 'Starts at'} ${shown(figures.cashStartMinor, currency)}`;
  const low = lowest === null ? '' : `, lowest ${shown(lowest.amountMinor, currency)} on ${formatDayMonth(lowest.day, locale)}`;
  return `${start}${low}, ends at ${shown(figures.cashEndMinor, currency)}`;
}

/** What the chips' icons and the tinted day mean. */
function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {kindOrder.map((kind) => (
        <li key={kind} className="flex items-center gap-1.5">
          {/* The mark the days use: a dot below @3xl, a chip with the kind's icon from @3xl. */}
          <span className={cn('size-2 rounded-full @3xl/card:hidden', entryKinds[kind].dot)} />
          <span className={cn('hidden size-4 items-center justify-center rounded-sm @3xl/card:flex', entryKinds[kind].chip)}>
            <KindIcon kind={kind} labelled={false} className="size-3" />
          </span>
          {entryKinds[kind].label}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span className="flex size-4 items-center justify-center rounded-sm border border-warning/60 bg-warning-subtle">
          <TriangleAlertIcon aria-hidden="true" strokeWidth={2} className="size-3 text-warning-foreground" />
        </span>
        Lowest cash of the month
      </li>
    </ul>
  );
}

interface MonthDaysProps {
  readonly month: string;
  readonly days: ReadyDays;
  /** The card title, which names the grid. */
  readonly headingId: string;
}

/** The weekday row and the grid of day cells, Monday first. */
function MonthDays({ month, days, headingId }: MonthDaysProps) {
  const locale = useLocale();
  const weeks = calendarWeeks(month);
  const projected = new Map(days.days.filter((day) => !day.booked).map((day) => [day.day, day]));

  return (
    <div>
      <ol aria-hidden="true" className="grid grid-cols-7 pb-1.5 text-center text-xs font-medium text-muted-foreground">
        {(weeks[0] ?? []).map(({ day }) => (
          <li key={day}>{formatWeekday(day, locale)}</li>
        ))}
      </ol>
      <ol aria-labelledby={headingId} className="grid grid-cols-7 gap-px border-y bg-border">
        {weeks.flat().map(({ day, inMonth }) => {
          const figures = projected.get(day);
          return inMonth ? (
            <ForecastDay
              key={day}
              day={day}
              cashMinor={figures?.cashMinor ?? null}
              entries={figures?.entries ?? []}
              lowest={days.lowest?.day === day}
              currency={days.currency}
            />
          ) : (
            <OutsideDay key={day} day={day} />
          );
        })}
      </ol>
    </div>
  );
}
