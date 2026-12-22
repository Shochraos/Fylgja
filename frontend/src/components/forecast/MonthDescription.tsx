import { CardDescription } from '@/components/ui/card';
import type { ForecastDays } from '@/lib/dashboard-reads';
import { formatDayMonth } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { useShownAmount } from '@/lib/shown-amount';
import type { ForecastMonth } from './ForecastMonthTile';

type ReadyDays = Extract<ForecastDays, { status: 'ready' }>;

interface MonthDescriptionProps {
  readonly days: ReadyDays;
  /** The forecast's figures of the month; `undefined` for a past month. */
  readonly figures: ForecastMonth | undefined;
}

/**
 * Where the month's cash starts (today's, in the current month), its lowest and where it ends. A past month leaves
 * out what is unknown, and says nothing when nothing is known.
 */
export function MonthDescription({ days, figures }: MonthDescriptionProps) {
  const locale = useLocale();
  const shown = useShownAmount();
  const { currency, lowest } = days;
  const cash = (words: string, minor: string | null | undefined) => (minor == null ? [] : [`${words} ${shown(minor, currency)}`]);
  const low = lowest === null ? [] : [`lowest ${shown(lowest.amountMinor, currency)} on ${formatDayMonth(lowest.day, locale)}`];
  const parts =
    figures === undefined
      ? [...cash('started at', days.startMinor), ...low, ...cash('ended at', days.days.at(-1)?.cashMinor)]
      : [...cash(figures.current ? 'today' : 'starts at', figures.cashStartMinor), ...low, ...cash('ends at', figures.cashEndMinor)];
  const sentence = parts.join(', ');
  return sentence === '' ? null : <CardDescription>{`${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`}</CardDescription>;
}
