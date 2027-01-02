import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger } from '@/components/ui/select';
import { bankGroupLabel } from '@/lib/bank-group-label';
import type { Overview } from '@/lib/dashboard-reads';
import { maskedNumber } from '@/lib/masked-number';
import type { OverviewAccount } from '@/lib/spending-coverage';

// The transactions table's account: previous, the account that opens a select
// grouped by bank, next. The arrows cycle through "All accounts" and each bank
// account the user owns or co-owns, wrapping at both ends; the counter counts
// those options. Depots, manual accounts and viewed accounts have no bookings
// to list, so they are not offered.

/** The bank accounts of one bank group the user owns or co-owns, under the group's label. */
export interface AccountGroup {
  readonly key: string;
  readonly label: string;
  readonly accounts: readonly OverviewAccount[];
}

/** The owned and co-owned bank accounts of the overview by bank group, in the overview's order; empty groups left out. */
export function accountGroups(overview: Overview): AccountGroup[] {
  return overview.banks.flatMap((group, index) => {
    const accounts = group.items.filter((item): item is OverviewAccount => item.kind === 'account' && item.role === 'owner');
    return accounts.length === 0 ? [] : [{ key: group.id ?? `group-${index}`, label: bankGroupLabel(group), accounts }];
  });
}

const allAccounts = 'all';
const allLabel = 'All accounts';

interface AccountSwitcherProps {
  readonly groups: readonly AccountGroup[];
  /** The chosen account's ID; `null` is every account. */
  readonly value: string | null;
  readonly onChange: (account: string | null) => void;
}

export function AccountSwitcher({ groups, value, onChange }: AccountSwitcherProps) {
  const accounts = groups.flatMap((group) => group.accounts);
  // The cycle: "All accounts" (`null`), then each account in the select's order.
  const cycle: (string | null)[] = [null, ...accounts.map(({ id }) => id)];
  const found = cycle.indexOf(value);
  const index = found === -1 ? 0 : found;
  const chosen = accounts.find(({ id }) => id === value);
  const label = chosen?.displayName ?? allLabel;
  const step = (by: number) => onChange(cycle[(index + by + cycle.length) % cycle.length] ?? null);

  return (
    <div className="flex max-w-full items-center gap-3 @max-2xl/card:w-full">
      <span aria-live="polite" className="text-xs text-muted-foreground tabular-nums @max-2xl/card:sr-only">
        {index + 1} of {cycle.length}
      </span>
      <ButtonGroup className="min-w-0 @max-2xl/card:w-full">
        <Button type="button" variant="outline" size="icon" aria-label="Previous account" onClick={() => step(-1)}>
          <ChevronLeftIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
        <Select value={value ?? allAccounts} onValueChange={(next) => onChange(next === allAccounts ? null : next)}>
          <SelectTrigger aria-label={`Account: ${label}`} className="w-56 min-w-0 shrink @max-2xl/card:flex-1">
            <FullText>{label}</FullText>
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectItem value={allAccounts}>{allLabel}</SelectItem>
            {groups.map((group) => (
              <AccountGroupItems key={group.key} group={group} />
            ))}
          </SelectContent>
        </Select>
        <Button type="button" variant="outline" size="icon" aria-label="Next account" onClick={() => step(1)}>
          <ChevronRightIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </ButtonGroup>
    </div>
  );
}

function AccountGroupItems({ group }: { readonly group: AccountGroup }) {
  return (
    <>
      <SelectSeparator />
      <SelectGroup>
        <SelectLabel>{group.label}</SelectLabel>
        {group.accounts.map((account) => (
          <SelectItem key={account.id} value={account.id}>
            {account.displayName} <span className="text-xs text-muted-foreground tabular-nums">{maskedNumber(account.iban)}</span>
          </SelectItem>
        ))}
      </SelectGroup>
    </>
  );
}
