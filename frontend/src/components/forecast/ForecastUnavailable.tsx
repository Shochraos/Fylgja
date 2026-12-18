import { HistoryIcon, WalletIcon } from 'lucide-react';
import { EmptyState } from '@/components/states/EmptyState';
import { Card, CardContent } from '@/components/ui/card';

// What the forecast page shows in the summary's place when there is no
// forecast to draw: too little history on the cash accounts, or trend
// accounts the forecast cannot read (viewed, detached or in two currencies),
// for which the page sends no forecast read at all.

export type ForecastUnavailableProps =
  | { readonly reason: 'notEnoughHistory'; readonly completeMonths: number; readonly requiredMonths: number }
  | {
      readonly reason: 'unavailable';
      /** The dashboard's month trend has chosen accounts, which the user can change there. */
      readonly chosenAccounts: boolean;
    };

export function ForecastUnavailable(props: ForecastUnavailableProps) {
  return (
    <Card>
      <CardContent>
        {props.reason === 'notEnoughHistory' ? (
          <EmptyState
            icon={HistoryIcon}
            level={2}
            title="Not enough history yet"
            description={`The forecast needs ${props.requiredMonths} complete months of bookings on your accounts. You have ${props.completeMonths}.`}
          />
        ) : (
          <EmptyState
            icon={WalletIcon}
            level={2}
            title="No forecast for these accounts"
            description={`The forecast needs synced accounts you own, in one currency.${
              props.chosenAccounts ? " Change the accounts in the dashboard's month trend." : ''
            }`}
          />
        )}
      </CardContent>
    </Card>
  );
}
