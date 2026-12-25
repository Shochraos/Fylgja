import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { type CardRoom, useCardRoom } from '@/components/layout/card-room';
import { GridCard } from '@/components/layout/GridCard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { type CalendarEntriesMode, entriesInMode } from '@/lib/calendar-entries';
import { type ForecastDays, useForecastDays } from '@/lib/dashboard-reads';
import { calendarWeeks, monthsFrom } from '@/lib/forecast-calendar';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { formatMonth, formatWeekday } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { cn } from '@/lib/utils';
import { CalendarEntriesSwitch } from './CalendarEntriesSwitch';
import { CalendarLegend } from './CalendarLegend';
import { ForecastAgenda } from './ForecastAgenda';
import { ForecastDay, OutsideDay } from './ForecastDay';
import { ForecastDayDialog } from './ForecastDayDialog';
import type { CalendarDay } from './forecast-kinds';
import { MonthDescription } from './MonthDescription';

// The days of one month: a Monday-first grid with the balance and the booked
// entries of each day up to today and the projected cash and the expected
// entries after it, the lowest day marked, and below `@5xl` a list of the
// entries. Previous and next move from the first covered month to the last one
// the forecast lists. A day opens a dialog with its entries in full. The switch
// between Recurring and All decides for the days, the list and the dialog. The
// small size step, and a set height without room for the grid, show only the list.

type ReadyDays = Extract<ForecastDays, { status: 'ready' }>;

/** The month with the entries the switch lets through on each day. */
function daysInMode(month: ReadyDays, mode: CalendarEntriesMode): ReadyDays {
  return { ...month, days: month.days.map((day) => ({ ...day, entries: [...entriesInMode(day.entries, mode)] })) };
}

interface ForecastCalendarProps {
  readonly forecast: ReadyForecast;
  /** The month shown, `YYYY-MM`: from the forecast's first covered month to the last one it lists. */
  readonly month: string;
  readonly onMonth: (month: string) => void;
  /** The cash accounts the forecast reads. */
  readonly accounts: readonly string[];
  /** Which entries the days, the list and a day's dialog show. */
  readonly entriesMode: CalendarEntriesMode;
  readonly onEntriesMode: (mode: CalendarEntriesMode) => void;
  /** The card's size step: 0 lists the entries instead of the day grid. */
  readonly step: number;
}

export function ForecastCalendar({ forecast, month, onMonth, accounts, entriesMode, onEntriesMode, step }: ForecastCalendarProps) {
  const headingId = useId();
  const locale = useLocale();
  const days = useForecastDays(month, accounts, true);
  // The day stays chosen when its dialog closes, so the closing dialog keeps its content.
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  const [dayOpen, setDayOpen] = useState(false);
  const last = forecast.months.at(-1)?.month ?? month;
  const previous = month > forecast.firstMonth ? monthsFrom(month, -1) : undefined;
  const next = month < last ? monthsFrom(month, 1) : undefined;
  const title = formatMonth(month, locale, 'long');
  const ready = days.data?.status === 'ready' ? daysInMode(days.data, entriesMode) : undefined;
  const dialogDay = ready?.days.find(({ day }) => day === chosenDay);

  return (
    <GridCard
      labelledBy={headingId}
      header={
        <CardHeader>
          <h2 id={headingId} className="text-base leading-snug font-semibold">
            {title}
          </h2>
          {ready === undefined ? null : (
            <MonthDescription days={ready} figures={forecast.months.find((figures) => figures.month === month)} />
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
      }
    >
      <CardContent>
        {ready !== undefined ? (
          <MonthEntries
            days={ready}
            today={forecast.today}
            headingId={headingId}
            mode={entriesMode}
            onMode={onEntriesMode}
            onOpenDay={(day) => {
              setChosenDay(day);
              setDayOpen(true);
            }}
            step={step}
          />
        ) : days.data?.status === 'notEnoughHistory' ? (
          <p className="text-sm text-muted-foreground">Not enough history yet</p>
        ) : days.isError ? (
          <ErrorAlert title="Month could not be loaded" message={messageFor(reasonOf(days.error))} onRetry={() => void days.refetch()} />
        ) : (
          <div role="status" aria-busy="true" aria-label={`${title}, loading`}>
            <Skeleton className={cn('w-full set-height:h-40', step > 0 ? 'h-80 @3xl/card:h-176' : 'h-40')} />
          </div>
        )}
      </CardContent>
      {dialogDay === undefined ? null : (
        <ForecastDayDialog
          day={dialogDay}
          today={forecast.today}
          currency={forecast.currency}
          accounts={accounts}
          mode={entriesMode}
          open={dayOpen}
          onOpenChange={setDayOpen}
        />
      )}
    </GridCard>
  );
}

interface MonthEntriesProps {
  /** The month with the entries the switch lets through. */
  readonly days: ReadyDays;
  /** `YYYY-MM-DD`. */
  readonly today: string;
  /** The card title, which names the day grid. */
  readonly headingId: string;
  readonly mode: CalendarEntriesMode;
  readonly onMode: (mode: CalendarEntriesMode) => void;
  readonly onOpenDay: (day: string) => void;
  readonly step: number;
}

/**
 * Whether the day grid fits: the legend, the weekdays and four weeks, in pixels. A month has four to six weeks, so the
 * form does not change with the month; what is more than four scrolls. Cells are taller from 48rem of the card's width,
 * two pixels of which are its border (`cell` in ForecastDay.tsx).
 */
function fitsDayGrid({ height, width }: CardRoom): boolean {
  const cell = width >= 48 * 16 - 2 ? 112 : 64;
  return height >= 32 + 16 + 22 + 4 * (cell + 1);
}

/** The legend with the switch, the day grid and the list. */
function MonthEntries({ days, today, headingId, mode, onMode, onOpenDay, step }: MonthEntriesProps) {
  const { month, currency, lowest } = days;
  const room = useCardRoom();
  const grid = step > 0 && (room === null || fitsDayGrid(room));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        {grid ? <CalendarLegend mode={mode} /> : null}
        <CalendarEntriesSwitch mode={mode} onMode={onMode} />
      </div>
      {grid ? (
        <DayGrid
          month={month}
          days={days.days}
          today={today}
          lowestDay={lowest?.day ?? null}
          noEntries={mode === 'all' ? 'no entries' : 'no recurring entries'}
          currency={currency}
          headingId={headingId}
          onOpenDay={onOpenDay}
        />
      ) : null}
      {/* A month or a mode of its own starts with its first rows again. */}
      <ForecastAgenda key={`${month} ${mode}`} month={month} days={days.days} currency={currency} alone={!grid} />
    </div>
  );
}

interface DayGridProps {
  readonly month: string;
  /** The month's days with the entries the switch lets through. */
  readonly days: readonly CalendarDay[];
  readonly today: string;
  readonly lowestDay: string | null;
  /** What a booked day without entries says to screen readers. */
  readonly noEntries: string;
  readonly currency: string;
  readonly headingId: string;
  readonly onOpenDay: (day: string) => void;
}

/** The weekday row and the grid of day cells, Monday first. */
function DayGrid({ month, days, today, lowestDay, noEntries, currency, headingId, onOpenDay }: DayGridProps) {
  const locale = useLocale();
  const weeks = calendarWeeks(month);
  const byDay = new Map(days.map((day) => [day.day, day]));

  return (
    <div>
      <ol aria-hidden="true" className="grid grid-cols-7 pb-1.5 text-center text-xs font-medium text-muted-foreground">
        {(weeks[0] ?? []).map((day) => (
          <li key={day}>{formatWeekday(day, locale)}</li>
        ))}
      </ol>
      <ol aria-labelledby={headingId} className="grid grid-cols-7 gap-px border-y bg-border">
        {weeks.flat().map((day) => {
          const figures = byDay.get(day);
          return figures === undefined ? (
            <OutsideDay key={day} day={day} />
          ) : (
            <ForecastDay
              key={day}
              day={figures}
              today={day === today}
              lowest={day === lowestDay}
              noEntries={noEntries}
              currency={currency}
              onOpen={onOpenDay}
            />
          );
        })}
      </ol>
    </div>
  );
}
