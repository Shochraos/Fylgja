import { addDays } from '../dates/calendar-month';
import { productMinor } from './decimal-product';
import type { DepotStatementFigures, HoldingFigures } from './figures';

const paidInDigits = 2;

export function statementValue(statement: DepotStatementFigures, currency: string): bigint | null {
  if (statement.totalMinor !== null && statement.totalCurrency === currency) return statement.totalMinor;
  if (statement.holdings.length === 0) return statement.totalMinor === null ? 0n : null;
  let sum = 0n;
  for (const holding of statement.holdings) {
    if (holding.valueMinor === null || holding.valueCurrency !== currency) return null;
    sum += holding.valueMinor;
  }
  return sum;
}

function holdingPaidIn(holding: HoldingFigures, currency: string): bigint | null {
  if (holding.acquisitionPrice === null || holding.quantityKind === 'nominal' || holding.acquisitionCurrency !== currency) return null;
  return productMinor(holding.quantity, holding.acquisitionPrice, paidInDigits) ?? null;
}

export function paidIn(statement: DepotStatementFigures, currency: string): bigint | null {
  if (statement.holdings.length === 0) return null;
  let sum = 0n;
  for (const holding of statement.holdings) {
    const amount = holdingPaidIn(holding, currency);
    if (amount === null) return null;
    sum += amount;
  }
  return sum;
}

function isNewer(candidate: DepotStatementFigures, current: DepotStatementFigures): boolean {
  if (candidate.statementDate !== current.statementDate) return candidate.statementDate > current.statementDate;
  return candidate.observedAt.getTime() > current.observedAt.getTime();
}

export function statementAt(statements: readonly DepotStatementFigures[], day: string): DepotStatementFigures | null {
  const earliest = addDays(day, -6);
  let newest: DepotStatementFigures | null = null;
  for (const statement of statements) {
    if (statement.statementDate < earliest || statement.statementDate > day) continue;
    if (!newest || isNewer(statement, newest)) newest = statement;
  }
  return newest;
}
