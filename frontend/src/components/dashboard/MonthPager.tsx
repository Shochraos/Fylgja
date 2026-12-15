import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/lib/locale';
import { shiftMonth } from '@/lib/month-trend';

// The month trend's pager: previous, the month name that opens a month picker,
// next. Both ends are inactive (`aria-disabled`, so the focus stays) at the
// oldest month offered and at the current month. The picker pages by year and
// offers the months from `oldest` to `newest`.

const monthNames = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'));

/** `"2026-12"` → `"December 2026"`. */
export function monthLabel(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

function shortMonthLabel(month: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

interface MonthPagerProps {
  /** The month shown, `YYYY-MM`. */
  readonly month: string;
  /** The current month in Europe/Berlin: the newest one offered. */
  readonly newest: string;
  readonly oldest: string;
  readonly onChange: (month: string) => void;
}

export function MonthPager({ month, newest, oldest, onChange }: MonthPagerProps) {
  const locale = useLocale();
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const atOldest = month <= oldest;
  const atNewest = month >= newest;

  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={atOldest ? 'Previous month' : `Previous month, ${monthLabel(previous, locale)}`}
        aria-disabled={atOldest || undefined}
        onClick={() => onChange(previous)}
      >
        <ChevronLeftIcon aria-hidden="true" strokeWidth={1.75} />
      </Button>
      <MonthPicker month={month} newest={newest} oldest={oldest} onChange={onChange} />
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={atNewest ? 'Next month' : `Next month, ${monthLabel(next, locale)}`}
        aria-disabled={atNewest || undefined}
        onClick={() => onChange(next)}
      >
        <ChevronRightIcon aria-hidden="true" strokeWidth={1.75} />
      </Button>
    </div>
  );
}

/** The month name as a button that opens a year page of months. */
function MonthPicker({ month, newest, oldest, onChange }: MonthPagerProps) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  const newestYear = Number(newest.slice(0, 4));
  const oldestYear = Number(oldest.slice(0, 4));

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        // Each opening starts on the year of the month shown.
        if (next) setYear(Number(month.slice(0, 4)));
        setOpen(next);
      }}
    >
      <Popover.Trigger asChild>
        <Button type="button" variant="outline" className="min-w-40">
          {monthLabel(month, locale)}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          aria-label="Choose a month"
          className="z-50 w-64 rounded-lg bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
        >
          <div className="mb-2 flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Previous year"
              aria-disabled={year <= oldestYear || undefined}
              onClick={() => setYear(year - 1)}
            >
              <ChevronLeftIcon aria-hidden="true" strokeWidth={1.75} />
            </Button>
            <span className="font-medium tabular-nums">{year}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Next year"
              aria-disabled={year >= newestYear || undefined}
              onClick={() => setYear(year + 1)}
            >
              <ChevronRightIcon aria-hidden="true" strokeWidth={1.75} />
            </Button>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {monthNames.map((number) => {
              const candidate = `${year}-${number}`;
              const offered = candidate >= oldest && candidate <= newest;
              const shown = candidate === month;
              return (
                <Button
                  key={candidate}
                  type="button"
                  variant={shown ? 'default' : 'ghost'}
                  size="sm"
                  aria-label={monthLabel(candidate, locale)}
                  aria-current={shown || undefined}
                  aria-disabled={!offered || undefined}
                  onClick={() => {
                    onChange(candidate);
                    setOpen(false);
                  }}
                >
                  {shortMonthLabel(candidate, locale)}
                </Button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
