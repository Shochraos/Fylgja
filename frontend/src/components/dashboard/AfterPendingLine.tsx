import { useShownAmount } from '@/lib/shown-amount';

// The quiet line under a balance headline: the balance once every pending
// entry is booked. Callers render it only while something is pending.

interface AfterPendingLineProps {
  readonly amountMinor: string;
  readonly currency: string;
}

export function AfterPendingLine({ amountMinor, currency }: AfterPendingLineProps) {
  const shown = useShownAmount();
  return <p className="mt-1 text-sm text-muted-foreground tabular-nums">{shown(amountMinor, currency)} after pending</p>;
}
