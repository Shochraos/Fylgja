import { useId, useState } from 'react';
import { FullText } from '@/components/FullText';
import { LayoutPanelSection } from '@/components/layout/LayoutPanelSection';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { useCashBalance, useOverview } from '@/lib/dashboard-reads';
import { type NetWorthSwitches, netWorthSwitches } from '@/lib/net-worth-switches';
import { useShownAmount } from '@/lib/shown-amount';
import { type BankAccount, isFixedChoice, offersNoChoice, toggledTrendAccounts, trendChoice } from '@/lib/trend-account-choice';
import { type DashboardViewOptions, useViewOptions, type ViewOptionsControl } from '@/lib/view-options';

// The dashboard's page settings: the layout's edit mode, which accounts the
// trend sums and what its chart shows, what the net worth counts and how far
// back its history goes, and a reset. Every change saves the whole options object at once
// (`view-options.ts`); while a reset runs, every control is inactive.

type History = DashboardViewOptions['history'];
type Change = ViewOptionsControl<DashboardViewOptions>['change'];

const historyLabels: Readonly<Record<History, string>> = {
  '6m': 'Last 6 months',
  '12m': 'Last 12 months',
  '24m': 'Last 24 months',
  all: 'Since the first sync',
};

const histories = Object.keys(historyLabels) as readonly History[];

const isHistory = (value: string): value is History => Object.hasOwn(historyLabels, value);

export function DashboardPanel() {
  const view = useViewOptions('dashboard');
  if (view.options === undefined) {
    return view.isError ? (
      <div className="p-4">
        <ErrorAlert title="Page settings could not be loaded" message={messageFor(reasonOf(view.error))} onRetry={view.retry} />
      </div>
    ) : (
      <PanelSkeleton />
    );
  }
  const { options, change, resetting: inactive } = view;
  return (
    <>
      <LayoutPanelSection />
      <PagePanelSection title="Trend">
        <TrendAccounts options={options} change={change} inactive={inactive} />
        <OptionSwitch
          label="Show projection"
          description="Dashed line up to the month end"
          checked={options.showProjection}
          inactive={inactive}
          onChange={(on) => change({ showProjection: on })}
        />
        <OptionSwitch
          label="Compare with last month"
          checked={options.showPreviousMonth}
          inactive={inactive}
          onChange={(on) => change({ showPreviousMonth: on })}
        />
      </PagePanelSection>
      <PagePanelSection title="Net worth">
        <CountedItems options={options} change={change} inactive={inactive} />
        <HistorySelect history={options.history} change={change} inactive={inactive} />
        <Button type="button" variant="outline" size="sm" className="self-start" aria-disabled={inactive} onClick={view.reset}>
          Reset this page
        </Button>
      </PagePanelSection>
    </>
  );
}

interface OptionSwitchProps {
  readonly label: string;
  /** A line under the label, for a switch whose label alone does not say what it draws. */
  readonly description?: string;
  readonly checked: boolean;
  /** A reset runs: the switch cannot change. */
  readonly inactive: boolean;
  readonly onChange: (checked: boolean) => void;
}

/** One on/off view option of a page panel. */
export function OptionSwitch({ label, description, checked, inactive, onChange }: OptionSwitchProps) {
  const id = useId();
  const descriptionId = `${id}-description`;
  return (
    <Field orientation="horizontal" data-disabled={inactive || undefined}>
      {description === undefined ? (
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      ) : (
        <FieldContent>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <FieldDescription id={descriptionId}>{description}</FieldDescription>
        </FieldContent>
      )}
      <Switch
        id={id}
        checked={checked}
        disabled={inactive}
        aria-describedby={description === undefined ? undefined : descriptionId}
        onCheckedChange={onChange}
      />
    </Field>
  );
}

interface CountedItemsProps {
  readonly options: DashboardViewOptions;
  readonly change: Change;
  /** A reset runs: no switch can change. */
  readonly inactive: boolean;
}

/** What the net worth counts: each switch only for a user it changes something for, none before the overview answers. */
function CountedItems({ options, change, inactive }: CountedItemsProps) {
  const overview = useOverview({ investments: options.countInvestments, liabilities: options.subtractCreditCards });
  const offered = overview.data === undefined ? undefined : netWorthSwitches(overview.data);
  // A failed read leaves the switches of the last answer, so the user can take back the change that led to it.
  const [shown, setShown] = useState<NetWorthSwitches>({ investments: false, creditCards: false });
  if (offered !== undefined && (offered.investments !== shown.investments || offered.creditCards !== shown.creditCards)) setShown(offered);

  return (
    <>
      {shown.investments ? (
        <OptionSwitch
          label="Count investments"
          checked={options.countInvestments}
          inactive={inactive}
          onChange={(on) => change({ countInvestments: on })}
        />
      ) : null}
      {shown.creditCards ? (
        <OptionSwitch
          label="Subtract credit cards"
          checked={options.subtractCreditCards}
          inactive={inactive}
          onChange={(on) => change({ subtractCreditCards: on })}
        />
      ) : null}
    </>
  );
}

interface HistorySelectProps {
  readonly history: History;
  readonly change: Change;
  /** A reset runs: the range cannot change. */
  readonly inactive: boolean;
}

function HistorySelect({ history, change, inactive }: HistorySelectProps) {
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <Field data-disabled={inactive || undefined}>
      <FieldLabel id={labelId} htmlFor={id}>
        History
      </FieldLabel>
      <Select
        value={history}
        disabled={inactive}
        onValueChange={(value) => {
          if (isHistory(value)) change({ history: value });
        }}
      >
        <SelectTrigger id={id} aria-labelledby={`${labelId} ${id}`} className="w-full">
          <FullText>
            <SelectValue />
          </FullText>
        </SelectTrigger>
        <SelectContent>
          {histories.map((value) => (
            <SelectItem key={value} value={value}>
              {historyLabels[value]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

interface TrendAccountsProps {
  readonly options: DashboardViewOptions;
  readonly change: Change;
  /** A reset runs: no box can change. */
  readonly inactive: boolean;
}

function TrendAccounts({ options, change, inactive }: TrendAccountsProps) {
  const overview = useOverview({ investments: options.countInvestments, liabilities: options.subtractCreditCards });
  // The trend card reads the same month and accounts, so both share one answer.
  const cash = useCashBalance(todayInBerlin().slice(0, 7), options.trendAccounts);

  if (overview.data === undefined) {
    return overview.isError ? (
      <ErrorAlert
        title="Accounts could not be loaded"
        message={messageFor(reasonOf(overview.error))}
        onRetry={() => void overview.refetch()}
      />
    ) : (
      <TrendAccountsSkeleton />
    );
  }
  // A kept answer belongs to the choice before this one and says nothing about this one's currency.
  const choice = trendChoice(overview.data, options.trendAccounts, cash.isPlaceholderData ? undefined : cash.data?.currency);
  if (offersNoChoice(choice)) return null;
  const toggle = (id: string, on: boolean) => change({ trendAccounts: toggledTrendAccounts(choice, id, on) });

  return (
    <FieldSet>
      <FieldLegend variant="label" className="mb-3">
        Accounts in the trend
      </FieldLegend>
      {choice.listed.map((account) => (
        <TrendAccount
          key={account.id}
          account={account}
          checked={choice.checked.has(account.id)}
          inactive={inactive || isFixedChoice(choice, account.id)}
          onToggle={toggle}
        />
      ))}
    </FieldSet>
  );
}

interface TrendAccountProps {
  readonly account: BankAccount;
  readonly checked: boolean;
  readonly inactive: boolean;
  readonly onToggle: (id: string, on: boolean) => void;
}

function TrendAccount({ account, checked, inactive, onToggle }: TrendAccountProps) {
  const id = useId();
  const balanceId = `${id}-balance`;
  const shown = useShownAmount();
  return (
    <Field orientation="horizontal" data-disabled={inactive || undefined}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={inactive}
        aria-describedby={account.balance === null ? undefined : balanceId}
        onCheckedChange={(state) => onToggle(account.id, state === true)}
      />
      {/* A plain label: the account name reads as a choice in regular weight, below the medium-weight legend. */}
      <label htmlFor={id} className="min-w-0 flex-1 text-sm group-data-[disabled=true]/field:opacity-50">
        <FullText>{account.displayName}</FullText>
      </label>
      {account.balance === null ? null : (
        <span id={balanceId} className="text-xs text-muted-foreground tabular-nums">
          {shown(account.balance.amountMinor, account.balance.currency)}
        </span>
      )}
    </Field>
  );
}

function TrendAccountsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Accounts in the trend, loading" className="flex flex-col gap-3">
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Page settings, loading" className="flex flex-col gap-4 p-4">
      <Skeleton className="h-5 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}
