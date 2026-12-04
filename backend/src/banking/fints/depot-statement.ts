import { requireValid } from './checks';
import type { Mt535Holding, Mt535Statement, SwiftAmount } from './mt535-statement';
import { minorUnits } from './swift-decimal';
import type { DepotHolding, DepotStatement, Money } from './types';

export interface DepotExpectation {
  readonly matchesSafekeeping: (bankCode: string, account: string) => boolean;
  readonly currency: string;
  readonly today: string;
}

function money(amount: SwiftAmount, currency: string): Money {
  requireValid(amount.currency === currency, 'depotInvalid');
  const amountMinor = minorUnits(amount.value, 2);
  requireValid(amountMinor !== undefined, 'depotInvalid');
  return Object.freeze({ amountMinor, currency });
}

function depotHolding(holding: Mt535Holding, currency: string): DepotHolding {
  return Object.freeze({
    ...(holding.isin === undefined ? {} : { isin: holding.isin }),
    ...(holding.wkn === undefined ? {} : { wkn: holding.wkn }),
    ...(holding.name === undefined ? {} : { name: holding.name }),
    quantity: holding.quantity,
    quantityKind: holding.quantityKind,
    ...(holding.price === undefined ? {} : { price: Object.freeze({ ...holding.price }) }),
    ...(holding.priceDate === undefined ? {} : { priceDate: holding.priceDate }),
    ...(holding.value === undefined ? {} : { value: money(holding.value, currency) }),
    ...(holding.acquisitionPrice === undefined
      ? {}
      : { acquisitionPrice: Object.freeze({ value: holding.acquisitionPrice.value, currency: holding.acquisitionPrice.currency }) }),
  });
}

export function checkedDepotStatement(parsed: Mt535Statement, expected: DepotExpectation): DepotStatement {
  requireValid(expected.matchesSafekeeping(parsed.safekeeping.bankCode, parsed.safekeeping.account), 'statementAccountMismatch');
  requireValid(parsed.statementDate <= expected.today, 'depotInvalid');
  const holdings = Object.freeze(parsed.holdings.map((holding) => depotHolding(holding, expected.currency)));
  if (parsed.total === undefined) return Object.freeze({ statementDate: parsed.statementDate, holdings });
  const total = money(parsed.total, expected.currency);
  const sum = holdings.reduce((running, holding) => running + (holding.value?.amountMinor ?? 0n), 0n);
  requireValid(sum === total.amountMinor, 'depotIncomplete');
  return Object.freeze({ statementDate: parsed.statementDate, holdings, total });
}
