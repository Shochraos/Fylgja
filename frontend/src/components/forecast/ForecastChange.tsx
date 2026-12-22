import { ArrowDownRightIcon, ArrowUpRightIcon } from 'lucide-react';
import { changeTone } from '@/components/dashboard/change-tone';
import { separatorsOf } from '@/lib/amount-input';
import { changePercent } from '@/lib/forecast-figures';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { formatMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useAmountsHidden, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

/** The change from today to the horizon, with its share of today's net worth, and the month it reaches. */
export function ForecastChange({ forecast }: { readonly forecast: ReadyForecast }) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  const signed = useShownChange();
  const horizonMonth = forecast.months.at(-1)?.month ?? forecast.today.slice(0, 7);
  const { changeMinor } = forecast.summary;
  const change = BigInt(changeMinor);
  // The share reads the size of the change, so it hides with the amounts.
  const percent = hidden ? null : changePercent(changeMinor, forecast.start.netWorthMinor);
  // With the decimal separator of the amounts beside it (Chromium writes en-DE percentages as "12,3 %").
  const share =
    percent === null ? '' : ` (${percent.replace('-', '\u2212').replace('.', separatorsOf(locale, forecast.currency).decimal)}%)`;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-sm">
      <span className={cn('flex items-center gap-1 font-medium tabular-nums', changeTone(changeMinor))}>
        {change > 0n ? <ArrowUpRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {change < 0n ? <ArrowDownRightIcon aria-hidden="true" strokeWidth={2} /> : null}
        {signed(changeMinor, forecast.currency)}
        {share}
      </span>
      <span className="text-muted-foreground">by {formatMonth(horizonMonth, locale, 'long')}</span>
    </p>
  );
}
