import { ArrowDownLeftIcon, ArrowRightLeftIcon, FlagIcon, type LucideIcon, ReceiptTextIcon, RepeatIcon } from 'lucide-react';
import type { ForecastDays } from '@/lib/dashboard-reads';
import { cn } from '@/lib/utils';

// How the forecast calendar marks the kind of an entry: a label, an icon, and
// the tones of its chip and its dot. The icon keeps the kinds apart without
// colour. So does the dot's shape, except for income and a recurring payment,
// which are both round. A booked entry is filled; an expected chip has a dashed
// outline, as the charts dash the forecast, and an expected dot a solid one,
// because dashes are not legible at its size.

type ReadyDays = Extract<ForecastDays, { status: 'ready' }>;
export type CalendarDay = ReadyDays['days'][number];
export type ForecastEntry = CalendarDay['entries'][number];
export type EntryKind = ForecastEntry['kind'];

interface KindLook {
  readonly label: string;
  readonly Icon: LucideIcon;
  /** The chip's surface and text while booked. */
  readonly bookedChip: string;
  /** The chip's outline and text while expected. */
  readonly expectedChip: string;
  /** The dot's shape, below `@3xl`. */
  readonly dotShape: string;
  readonly bookedDot: string;
  readonly expectedDot: string;
  /** The icon's colour on a plain surface (the agenda). */
  readonly tone: string;
}

const neutralDots = { bookedDot: 'bg-muted-foreground', expectedDot: 'border-muted-foreground' } as const;

export const entryKinds: Readonly<Record<EntryKind, KindLook>> = {
  income: {
    label: 'Income',
    Icon: ArrowDownLeftIcon,
    bookedChip: 'bg-positive-subtle text-positive',
    expectedChip: 'border-positive text-positive',
    dotShape: 'size-2 rounded-full',
    bookedDot: 'bg-positive',
    expectedDot: 'border-positive',
    tone: 'text-positive',
  },
  payment: {
    label: 'Recurring payment',
    Icon: RepeatIcon,
    bookedChip: 'bg-muted text-foreground',
    expectedChip: 'border-muted-foreground text-foreground',
    dotShape: 'size-2 rounded-full',
    ...neutralDots,
    tone: 'text-muted-foreground',
  },
  transfer: {
    label: 'Transfer to your own account',
    Icon: ArrowRightLeftIcon,
    bookedChip: 'bg-accent text-accent-foreground',
    expectedChip: 'border-muted-foreground text-muted-foreground',
    dotShape: 'size-2 rounded-xs',
    ...neutralDots,
    tone: 'text-muted-foreground',
  },
  planned: {
    label: 'Planned event',
    Icon: FlagIcon,
    bookedChip: 'bg-chart-5/15 text-foreground',
    expectedChip: 'border-muted-foreground text-foreground',
    dotShape: 'size-2 rotate-45',
    bookedDot: 'bg-foreground',
    expectedDot: 'border-foreground',
    tone: 'text-chart-5',
  },
  other: {
    label: 'Other booking',
    Icon: ReceiptTextIcon,
    bookedChip: 'bg-muted text-muted-foreground',
    expectedChip: 'border-muted-foreground text-muted-foreground',
    dotShape: 'h-1 w-2 rounded-full',
    ...neutralDots,
    tone: 'text-muted-foreground',
  },
};

/** The legend's order; `other` stands in it only while the calendar shows every entry. */
export const kindOrder: readonly EntryKind[] = ['income', 'payment', 'transfer', 'planned', 'other'];

/** The classes of an entry's chip: filled when booked, else on the card's surface with a dashed outline. */
export function chipLook(kind: EntryKind, booked: boolean): string {
  const { bookedChip, expectedChip } = entryKinds[kind];
  return booked ? cn('border border-transparent', bookedChip) : cn('border border-dashed bg-card', expectedChip);
}

/** The classes of an entry's dot: filled when booked, else hollow. */
export function dotLook(kind: EntryKind, booked: boolean): string {
  const { dotShape, bookedDot, expectedDot } = entryKinds[kind];
  return cn('shrink-0', dotShape, booked ? bookedDot : cn('border', expectedDot));
}

interface KindIconProps {
  readonly kind: EntryKind;
  readonly className?: string;
  /** Named for assistive technology; off where the label already stands beside it (the legend). */
  readonly labelled?: boolean;
}

/** The kind's icon, named by the kind's label. */
export function KindIcon({ kind, className, labelled = true }: KindIconProps) {
  const { label, Icon } = entryKinds[kind];
  return labelled ? (
    <Icon role="img" aria-label={label} strokeWidth={2} className={cn('shrink-0', className)} />
  ) : (
    <Icon aria-hidden="true" strokeWidth={2} className={cn('shrink-0', className)} />
  );
}

/** What the calendar calls an entry: the counterparty or the description, or that it has neither. */
export function entryName({ name }: ForecastEntry): string {
  return name === '' ? 'No description' : name;
}
