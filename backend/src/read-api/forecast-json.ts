import type { BasisFigures, ForecastMonth, ForecastResult, ScheduledEntry } from '../forecast/forecast-types';
import type { DaysForecast, NotEnoughHistory, UpcomingForecast } from './forecast-reads';
import { assumptionsJson, plannedEventJson } from './forecast-settings-json';

type ReadyForecast = Extract<ForecastResult, { status: 'ready' }>;

function amount(value: bigint): string {
  return value.toString();
}

function nullableAmount(value: bigint | null): string | null {
  return value === null ? null : value.toString();
}

function dayAmount({ day, amountMinor }: { readonly day: string; readonly amountMinor: bigint }) {
  return { day, amountMinor: amount(amountMinor) };
}

function notEnoughJson({ status, completeMonths, requiredMonths }: NotEnoughHistory) {
  return { status, completeMonths, requiredMonths };
}

function entryJson({ day, kind, name, amountMinor, accountId, sourceId }: ScheduledEntry) {
  return { day, kind, name, amountMinor: amount(amountMinor), accountId, sourceId };
}

function basisJson({ basis, available, incomeMinor, spendingMinor }: BasisFigures) {
  return { basis, available, incomeMinor: nullableAmount(incomeMinor), spendingMinor: nullableAmount(spendingMinor) };
}

function monthJson(month: ForecastMonth) {
  return {
    month: month.month,
    current: month.current,
    netWorthMinor: amount(month.netWorthMinor),
    changeMinor: amount(month.changeMinor),
    lowMinor: amount(month.lowMinor),
    highMinor: amount(month.highMinor),
    investmentGrowthMinor: amount(month.investmentGrowthMinor),
    cashStartMinor: amount(month.cashStartMinor),
    cashEndMinor: amount(month.cashEndMinor),
    cashByDayMinor: month.cashByDay.map(amount),
    cashLow: dayAmount(month.cashLow),
    belowWarning: month.belowWarning,
    plannedEvents: month.plannedEvents,
  };
}

function readyJson(result: ReadyForecast) {
  const { start, summary } = result;
  return {
    status: result.status,
    currency: result.currency,
    today: result.today,
    start: {
      netWorthMinor: amount(start.netWorthMinor),
      cashMinor: amount(start.cashMinor),
      investmentsMinor: amount(start.investmentsMinor),
    },
    missing: [...result.missing],
    bases: result.bases.map(basisJson),
    basis: result.basis,
    assumptions: assumptionsJson(result.assumptions),
    incomeMinor: amount(result.incomeMinor),
    spendingMinor: amount(result.spendingMinor),
    savedMinor: amount(result.savedMinor),
    months: result.months.map(monthJson),
    summary: {
      netWorthMinor: amount(summary.netWorthMinor),
      changeMinor: amount(summary.changeMinor),
      lowMinor: amount(summary.lowMinor),
      highMinor: amount(summary.highMinor),
      savedPerMonthMinor: amount(summary.savedPerMonthMinor),
      investmentGrowthMinor: amount(summary.investmentGrowthMinor),
      lowestCash: dayAmount(summary.lowestCash),
    },
    recurring: result.recurring.map(({ id, accountId, kind, name, amountMinor, dayOfMonth, cash }) => ({
      id,
      accountId,
      kind,
      name,
      amountMinor: amount(amountMinor),
      dayOfMonth,
      cash,
    })),
    plannedEvents: result.plannedEvents.map(plannedEventJson),
  };
}

export function forecastJson(result: ForecastResult) {
  return result.status === 'ready' ? readyJson(result) : notEnoughJson(result);
}

export function daysJson(result: DaysForecast) {
  if (result.status === 'notEnoughHistory') return notEnoughJson(result);
  return {
    status: result.status,
    currency: result.currency,
    month: result.month,
    days: result.days.map(({ day, cashMinor, entries }) => ({
      day,
      cashMinor: nullableAmount(cashMinor),
      entries: entries.map(entryJson),
    })),
    lowest: result.lowest === null ? null : dayAmount(result.lowest),
  };
}

export function upcomingJson(result: UpcomingForecast) {
  if (result.status === 'notEnoughHistory') return notEnoughJson(result);
  return {
    status: result.status,
    currency: result.currency,
    entries: result.entries.map(entryJson),
    nextIncome: result.nextIncome === null ? null : entryJson(result.nextIncome),
  };
}
