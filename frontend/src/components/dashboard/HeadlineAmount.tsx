import { formatAmountParts } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { hiddenAmount, useAmountsHidden } from '@/lib/shown-amount';

// A card's headline figure: the whole units in full, the decimals smaller and
// quieter (mockup), or `••••` while amounts are hidden.

interface HeadlineAmountProps {
  readonly amountMinor: string;
  readonly currency: string;
}

export function HeadlineAmount({ amountMinor, currency }: HeadlineAmountProps) {
  const locale = useLocale();
  const hidden = useAmountsHidden();
  if (hidden) return <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{hiddenAmount}</p>;
  const { lead, fraction, trail } = formatAmountParts(amountMinor, currency, locale);
  return (
    <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">
      {lead}
      {fraction === '' ? null : <span className="text-xl text-muted-foreground">{fraction}</span>}
      {trail}
    </p>
  );
}
