import type { AccountCardAccount } from './account-card-accounts';
import type { ItemChoices } from './card-layout/card-items';
import type { Categories } from './dashboard-reads';
import type { DepotCardDepot } from './depot-card-depots';

// The items Add card and the card menus offer on the dashboard: the accounts
// and depots their cards can show, and the user's own categories without the
// built-in Transfer, which never counts as spending. The backend refuses a card
// on any other item.

/** The dashboard's items; no categories until their read has answered. */
export function dashboardCardItems(
  accounts: readonly AccountCardAccount[],
  depots: readonly DepotCardDepot[],
  categories: Categories | undefined,
): ItemChoices {
  return {
    account: accounts.map(({ id, label, detail }) => ({ id, label, detail })),
    depot: depots.map(({ id, label, detailParts }) => ({ id, label, detail: detailParts.join(' · ') })),
    category: (categories?.categories ?? [])
      .filter(({ builtIn }) => builtIn === null)
      .map(({ id, name }) => ({ id, label: name, detail: null })),
  };
}
