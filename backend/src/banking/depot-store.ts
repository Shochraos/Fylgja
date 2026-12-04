import type { StoreFailure } from './account-store';
import type { DepotStatement } from './fints/types';

export const depotValueCurrency = 'EUR';

export interface StoreDepot {
  readonly depotKey: string;
  readonly bankCode: string;
  readonly depotNumber: string;
}

export type DepotSaveResult = { readonly kind: 'saved' } | StoreFailure;

export interface DepotStore {
  saveDepotStatement(depotKey: string, statement: DepotStatement): Promise<DepotSaveResult>;
}
