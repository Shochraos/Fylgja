import { formatAmountParts } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { hiddenAmount, useAmountsHidden } from '@/lib/shown-amount';

// A card's headline figure: the whole units in full, the decimals smaller and
// quieter, or `••••` while amounts are hidden.

interface HeadlineAmountProps {
  readonly amountMinor: string;
  readonly currency: string;
  /** Writes a plus before a positive amount: money that came in. */
  readonly plus?: boolean;
}

export function HeadlineAmount({ amountMinor, currency, plus = false }: HeadlineAmountProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  if (hidden) return <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{hiddenAmount}</p>;
  const { lead, fraction, trail } = formatAmountParts(amountMinor, currency, locale);
  return (
    <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">
      {plus && BigInt(amountMinor) > 0n ? '+' : null}
      {lead}
      {fraction === '' ? null : <span className="text-xl text-muted-foreground">{fraction}</span>}
      {trail}
    </p>
  );
}
