import type { AccountCardAccount } from './account-card-accounts';
import { listedKindLabel } from './account-kinds';
import { bankGroupLabel } from './bank-group-label';
import type { ItemChoice, ItemChoices } from './card-layout/card-items';
import type { Categories, Overview } from './dashboard-reads';
import { maskedNumber } from './masked-number';

// The items Add card and the card menus offer on the dashboard: the accounts an
// Account card can show, every depot the user can see, shared ones included,
// and the user's own categories without the built-in Transfer, which never
// counts as spending. The backend refuses a card on any other item.

type OverviewItem = Overview['banks'][number]['items'][number] | Overview['shared'][number]['items'][number];

/** The depots among `items` with "ING · Depot · ••1234": the bank, where the overview names one, and the masked number. */
function depotChoices(items: readonly OverviewItem[], bank: string | null): ItemChoice[] {
  return items.flatMap((item) => {
    if (item.kind !== 'depot') return [];
    const parts = [...(bank === null ? [] : [bank]), listedKindLabel('depot'), maskedNumber(item.depotNumber)];
    return [{ id: item.id, label: item.displayName, detail: parts.join(' · ') }];
  });
}

/** The dashboard's items; no categories until their read has answered. */
export function dashboardCardItems(
  overview: Overview,
  accounts: readonly AccountCardAccount[],
  categories: Categories | undefined,
): ItemChoices {
  return {
    account: accounts.map(({ id, label, detail }) => ({ id, label, detail })),
    depot: [
      ...overview.banks.flatMap((group) => depotChoices(group.items, bankGroupLabel(group))),
      ...overview.shared.flatMap((group) => depotChoices(group.items, null)),
    ],
    category: (categories?.categories ?? [])
      .filter(({ builtIn }) => builtIn === null)
      .map(({ id, name }) => ({ id, label: name, detail: null })),
  };
}
