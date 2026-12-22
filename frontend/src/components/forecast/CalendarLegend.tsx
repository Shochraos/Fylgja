import { TriangleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { type CalendarEntriesMode, entriesInMode } from '@/lib/calendar-entries';
import { cn } from '@/lib/utils';
import { chipLook, dotLook, entryKinds, KindIcon, kindOrder } from './forecast-kinds';

// What the calendar's marks mean: the kinds the switch lets through, booked
// against expected, and the tinted day.

export function CalendarLegend({ mode }: { readonly mode: CalendarEntriesMode }) {
  const kinds = entriesInMode(
    kindOrder.map((kind) => ({ kind })),
    mode,
  );
  return (
    <ul className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {kinds.map(({ kind }) => (
        <LegendEntry key={kind} label={entryKinds[kind].label}>
          {/* The mark the days use: a dot below @3xl, a chip with the kind's icon from @3xl. */}
          <span className={cn('@3xl/card:hidden', dotLook(kind, true))} />
          <span className={cn('hidden size-4 items-center justify-center rounded-sm @3xl/card:flex', chipLook(kind, true))}>
            <KindIcon kind={kind} labelled={false} className="size-3" />
          </span>
        </LegendEntry>
      ))}
      <LegendEntry label="Booked">
        <span className="h-3 w-4 rounded-sm bg-muted-foreground" />
      </LegendEntry>
      <LegendEntry label="Expected">
        <span className="h-3 w-4 rounded-sm border border-dashed border-muted-foreground" />
      </LegendEntry>
      <LegendEntry label="Lowest cash of the month">
        <span className="flex size-4 items-center justify-center rounded-sm border border-warning/60 bg-warning-subtle">
          <TriangleAlertIcon aria-hidden="true" strokeWidth={2} className="size-3 text-warning-foreground" />
        </span>
      </LegendEntry>
    </ul>
  );
}

function LegendEntry({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      {children}
      {label}
    </li>
  );
}
