import { ArrowDownLeftIcon, ArrowRightLeftIcon, FlagIcon, type LucideIcon, RepeatIcon } from 'lucide-react';
import type { ForecastDays } from '@/lib/dashboard-reads';
import { cn } from '@/lib/utils';

// How the forecast calendar marks the kind of a scheduled entry: a label, an
// icon, and the tones of its chip and its dot. The icon keeps the kinds apart
// without colour.

type ReadyDays = Extract<ForecastDays, { status: 'ready' }>;
export type ForecastEntry = ReadyDays['days'][number]['entries'][number];
export type EntryKind = ForecastEntry['kind'];

interface KindLook {
  readonly label: string;
  readonly Icon: LucideIcon;
  /** The chip's surface and text. */
  readonly chip: string;
  /** The dot's fill or ring, below `@3xl`. */
  readonly dot: string;
  /** The icon's colour on a plain surface (the agenda). */
  readonly tone: string;
}

export const entryKinds: Readonly<Record<EntryKind, KindLook>> = {
  income: {
    label: 'Income',
    Icon: ArrowDownLeftIcon,
    chip: 'bg-positive-subtle text-positive',
    dot: 'bg-positive',
    tone: 'text-positive',
  },
  payment: {
    label: 'Recurring payment',
    Icon: RepeatIcon,
    chip: 'bg-muted text-foreground',
    dot: 'bg-muted-foreground',
    tone: 'text-muted-foreground',
  },
  transfer: {
    label: 'Transfer to your own account',
    Icon: ArrowRightLeftIcon,
    chip: 'border border-border text-muted-foreground',
    dot: 'border border-muted-foreground',
    tone: 'text-muted-foreground',
  },
  planned: { label: 'Planned event', Icon: FlagIcon, chip: 'bg-chart-5/15 text-foreground', dot: 'bg-chart-5', tone: 'text-chart-5' },
};

/** The legend's order. */
export const kindOrder: readonly EntryKind[] = ['income', 'payment', 'transfer', 'planned'];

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
