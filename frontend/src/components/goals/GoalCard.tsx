import { ArchiveIcon, ArchiveRestoreIcon, EllipsisIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { type ComponentProps, type RefObject, useEffect, useId, useRef } from 'react';
import { RowMenuAction } from '@/components/settings/banks/RowMenuAction';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { todayInBerlin } from '@/lib/berlin-day';
import { formatDay, formatMonth } from '@/lib/format';
import { goalBasis, goalLines, savedPercent } from '@/lib/goal-figures';
import { useFollowGoalMatch } from '@/lib/goal-match';
import type { Goal } from '@/lib/goal-reads';
import { useLocale } from '@/lib/locale';
import { useAmountsHidden, useShownAmount } from '@/lib/shown-amount';
import { GoalBar } from './GoalBar';

export type GoalAction = 'edit' | 'archive' | 'restore' | 'delete' | 'bookings';

const badges: Readonly<
  Record<Goal['status'], { readonly label: string; readonly variant: ComponentProps<typeof Badge>['variant'] } | null>
> = {
  onTrack: { label: 'On track', variant: 'success' },
  behind: { label: 'Behind', variant: 'warning' },
  reached: { label: 'Reached', variant: 'success' },
  overdue: { label: 'Overdue', variant: 'warning' },
  unavailable: { label: 'Unavailable', variant: 'outline' },
  open: null,
};

interface GoalCardProps {
  readonly goal: Goal;
  /** The level of the goal's heading: 3 under a section's own heading. */
  readonly level: 2 | 3;
  /** The card moved to another section, which dropped the focus: its menu button takes it once. */
  readonly refocus: boolean;
  readonly onRefocused: () => void;
  readonly onAction: (action: GoalAction, goal: Goal) => void;
}

/** One goal: its status, what is saved of the target, what to do next and what counts. */
export function GoalCard({ goal, level, refocus, onRefocused, onAction }: GoalCardProps) {
  const headingId = useId();
  const locale = useLocale();
  const shown = useShownAmount();
  const today = todayInBerlin();
  const menu = useRef<HTMLButtonElement>(null);
  // Here and not in the dialog that asks for a run, because the dialog can close while the run goes.
  useFollowGoalMatch(goal.id);
  useEffect(() => {
    if (!refocus) return;
    // Only a dropped focus: the user may have gone on to something else while the goal was saved.
    if (document.activeElement === document.body) menu.current?.focus();
    onRefocused();
  }, [refocus, onRefocused]);

  const Heading = level === 2 ? 'h2' : 'h3';
  const badge = badges[goal.status];
  const lines = goalLines(goal, {
    amount: (minor) => shown(minor, goal.currency),
    day: (day) => formatDay(day, locale, today),
    month: (month) => formatMonth(month, locale, 'long'),
  });
  return (
    <section aria-labelledby={headingId} className="h-full">
      <Card className="h-full">
        <CardHeader>
          <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Heading id={headingId} className="min-w-0 text-base leading-snug font-semibold wrap-anywhere">
              {goal.name}
            </Heading>
            {badge === null ? null : <Badge variant={badge.variant}>{badge.label}</Badge>}
          </div>
          <CardAction>
            <GoalMenu goal={goal} trigger={menu} onAction={onAction} />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col">
          <div className="flex flex-1 flex-col gap-3">
            <Progress goal={goal} />
            <div data-slot="goal-lines" className="flex flex-col gap-1 text-sm text-pretty tabular-nums">
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            <div className="mt-auto flex items-center justify-between gap-3">
              <p className="min-w-0 text-xs wrap-anywhere text-muted-foreground tabular-nums">{goalBasis(goal)}</p>
              {goal.tags === null ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Bookings of ${goal.name}`}
                  onClick={() => onAction('bookings', goal)}
                >
                  Bookings
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

/** "X of Y" with the percentage over the bar, or the target alone while nothing can be counted. */
function Progress({ goal }: { readonly goal: Goal }) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const shown = useShownAmount();
  const target = shown(goal.targetMinor, goal.currency);
  const percent = savedPercent(goal);
  if (goal.savedMinor === null || percent === null) return <p className="text-sm text-muted-foreground tabular-nums">Target {target}</p>;
  const amounts = `${shown(goal.savedMinor, goal.currency)} of ${target}`;
  const share = new Intl.NumberFormat(locale, { style: 'percent' }).format(percent / 100);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm tabular-nums">
        <p className="font-medium">{amounts}</p>
        {hidden ? null : <p className="text-muted-foreground">{share}</p>}
      </div>
      <GoalBar percent={hidden ? null : percent} text={hidden ? 'Hidden' : `${amounts}, ${share}`} />
    </div>
  );
}

interface GoalMenuProps {
  readonly goal: Goal;
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly onAction: GoalCardProps['onAction'];
}

function GoalMenu({ goal, trigger, onAction }: GoalMenuProps) {
  // The choice takes effect once the menu has closed, so a dialog remembers the menu button as its opener.
  const choice = useRef<GoalAction | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${goal.name}`}>
          <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-40"
        onCloseAutoFocus={() => {
          const next = choice.current;
          choice.current = null;
          if (next !== null) onAction(next, goal);
        }}
      >
        <RowMenuAction icon={PencilIcon} label="Edit" onSelect={() => (choice.current = 'edit')} />
        {goal.archived ? (
          <RowMenuAction icon={ArchiveRestoreIcon} label="Restore" onSelect={() => (choice.current = 'restore')} />
        ) : (
          <RowMenuAction icon={ArchiveIcon} label="Archive" onSelect={() => (choice.current = 'archive')} />
        )}
        <DropdownMenuSeparator />
        <RowMenuAction icon={Trash2Icon} label="Delete" destructive onSelect={() => (choice.current = 'delete')} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
