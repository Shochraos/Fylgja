import { ReceiptTextIcon } from 'lucide-react';
import { useLocale } from '@/lib/locale';
import type { Coverage } from '@/lib/spending-coverage';
import { rangeText } from '@/lib/spending-labels';
import type { PeriodRange } from '@/lib/spending-periods';
import { EmptyBlock, NotSyncedYet } from './CategoryEmpty';

interface NoSpendingProps {
  readonly coverage: Coverage;
  readonly range: PeriodRange;
  readonly today: string;
  /** A coverage note above already names the synced days, so a not synced state leaves them out. */
  readonly noted?: boolean;
}

/** Nothing spent: confirmed only for a covered period; otherwise what is not synced yet. */
export function NoSpending({ coverage: covered, range, today, noted = false }: NoSpendingProps) {
  const locale = useLocale();
  if (covered.state !== 'partial') {
    return (
      <EmptyBlock
        icon={<ReceiptTextIcon aria-hidden="true" strokeWidth={1.75} />}
        title={`Nothing spent from ${rangeText(range.from, range.labelTo, locale, today)}`}
      />
    );
  }
  return <NotSyncedYet coverage={covered} range={range} today={today} subject="totals" described={!noted} />;
}
