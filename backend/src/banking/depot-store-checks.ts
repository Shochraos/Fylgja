import type { StoreDepot } from './depot-store';
import { isRecord, isUnknownArray } from './fints/checks';
import { isCanonicalDecimal } from './fints/swift-decimal';
import type { DepotStatement } from './fints/types';
import { isAccountKey, isCurrency, isDate } from './state-values';

const isinPattern = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const wknPattern = /^[A-Z0-9]{6}$/;
const controlCharacter = /\p{Cc}/u;
const bigintLimit = 2n ** 63n;
const holdingFields = new Set(['isin', 'wkn', 'name', 'quantity', 'quantityKind', 'price', 'priceDate', 'value', 'acquisitionPrice']);
const statementFields = new Set(['statementDate', 'holdings', 'total']);
const quantityKinds: ReadonlySet<unknown> = new Set(['units', 'nominal']);

function hasOnly(value: Record<string, unknown>, fields: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => fields.has(key));
}

function isOptional(value: unknown, check: (item: unknown) => boolean): boolean {
  return value === undefined || check(value);
}

function isText(value: unknown): boolean {
  return typeof value === 'string' && !controlCharacter.test(value);
}

function isMoney(value: unknown, currency: string): boolean {
  return (
    isRecord(value) &&
    hasOnly(value, new Set(['amountMinor', 'currency'])) &&
    typeof value.amountMinor === 'bigint' &&
    value.amountMinor >= -bigintLimit &&
    value.amountMinor < bigintLimit &&
    value.currency === currency
  );
}

function isDecimalValue(value: unknown): boolean {
  return isRecord(value) && hasOnly(value, new Set(['value', 'currency'])) && isCanonicalDecimal(value.value) && isCurrency(value.currency);
}

function isPrice(value: unknown): boolean {
  if (!isRecord(value) || !isCanonicalDecimal(value.value)) return false;
  if (value.kind === 'percent') return hasOnly(value, new Set(['kind', 'value']));
  return value.kind === 'amount' && hasOnly(value, new Set(['kind', 'value', 'currency'])) && isCurrency(value.currency);
}

function isHolding(value: unknown, currency: string): boolean {
  if (!isRecord(value) || !hasOnly(value, holdingFields)) return false;
  const { isin, wkn, name, quantity, quantityKind, price, priceDate, acquisitionPrice } = value;
  return (
    (isin !== undefined || wkn !== undefined) &&
    isOptional(isin, (item) => typeof item === 'string' && isinPattern.test(item)) &&
    isOptional(wkn, (item) => typeof item === 'string' && wknPattern.test(item)) &&
    isOptional(name, isText) &&
    isCanonicalDecimal(quantity) &&
    !quantity.startsWith('-') &&
    quantityKinds.has(quantityKind) &&
    isOptional(price, isPrice) &&
    isOptional(priceDate, isDate) &&
    isOptional(value.value, (item) => isMoney(item, currency)) &&
    isOptional(acquisitionPrice, isDecimalValue)
  );
}

export function isDepotStatement(value: unknown, currency: string): value is DepotStatement {
  return (
    isRecord(value) &&
    hasOnly(value, statementFields) &&
    isDate(value.statementDate) &&
    isUnknownArray(value.holdings) &&
    value.holdings.every((holding) => isHolding(holding, currency)) &&
    isOptional(value.total, (item) => isMoney(item, currency))
  );
}

export function isDepotProfile(depots: readonly StoreDepot[]): boolean {
  return (
    isUnknownArray(depots) &&
    depots.every(
      (depot) => isRecord(depot) && isAccountKey(depot.depotKey) && /^\d{8}$/.test(depot.bankCode) && /^\d{1,10}$/.test(depot.depotNumber),
    ) &&
    new Set(depots.map((depot) => depot.depotKey)).size === depots.length
  );
}
