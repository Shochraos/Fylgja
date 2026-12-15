import { useId, useState } from 'react';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type Overview, useCashBalance, useOverview } from '@/lib/dashboard-reads';
import { useShownAmount } from '@/lib/shown-amount';
import { type DashboardViewOptions, useViewOptions, type ViewOptionsControl } from '@/lib/view-options';

// The dashboard's page settings: which accounts the trend sums and what its
// chart shows, what the net worth counts and how far back its history goes,
// which sections show, and a reset. Every change saves the whole options
// object at once (`view-options.ts`).

type BankAccount = Extract<Overview['shared'][number]['items'][number], { kind: 'account' }>;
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

/** The most accounts `trendAccounts` takes. */
const maxTrendAccounts = 20;

export function DashboardPanel() {
  const view = useViewOptions('dashboard');
  if (view.options === undefined) {
    return view.isError ? (
      <div className="p-4">
        <ErrorAlert title="Page settings could not be loaded" message={messageFor('unknown')} onRetry={view.retry} />
      </div>
    ) : (
      <PanelSkeleton />
    );
  }
  const { options, change } = view;
  return (
    <>
      <PagePanelSection title="Trend">
        <TrendAccounts options={options} change={change} />
        <OptionSwitch
          label="Compare with last month"
          checked={options.compareLastMonth}
          onChange={(on) => change({ compareLastMonth: on })}
        />
        <OptionSwitch label="Shade weekends" checked={options.shadeWeekends} onChange={(on) => change({ shadeWeekends: on })} />
      </PagePanelSection>
      <PagePanelSection title="Net worth">
        <OptionSwitch label="Count investments" checked={options.countInvestments} onChange={(on) => change({ countInvestments: on })} />
        <OptionSwitch
          label="Subtract credit cards"
          checked={options.subtractCreditCards}
          onChange={(on) => change({ subtractCreditCards: on })}
        />
        <HistorySelect history={options.history} change={change} />
      </PagePanelSection>
      <PagePanelSection title="Sections">
        <OptionSwitch
          label="Recent transactions"
          checked={options.sections.recentTransactions}
          onChange={(on) => change({ sections: { ...options.sections, recentTransactions: on } })}
        />
        <Button type="button" variant="outline" size="sm" className="self-start" aria-disabled={view.resetting} onClick={view.reset}>
          Reset this page
        </Button>
      </PagePanelSection>
    </>
  );
}

interface OptionSwitchProps {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}

function OptionSwitch({ label, checked, onChange }: OptionSwitchProps) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </Field>
  );
}

function HistorySelect({ history, change }: { readonly history: History; readonly change: Change }) {
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <Field>
      <FieldLabel id={labelId} htmlFor={id}>
        History
      </FieldLabel>
      <Select
        value={history}
        onValueChange={(value) => {
          if (isHistory(value)) change({ history: value });
        }}
      >
        <SelectTrigger id={id} aria-labelledby={`${labelId} ${id}`} className="w-full">
          <SelectValue />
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

/** Every bank account the user can see, once each, in the overview's order; manual accounts cannot be in the trend. */
function visibleBankAccounts(overview: Overview): BankAccount[] {
  const accounts = new Map<string, BankAccount>();
  for (const group of [...overview.banks, ...overview.shared])
    for (const item of group.items) if (item.kind === 'account' && !accounts.has(item.id)) accounts.set(item.id, item);
  return [...accounts.values()];
}

interface TrendChoice {
  /** The accounts offered: those in the trend's currency, or every one while the trend has none. */
  readonly listed: readonly BankAccount[];
  readonly checked: ReadonlySet<string>;
}

/**
 * Which accounts the trend list offers and which are checked. `trendAccounts`
 * `null` means the owned checking accounts, as the API reads it. The currency is
 * the cash balance's answer for these accounts; while that answer is not there
 * (a change has just saved), the chosen accounts' currency stands in, so the
 * list does not jump while the trend reads again.
 */
function trendChoice(
  accounts: readonly BankAccount[],
  trendAccounts: readonly string[] | null,
  answered: string | null | undefined,
): TrendChoice {
  const chosen = new Set(
    trendAccounts ?? accounts.filter((account) => account.role === 'owner' && account.accountKind === 'checking').map(({ id }) => id),
  );
  const currency = answered !== undefined ? answered : (accounts.find(({ id }) => chosen.has(id))?.currency ?? null);
  if (currency === null) return { listed: accounts, checked: new Set() };
  const listed = accounts.filter((account) => account.currency === currency);
  return { listed, checked: new Set(listed.filter(({ id }) => chosen.has(id)).map(({ id }) => id)) };
}

/** The overview for the page's counted buckets; the last answer stays while a switch reads it again. */
function useKeptOverview(options: DashboardViewOptions) {
  const overview = useOverview({ investments: options.countInvestments, liabilities: options.subtractCreditCards });
  const [kept, setKept] = useState(overview.data);
  if (overview.data !== undefined && overview.data !== kept) setKept(overview.data);
  return { overview, data: overview.data ?? kept };
}

interface TrendAccountsProps {
  readonly options: DashboardViewOptions;
  readonly change: Change;
}

function TrendAccounts({ options, change }: TrendAccountsProps) {
  const { overview, data } = useKeptOverview(options);
  // The trend card reads the same month and accounts, so both share one answer.
  const cash = useCashBalance(todayInBerlin().slice(0, 7), options.trendAccounts);

  if (data === undefined) {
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
  const { listed, checked } = trendChoice(visibleBankAccounts(data), options.trendAccounts, cash.data?.currency);
  const toggle = (id: string, on: boolean) =>
    change({ trendAccounts: listed.filter((account) => (account.id === id ? on : checked.has(account.id))).map((account) => account.id) });

  return (
    <FieldSet>
      <FieldLegend variant="label" className="mb-3">
        Accounts in the trend
      </FieldLegend>
      {listed.map((account) => {
        const isChecked = checked.has(account.id);
        // At least one account stays in the trend, and at most the API's limit.
        const inactive = isChecked ? checked.size === 1 : checked.size >= maxTrendAccounts;
        return <TrendAccount key={account.id} account={account} checked={isChecked} inactive={inactive} onToggle={toggle} />;
      })}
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
      {/* A plain label: the account name reads as a choice in regular weight, below the medium-weight legend (mockup). */}
      <label htmlFor={id} className="min-w-0 flex-1 truncate text-sm group-data-[disabled=true]/field:opacity-50">
        {account.displayName}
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
