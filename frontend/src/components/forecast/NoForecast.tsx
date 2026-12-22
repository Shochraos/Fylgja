import { HistoryIcon, WalletIcon } from 'lucide-react';
import { EmptyState } from '@/components/states/EmptyState';

// Why there is no forecast to draw: too little history on the cash accounts,
// or trend accounts the forecast cannot read (viewed, detached or in two
// currencies), for which no forecast read is sent at all.

export type NoForecastReason =
  | { readonly reason: 'notEnoughHistory'; readonly completeMonths: number; readonly requiredMonths: number }
  | {
      readonly reason: 'unavailable';
      /** The dashboard's month trend has chosen accounts, which the user can change there. */
      readonly chosenAccounts: boolean;
    };

interface NoForecastProps {
  readonly why: NoForecastReason;
  /** The heading level of the reason: 3 under a card's title, 2 where it stands in the title's place. */
  readonly level: 2 | 3;
}

export function NoForecast({ why, level }: NoForecastProps) {
  return why.reason === 'notEnoughHistory' ? (
    <EmptyState
      icon={HistoryIcon}
      level={level}
      title="Not enough history yet"
      description={`The forecast needs ${why.requiredMonths} complete months of bookings on your accounts. You have ${why.completeMonths}.`}
    />
  ) : (
    <EmptyState
      icon={WalletIcon}
      level={level}
      title="No forecast for these accounts"
      description={`The forecast needs synced accounts you own, in one currency.${
        why.chosenAccounts ? " Change the accounts in the dashboard's month trend." : ''
      }`}
    />
  );
}
