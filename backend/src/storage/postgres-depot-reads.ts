import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import type { Database } from './database';
import { depotDisplayName } from './item-display-name';
import { heldLoginOf } from './postgres-held-login';
import { sharer, sharerColumns, sharerOf, withSharedBy } from './postgres-shared-by';
import type { SharePerson } from './postgres-user-lookup';
import { bankLogins, depotAccess, depotHoldings, depotStatements, depots } from './schema';

export interface StatementRecord {
  readonly id: number;
  readonly statementDate: string;
  readonly observedAt: Date;
  readonly totalMinor: bigint | null;
  readonly totalCurrency: string | null;
  readonly holdingCount: number;
}

export interface DepotSummary {
  readonly id: string;
  readonly role: AccessRole;
  readonly bankCode: string;
  readonly depotNumber: string;
  readonly displayName: string;
  readonly loginId: string | null;
  readonly synced: true;
  readonly sharedBy: SharePerson | null;
  readonly latest: StatementRecord | null;
}

export interface HoldingRecord {
  readonly position: number;
  readonly isin: string | null;
  readonly wkn: string | null;
  readonly name: string | null;
  readonly quantity: string;
  readonly quantityKind: 'units' | 'nominal';
  readonly price: string | null;
  readonly priceKind: 'amount' | 'percent' | null;
  readonly priceCurrency: string | null;
  readonly priceDate: string | null;
  readonly valueMinor: bigint | null;
  readonly valueCurrency: string | null;
  readonly acquisitionPrice: string | null;
  readonly acquisitionCurrency: string | null;
}

export interface StatementWithHoldings {
  readonly statement: StatementRecord;
  readonly holdings: readonly HoldingRecord[];
}

const statementColumns = {
  id: depotStatements.id,
  statementDate: depotStatements.statementDate,
  observedAt: depotStatements.observedAt,
  totalMinor: depotStatements.totalMinor,
  totalCurrency: depotStatements.totalCurrency,
  holdingCount: depotStatements.holdingCount,
};

const holdingColumns = {
  position: depotHoldings.position,
  isin: depotHoldings.isin,
  wkn: depotHoldings.wkn,
  name: depotHoldings.name,
  quantity: depotHoldings.quantity,
  quantityKind: depotHoldings.quantityKind,
  price: depotHoldings.price,
  priceKind: depotHoldings.priceKind,
  priceCurrency: depotHoldings.priceCurrency,
  priceDate: depotHoldings.priceDate,
  valueMinor: depotHoldings.valueMinor,
  valueCurrency: depotHoldings.valueCurrency,
  acquisitionPrice: depotHoldings.acquisitionPrice,
  acquisitionCurrency: depotHoldings.acquisitionCurrency,
};

export const newestFirst = [desc(depotStatements.statementDate), desc(depotStatements.observedAt), desc(depotStatements.id)];

export class PostgresDepotReads {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async list(userId: string): Promise<readonly DepotSummary[]> {
    const rows = await this.#db
      .select({
        id: depots.id,
        role: depotAccess.role,
        bankCode: depots.bankCode,
        depotNumber: depots.depotNumber,
        displayName: depotDisplayName(),
        loginId: bankLogins.id,
        ...sharerColumns,
      })
      .from(depotAccess)
      .innerJoin(depots, eq(depots.id, depotAccess.depotId))
      .leftJoin(bankLogins, heldLoginOf(depots.loginId, userId))
      .leftJoin(sharer, sharerOf(depotAccess.grantedBy))
      .where(eq(depotAccess.userId, userId))
      .orderBy(asc(depots.createdAt), asc(depots.id));
    if (rows.length === 0) return [];
    const latest = await this.#latestStatements(rows.map((row) => row.id));
    return rows.map(withSharedBy).map((row) => ({
      ...row,
      synced: true as const,
      latest: latest.get(row.id) ?? null,
    }));
  }

  statements(depotId: string, limit: number): Promise<readonly StatementRecord[]> {
    return this.#db
      .select(statementColumns)
      .from(depotStatements)
      .where(eq(depotStatements.depotId, depotId))
      .orderBy(...newestFirst)
      .limit(limit);
  }

  async statement(depotId: string, statementId: number): Promise<StatementWithHoldings | undefined> {
    const [statement] = await this.#db
      .select(statementColumns)
      .from(depotStatements)
      .where(and(eq(depotStatements.depotId, depotId), eq(depotStatements.id, statementId)));
    return statement === undefined ? undefined : { statement, holdings: await this.#holdings(statement.id) };
  }

  async latest(depotId: string): Promise<StatementWithHoldings | undefined> {
    const [statement] = await this.statements(depotId, 1);
    return statement === undefined ? undefined : { statement, holdings: await this.#holdings(statement.id) };
  }

  #holdings(statementId: number): Promise<readonly HoldingRecord[]> {
    return this.#db
      .select(holdingColumns)
      .from(depotHoldings)
      .where(eq(depotHoldings.statementId, statementId))
      .orderBy(asc(depotHoldings.position));
  }

  async #latestStatements(ids: readonly string[]): Promise<Map<string, StatementRecord>> {
    const rows = await this.#db
      .selectDistinctOn([depotStatements.depotId], { depotId: depotStatements.depotId, ...statementColumns })
      .from(depotStatements)
      .where(inArray(depotStatements.depotId, [...ids]))
      .orderBy(depotStatements.depotId, ...newestFirst);
    return new Map(rows.map(({ depotId, ...statement }) => [depotId, statement]));
  }
}
