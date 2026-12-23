import { historyLengthMonths, pathEnd } from '../forecast/balance-path';
import type { BasisFigures, CashForecast, CashRange, DayEntry, ForecastMonth, ForecastResult } from '../forecast/forecast-types';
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

function entryJson<K extends DayEntry['kind']>({ day, kind, name, amountMinor, accountId, sourceId }: DayEntry & { readonly kind: K }) {
  return { day, kind, name, amountMinor: amount(amountMinor), accountId, sourceId };
}

function basisJson({ basis, available, incomeMinor, spendingMinor }: BasisFigures) {
  return { basis, available, incomeMinor: nullableAmount(incomeMinor), spendingMinor: nullableAmount(spendingMinor) };
}

function cashJson(cash: CashForecast) {
  if (cash.method === 'rules') return { method: cash.method, reason: cash.reason };
  const { forecast } = cash;
  const { accuracy, path } = forecast;
  return {
    method: cash.method,
    model: forecast.model,
    madeAt: forecast.madeAt.toISOString(),
    through: path.through,
    until: pathEnd(path),
    historyMonths: historyLengthMonths(forecast),
    accuracy: accuracy === null ? null : { forecasts: accuracy.forecasts, averageMissMinor: amount(accuracy.averageMissMinor) },
  };
}

function rangeJson({ lowMinor, highMinor }: CashRange) {
  return { lowMinor: amount(lowMinor), highMinor: amount(highMinor) };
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
    firstMonth: result.firstMonth,
    start: {
      netWorthMinor: amount(start.netWorthMinor),
      cashMinor: amount(start.cashMinor),
      investmentsMinor: amount(start.investmentsMinor),
    },
    cash: cashJson(result.cash),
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
    recurring: result.recurring.map(({ id, accountId, kind, name, amountMinor, dayOfMonth, cash, choice }) => ({
      id,
      accountId,
      kind,
      name,
      amountMinor: amount(amountMinor),
      dayOfMonth,
      cash,
      choice,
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
    cash: cashJson(result.cash),
    startMinor: nullableAmount(result.startMinor),
    days: result.days.map(({ day, booked, cashMinor, range, entries }) => ({
      day,
      booked,
      cashMinor: nullableAmount(cashMinor),
      range: range === null ? null : rangeJson(range),
      entries: entries.map((entry) => entryJson(entry)),
    })),
    lowest: result.lowest === null ? null : dayAmount(result.lowest),
  };
}

export function upcomingJson(result: UpcomingForecast) {
  if (result.status === 'notEnoughHistory') return notEnoughJson(result);
  return {
    status: result.status,
    currency: result.currency,
    entries: result.entries.map((entry) => entryJson(entry)),
    nextIncome: result.nextIncome === null ? null : entryJson(result.nextIncome),
  };
}
