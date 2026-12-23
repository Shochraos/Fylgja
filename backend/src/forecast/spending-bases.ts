import { roundHalfAwayFromZero } from '../net-worth/decimal-product';
import { type BasisFigures, spendingBases as basisNames, type SpendingBasis, type SpendingBasisChoice } from './forecast-types';
import type { MonthFlow } from './monthly-flows';

const basisMonthCounts: Readonly<Record<SpendingBasis, number>> = { lastMonth: 1, '3m': 3, '12m': 12 };

/** The newest items a basis averages over; all of them when the basis needs more than there are. */
export function basisItems<T>(basis: SpendingBasis, items: readonly T[]): readonly T[] {
  return items.slice(-basisMonthCounts[basis]);
}

export function averageMinor(values: readonly bigint[]): bigint {
  if (values.length === 0) return 0n;
  return roundHalfAwayFromZero(
    values.reduce((sum, value) => sum + value, 0n),
    BigInt(values.length),
  );
}

/** Average income and spending per basis, each rounded once (R3). */
export function spendingBases(flows: readonly MonthFlow[]): readonly BasisFigures[] {
  return basisNames.map((basis) => {
    if (flows.length < basisMonthCounts[basis]) return { basis, available: false, incomeMinor: null, spendingMinor: null };
    const used = basisItems(basis, flows);
    return {
      basis,
      available: true,
      incomeMinor: averageMinor(used.map((flow) => flow.incomeMinor)),
      spendingMinor: averageMinor(used.map((flow) => flow.spendingMinor)),
    };
  });
}

/** The stored average when available, else the longest available one, which `automatic` always takes. */
export function chosenBasis(bases: readonly BasisFigures[], stored: SpendingBasisChoice): SpendingBasis {
  const available = bases.filter((figures) => figures.available).map((figures) => figures.basis);
  if (stored !== 'automatic' && available.includes(stored)) return stored;
  return [...basisNames].reverse().find((basis) => available.includes(basis)) ?? 'lastMonth';
}
