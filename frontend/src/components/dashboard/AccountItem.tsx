import { BanknoteIcon, ChartLineIcon, CreditCardIcon, type LucideIcon, PiggyBankIcon, WalletIcon } from 'lucide-react';
import { useId } from 'react';
import { Badge } from '@/components/ui/badge';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { listedKindLabel, manualKindLabel } from '@/lib/account-kinds';
import { todayInBerlin } from '@/lib/berlin-day';
import type { Overview } from '@/lib/dashboard-reads';
import { formatDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { maskedNumber } from '@/lib/masked-number';
import { useShownAmount, useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';
import { changeTone } from './change-tone';

// One account, depot or manual account in the dashboard's banks card: its
// type, name, kind and masked number, its balance with the day it is from when
// that is not today, and one secondary figure.

/** Every item the overview lists; the shared groups carry all three kinds. */
export type OverviewItem = Overview['shared'][number]['items'][number];

type Amount = { readonly amountMinor: string; readonly currency: string };

interface ItemFacts {
  readonly icon: LucideIcon;
  /** "Checking · ••3000" */
  readonly kind: string;
  readonly balance: Amount | null;
  /** A bank account's balance once its pending entries are booked; null when nothing is pending. */
  readonly afterPending: Amount | null;
  /** The Berlin day the balance is from. */
  readonly day: string | null;
  /** The month change, or the gain of holdings. */
  readonly figure: { readonly amount: Amount; readonly label: string } | null;
}

const accountIcons: Record<string, LucideIcon> = {
  checking: WalletIcon,
  savings: PiggyBankIcon,
  creditCard: CreditCardIcon,
  securities: ChartLineIcon,
  cash: BanknoteIcon,
};

function monthFigure(amount: Amount | null): ItemFacts['figure'] {
  return amount === null ? null : { amount, label: 'this month' };
}

function gainFigure(amount: Amount | null): ItemFacts['figure'] {
  return amount === null ? null : { amount, label: 'gain' };
}

function factsOf(item: OverviewItem): ItemFacts {
  switch (item.kind) {
    case 'account':
      return {
        icon: (item.accountKind === null ? undefined : accountIcons[item.accountKind]) ?? WalletIcon,
        kind: `${item.accountKind === null ? 'Account' : listedKindLabel(item.accountKind)} · ${maskedNumber(item.iban)}`,
        balance: item.balance,
        afterPending: item.afterPending,
        day: item.balance === null ? null : todayInBerlin(new Date(item.balance.observedAt)),
        figure: monthFigure(item.monthChange),
      };
    case 'depot':
      return {
        icon: ChartLineIcon,
        kind: `${listedKindLabel('depot')} · ${maskedNumber(item.depotNumber)}`,
        balance: item.value,
        afterPending: null,
        day: item.value?.statementDate ?? null,
        figure: gainFigure(item.gain),
      };
    case 'manual':
      return {
        icon: accountIcons[item.accountKind] ?? WalletIcon,
        kind: manualKindLabel(item.accountKind),
        balance: item.balance,
        afterPending: null,
        day: item.balance?.day ?? null,
        figure: item.accountKind === 'securities' && item.gain !== null ? gainFigure(item.gain) : monthFigure(item.monthChange),
      };
  }
}

export function AccountItem({ item }: { readonly item: OverviewItem }) {
  const titleId = useId();
  const locale = useLocale();
  const shown = useShownAmount();
  const signed = useShownChange();
  const today = todayInBerlin();
  const { icon: Icon, kind, balance, afterPending, day, figure } = factsOf(item);

  return (
    <li aria-labelledby={titleId}>
      <Item size="sm">
        <ItemMedia>
          <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <Icon className="size-4" strokeWidth={1.75} />
          </span>
        </ItemMedia>
        <ItemContent>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ItemTitle id={titleId}>
              {/* The name wraps rather than truncating: on a phone the balance column leaves it little room. */}
              <span className="wrap-break-word whitespace-normal">{item.displayName}</span>
            </ItemTitle>
            {item.counted ? null : <Badge variant="outline">Not counted</Badge>}
          </div>
          <ItemDescription>{kind}</ItemDescription>
          {day === null || day >= today ? null : <ItemDescription>as of {formatDay(day, locale, today)}</ItemDescription>}
        </ItemContent>
        <ItemActions>
          <div className="flex flex-col items-end gap-0.5">
            {balance === null ? null : (
              // The figure after pending wraps below the balance when the row is narrow.
              <span className="flex flex-wrap justify-end gap-x-1.5 tabular-nums">
                <span className="font-medium">{shown(balance.amountMinor, balance.currency)}</span>
                {afterPending === null ? null : (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground">
                      ({shown(afterPending.amountMinor, afterPending.currency)})
                    </span>
                    <span className="sr-only">, {shown(afterPending.amountMinor, afterPending.currency)} after pending</span>
                  </>
                )}
              </span>
            )}
            {figure === null ? null : (
              <span className={cn('text-xs tabular-nums', changeTone(figure.amount.amountMinor) ?? 'text-muted-foreground')}>
                {signed(figure.amount.amountMinor, figure.amount.currency)} {figure.label}
              </span>
            )}
          </div>
        </ItemActions>
      </Item>
    </li>
  );
}
