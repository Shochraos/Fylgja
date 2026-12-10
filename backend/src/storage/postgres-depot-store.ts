import { eq } from 'drizzle-orm';
import type { StoreFailure } from '../banking/account-store';
import { storeFailureReason } from '../banking/account-store-checks';
import { type DepotSaveResult, type DepotStore, depotValueCurrency, type StoreDepot } from '../banking/depot-store';
import { isDepotProfile, isDepotStatement } from '../banking/depot-store-checks';
import { requireValid } from '../banking/fints/checks';
import type { DepotStatement, FailureReason } from '../banking/fints/types';
import type { Database, Transaction } from './database';
import { sameDepotNumber } from './depot-number';
import { insertDepotSnapshot } from './postgres-depot-rows';
import { grantHolderOwnership } from './postgres-ownership-rows';
import { bankLogins, depots } from './schema';

function failed(reason: FailureReason): StoreFailure {
  return { kind: 'failed', reason };
}

export class PostgresDepotStore implements DepotStore {
  readonly #db: Database;
  readonly #loginKey: string;
  readonly #depots: readonly StoreDepot[];
  readonly #valid: boolean;

  constructor(db: Database, loginKey: string, configured: readonly StoreDepot[]) {
    this.#db = db;
    this.#loginKey = loginKey;
    this.#valid = isDepotProfile(configured);
    this.#depots = this.#valid ? Object.freeze(configured.map((depot) => Object.freeze({ ...depot }))) : [];
  }

  async saveDepotStatement(depotKey: string, statement: DepotStatement): Promise<DepotSaveResult> {
    if (!this.#valid) return failed('invalidProfile');
    const depot = this.#depots.find((candidate) => candidate.depotKey === depotKey);
    if (!depot) return failed('accountKeyMismatch');
    if (!isDepotStatement(statement, depotValueCurrency)) return failed('readResultInvalid');
    try {
      await this.#db.transaction(
        async (tx) => {
          const depotId = await this.#depotId(tx, depot);
          await insertDepotSnapshot(tx, depotId, statement);
        },
        { isolationLevel: 'read committed' },
      );
      return { kind: 'saved' };
    } catch (error) {
      return failed(storeFailureReason(error, 'deliveryFailed'));
    }
  }

  async #depotId(tx: Transaction, { depotKey, bankCode, depotNumber }: StoreDepot): Promise<string> {
    const [login] = await tx
      .select({ id: bankLogins.id, bankCode: bankLogins.bankCode })
      .from(bankLogins)
      .where(eq(bankLogins.loginKey, this.#loginKey));
    requireValid(login, 'stateUnreadable');
    requireValid(login.bankCode === bankCode, 'accountKeyMismatch');
    const [known] = await tx.select({ id: depots.id }).from(depots).where(eq(depots.depotKey, depotKey));
    if (!known) {
      const onLogin = await tx.select({ depotNumber: depots.depotNumber }).from(depots).where(eq(depots.loginId, login.id));
      requireValid(!onLogin.some((row) => sameDepotNumber(row.depotNumber, depotNumber)), 'accountKeyMismatch');
    }
    await tx
      .insert(depots)
      .values({ depotKey, bankCode, depotNumber, loginId: login.id, createdAt: new Date() })
      .onConflictDoNothing({ target: depots.depotKey });
    const [row] = await tx.select().from(depots).where(eq(depots.depotKey, depotKey));
    requireValid(row && row.bankCode === bankCode && row.depotNumber === depotNumber && row.loginId === login.id, 'accountKeyMismatch');
    await grantHolderOwnership(tx, { kind: 'depot', id: row.id }, login.id);
    return row.id;
  }
}
