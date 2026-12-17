import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { daysUntil, type TrendProjection } from '@/lib/month-trend';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { changeTone } from './change-tone';

// The month trend's figures from the forecast, beside the change figures in
// the card's list: the projected low and the next income, or one line while
// the history is too short for a forecast.

interface ProjectionFiguresProps {
  readonly projection: TrendProjection;
  readonly currency: string;
  readonly today: string;
}

export function ProjectionFigures({ projection, currency, today }: ProjectionFiguresProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  if (projection.state === 'notEnoughHistory') {
    return (
      <div>
        <dt className="text-xs text-muted-foreground">Projection</dt>
        <dd className="mt-1 text-muted-foreground">Not enough history yet</dd>
      </div>
    );
  }
  const { lowest, nextIncome } = projection;
  return (
    <>
      {lowest === null ? null : (
        <div>
          <dt className="text-xs text-muted-foreground">{`Projected low, ${formatDay(lowest.day, locale, today)}`}</dt>
          <dd className="mt-1 font-medium tabular-nums">{shown(lowest.amountMinor, currency)}</dd>
        </div>
      )}
      {nextIncome === null ? null : (
        <div>
          <dt className="text-xs text-muted-foreground">{nextIncomeLabel(daysUntil(today, nextIncome.day))}</dt>
          <dd className={cn('mt-1 font-medium tabular-nums', changeTone(nextIncome.amountMinor))}>
            {signed(nextIncome.amountMinor, currency)}
          </dd>
        </div>
      )}
    </>
  );
}

/** "Next income, tomorrow" or "Next income, in 12 days". */
function nextIncomeLabel(days: number): string {
  return days === 1 ? 'Next income, tomorrow' : `Next income, in ${days} days`;
}
