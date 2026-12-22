import { listedKindLabel } from './account-kinds';
import { bankGroupLabel } from './bank-group-label';
import type { Overview } from './dashboard-reads';
import { maskedNumber } from './masked-number';

// The depots a Depot card can show: every depot of the overview, shared ones
// included, because the card's read (`GET /api/depots/{id}/latest`) answers
// for them too.

type OverviewItem = Overview['banks'][number]['items'][number] | Overview['shared'][number]['items'][number];

export type OverviewDepot = Extract<OverviewItem, { kind: 'depot' }>;

export interface DepotCardDepot {
  readonly id: string;
  /** The overview's name of the depot, which names its card. */
  readonly label: string;
  /** "ING", "Depot" and "••1234": its bank, where the overview names one, and its masked number. */
  readonly detailParts: readonly string[];
  /** The overview's item, with its value. */
  readonly depot: OverviewDepot;
}

function depotsOf(items: readonly OverviewItem[], bank: string | null): DepotCardDepot[] {
  return items.flatMap((depot) => {
    if (depot.kind !== 'depot') return [];
    const detailParts = [...(bank === null ? [] : [bank]), listedKindLabel('depot'), maskedNumber(depot.depotNumber)];
    return [{ id: depot.id, label: depot.displayName, detailParts, depot }];
  });
}

/** The depots of `overview`, bank groups first, then the shared ones, which name no bank. */
export function depotCardDepots(overview: Overview): DepotCardDepot[] {
  return [
    ...overview.banks.flatMap((group) => depotsOf(group.items, bankGroupLabel(group))),
    ...overview.shared.flatMap((group) => depotsOf(group.items, null)),
  ];
}
