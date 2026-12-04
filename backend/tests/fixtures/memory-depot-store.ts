import type { StoreFailure } from '../../src/banking/account-store';
import { type DepotSaveResult, type DepotStore, depotValueCurrency, type StoreDepot } from '../../src/banking/depot-store';
import { isDepotProfile, isDepotStatement } from '../../src/banking/depot-store-checks';
import type { DepotStatement, FailureReason } from '../../src/banking/fints/types';

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

export class MemoryDepotStore implements DepotStore {
  readonly #depots: readonly StoreDepot[];
  readonly #valid: boolean;
  readonly #snapshots = new Map<string, DepotStatement[]>();
  readonly #failures: FailureReason[] = [];

  constructor(configured: readonly StoreDepot[]) {
    this.#valid = isDepotProfile(configured);
    this.#depots = this.#valid ? configured.map((depot) => ({ ...depot })) : [];
  }

  failNextSave(reason: FailureReason = 'deliveryFailed'): void {
    this.#failures.push(reason);
  }

  saved(depotKey: string): readonly DepotStatement[] {
    return structuredClone(this.#snapshots.get(depotKey) ?? []);
  }

  async saveDepotStatement(depotKey: string, statement: DepotStatement): Promise<DepotSaveResult> {
    await Promise.resolve();
    if (!this.#valid) return failed('invalidProfile');
    if (!this.#depots.some((depot) => depot.depotKey === depotKey)) return failed('accountKeyMismatch');
    if (!isDepotStatement(statement, depotValueCurrency)) return failed('readResultInvalid');
    const failure = this.#failures.shift();
    if (failure !== undefined) return failed(failure);
    const snapshots = this.#snapshots.get(depotKey) ?? [];
    snapshots.push(structuredClone(statement));
    this.#snapshots.set(depotKey, snapshots);
    return { kind: 'saved' };
  }
}
