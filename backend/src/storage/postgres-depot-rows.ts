import { asc, eq } from 'drizzle-orm';
import { requireValid } from '../banking/fints/checks';
import type { DepotHolding, DepotStatement } from '../banking/fints/types';
import type { Transaction } from './postgres-login-rows';
import { depotHoldings, depotStatements } from './schema';

type HoldingRow = Omit<typeof depotHoldings.$inferSelect, 'id' | 'statementId'>;
type StatementRow = Omit<typeof depotStatements.$inferSelect, 'id' | 'observedAt'>;

function statementRow(depotId: string, statement: DepotStatement): StatementRow {
  return {
    depotId,
    statementDate: statement.statementDate,
    totalMinor: statement.total?.amountMinor ?? null,
    totalCurrency: statement.total?.currency ?? null,
    holdingCount: statement.holdings.length,
  };
}

function holdingRow(holding: DepotHolding, index: number): HoldingRow {
  const { price, value, acquisitionPrice } = holding;
  return {
    position: index + 1,
    isin: holding.isin ?? null,
    wkn: holding.wkn ?? null,
    name: holding.name ?? null,
    quantity: holding.quantity,
    quantityKind: holding.quantityKind,
    price: price?.value ?? null,
    priceKind: price?.kind ?? null,
    priceCurrency: price?.kind === 'amount' ? price.currency : null,
    priceDate: holding.priceDate ?? null,
    valueMinor: value?.amountMinor ?? null,
    valueCurrency: value?.currency ?? null,
    acquisitionPrice: acquisitionPrice?.value ?? null,
    acquisitionCurrency: acquisitionPrice?.currency ?? null,
  };
}

function sameRow<T extends object>(stored: T | undefined, expected: T): boolean {
  return stored !== undefined && Object.entries(expected).every(([key, value]) => stored[key as keyof T] === value);
}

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

export async function insertDepotSnapshot(tx: Transaction, depotId: string, statement: DepotStatement): Promise<void> {
  const expected = statementRow(depotId, statement);
  const [inserted] = await tx
    .insert(depotStatements)
    .values({ ...expected, observedAt: new Date() })
    .returning({ id: depotStatements.id });
  requireValid(inserted, 'stateWriteFailed');
  const rows = statement.holdings.map(holdingRow);
  if (rows.length > 0) await tx.insert(depotHoldings).values(rows.map((row) => ({ ...row, statementId: inserted.id })));
  const [stored] = await tx
    .select({
      depotId: depotStatements.depotId,
      statementDate: depotStatements.statementDate,
      totalMinor: depotStatements.totalMinor,
      totalCurrency: depotStatements.totalCurrency,
      holdingCount: depotStatements.holdingCount,
    })
    .from(depotStatements)
    .where(eq(depotStatements.id, inserted.id));
  requireValid(sameRow(stored, expected), 'stateWriteFailed');
  const storedRows = await tx
    .select(holdingColumns)
    .from(depotHoldings)
    .where(eq(depotHoldings.statementId, inserted.id))
    .orderBy(asc(depotHoldings.position));
  requireValid(storedRows.length === rows.length && rows.every((row, index) => sameRow(storedRows[index], row)), 'stateWriteFailed');
}
