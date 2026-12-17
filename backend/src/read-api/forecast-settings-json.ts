import type { Assumptions, PlannedEvent } from '../forecast/forecast-types';

export function plannedEventJson({ id, name, day, amountMinor, currency, repeat }: PlannedEvent) {
  return { id, name, day, amountMinor: amountMinor.toString(), currency, repeat };
}

export function assumptionsJson({ spendingBasis, monthlyIncomeMinor, investmentReturn, cashWarningMinor }: Assumptions) {
  return {
    spendingBasis,
    monthlyIncomeMinor: monthlyIncomeMinor === null ? null : monthlyIncomeMinor.toString(),
    investmentReturn,
    cashWarningMinor: cashWarningMinor === null ? null : cashWarningMinor.toString(),
  };
}
