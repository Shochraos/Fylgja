import { addDays, daysOfMonth, monthOf } from '../dates/calendar-month';
import { compoundedValue } from '../net-worth/decimal-product';
import { spreadOverDays } from './day-spread';
import { rangeHalfWidth } from './forecast-range';
import type {
  BasisFigures,
  DayEntry,
  DayEntryKind,
  ForecastDay,
  ForecastInput,
  ForecastMonth,
  ForecastResult,
  PlannedEvent,
  RecurringEntry,
  ScheduledEntry,
  SpendingBasis,
} from './forecast-types';
import { historyMonths, monthEnd } from './history-months';
import { cashMonthlyNet, monthlyFlows } from './monthly-flows';
import { expandEvents } from './planned-events';
import { detectRecurring, scheduleRecurring } from './recurring-payments';
import { averageMinor, basisItems, chosenBasis, spendingBases } from './spending-bases';

const requiredMonths = 2;
const kindOrder: Readonly<Record<DayEntryKind, number>> = { income: 0, payment: 1, transfer: 2, planned: 3, other: 4 };

interface FlowFigures {
  readonly bases: readonly BasisFigures[];
  readonly basis: SpendingBasis;
  readonly incomeMinor: bigint;
  readonly spendingMinor: bigint;
  readonly savedMinor: bigint;
  readonly cashFlowMinor: bigint;
  readonly netFlows: readonly bigint[];
}

interface Start {
  readonly netWorthMinor: bigint;
  readonly cashMinor: bigint;
  readonly investmentsMinor: bigint;
}

interface Projection {
  readonly today: string;
  readonly months: readonly string[];
  readonly start: Start;
  readonly cashIds: ReadonlySet<string>;
  readonly recurring: readonly RecurringEntry[];
  readonly entries: readonly ScheduledEntry[];
  readonly figures: FlowFigures;
}

/** The forecast from today through the last listed month's end (R1–R9). */
export function forecast(input: ForecastInput): ForecastResult {
  const history = historyMonths(input.cashAccounts, input.today);
  const currency = input.cashAccounts[0]?.currency;
  if (history.length < requiredMonths || currency === undefined) {
    return { status: 'notEnoughHistory', completeMonths: history.length, requiredMonths };
  }
  const anchor = input.cashAccounts.map((account) => account.through ?? input.today).sort()[0] ?? input.today;
  const months = listedMonths(input.today, input.months);
  const lastDay = monthEnd(months.at(-1) ?? monthOf(input.today));
  const historyIds = new Set(input.historyAccounts.map((account) => account.id));
  const bookings = input.bookings.filter((booking) => booking.currency === currency && historyIds.has(booking.accountId));
  const recurring = detectRecurring(bookings, input.today);
  const cashIds = new Set(input.cashAccounts.map((account) => account.id));
  const start = {
    netWorthMinor: input.netWorthMinor,
    cashMinor: input.cashAccounts.reduce((sum, account) => sum + (account.currentMinor ?? 0n), 0n),
    investmentsMinor: input.investmentsMinor,
  };
  const figures = flowFigures(input, history, currency);
  const entries = [
    ...scheduleRecurring(recurring, bookings, anchor, input.today, lastDay),
    ...expandEvents(input.events, input.today, lastDay, currency),
  ];
  const projection: Projection = { today: input.today, months, start, cashIds, recurring, entries, figures };
  const days = projectedDays(projection);
  const monthList = monthFigures(input, projection, days);
  const horizon = monthList.at(-1);
  if (!horizon) throw new RangeError('a forecast lists at least the current month');
  return {
    status: 'ready',
    currency,
    today: input.today,
    firstMonth: firstCoveredMonth(input),
    anchor,
    start,
    missing: input.missing,
    bases: figures.bases,
    basis: figures.basis,
    assumptions: input.assumptions,
    incomeMinor: figures.incomeMinor,
    spendingMinor: figures.spendingMinor,
    savedMinor: figures.savedMinor,
    recurring: recurring.map((entry) => ({ ...entry, cash: cashIds.has(entry.accountId) })),
    plannedEvents: [...input.events].sort(compareEvents),
    days,
    months: monthList,
    summary: {
      netWorthMinor: horizon.netWorthMinor,
      changeMinor: horizon.netWorthMinor - start.netWorthMinor,
      lowMinor: horizon.lowMinor,
      highMinor: horizon.highMinor,
      savedPerMonthMinor: figures.savedMinor,
      investmentGrowthMinor: horizon.investmentGrowthMinor,
      lowestCash: earliestLowest(days) ?? { day: input.today, amountMinor: start.cashMinor },
    },
  };
}

function firstCoveredMonth({ cashAccounts, today }: ForecastInput): string {
  return monthOf(cashAccounts.map((account) => account.coveredFrom ?? today).sort()[0] ?? today);
}

/** The current month and the next `count` months. */
function listedMonths(today: string, count: number): readonly string[] {
  const months = [monthOf(today)];
  for (let index = 0; index < count; index += 1) months.push(monthOf(addDays(`${months.at(-1)}-01`, 31)));
  return months;
}

/** Basis income, spending and saving, and the cash accounts' monthly flow with the income assumption (R3, R4, R7). */
function flowFigures(input: ForecastInput, history: readonly string[], currency: string): FlowFigures {
  const flows = monthlyFlows(input.sums, input.historyAccounts, history, currency);
  const bases = spendingBases(flows);
  const basis = chosenBasis(bases, input.assumptions.spendingBasis);
  const chosen = bases.find((figures) => figures.basis === basis);
  const basisIncome = chosen?.incomeMinor ?? 0n;
  const spendingMinor = chosen?.spendingMinor ?? 0n;
  const incomeMinor = input.assumptions.monthlyIncomeMinor ?? basisIncome;
  const cashNet = averageMinor(cashMonthlyNet(input.sums, input.cashAccounts, basisItems(basis, history), currency));
  return {
    bases,
    basis,
    incomeMinor,
    spendingMinor,
    savedMinor: incomeMinor - spendingMinor,
    cashFlowMinor: cashNet + incomeMinor - basisIncome,
    netFlows: flows.map((flow) => flow.incomeMinor - flow.spendingMinor),
  };
}

/** Cash and net worth (without investment growth) at the end of each day after today (R7, R8). */
function projectedDays(projection: Projection): readonly ForecastDay[] {
  const { today, start, cashIds, figures } = projection;
  const onCash = (entry: ScheduledEntry) => entry.kind === 'planned' || (entry.accountId !== null && cashIds.has(entry.accountId));
  const cashVariable = figures.cashFlowMinor - sumOf(projection.recurring.filter((entry) => cashIds.has(entry.accountId)));
  const netWorthVariable = figures.savedMinor - sumOf(projection.recurring.filter((entry) => entry.kind !== 'transfer'));
  const entriesByDay = new Map<string, ScheduledEntry[]>();
  for (const entry of projection.entries) entriesByDay.set(entry.day, [...(entriesByDay.get(entry.day) ?? []), entry]);
  let cashMinor = start.cashMinor;
  let netWorthMinor = start.netWorthMinor;
  const days: ForecastDay[] = [];
  for (const month of projection.months) {
    const cashShares = spreadOverDays(cashVariable, month);
    const netWorthShares = spreadOverDays(netWorthVariable, month);
    daysOfMonth(month).forEach((day, index) => {
      if (day <= today) return;
      const entries = entriesByDay.get(day) ?? [];
      cashMinor += (cashShares[index] ?? 0n) + sumOf(entries.filter(onCash));
      netWorthMinor += (netWorthShares[index] ?? 0n) + sumOf(entries.filter((entry) => entry.kind !== 'transfer'));
      days.push({ day, cashMinor, netWorthMinor, entries: entries.filter(onCash).sort(compareDayEntries) });
    });
  }
  return days;
}

/** Each listed month's end figures, with investment growth and the likely range (R8, R9). */
function monthFigures(input: ForecastInput, projection: Projection, days: readonly ForecastDay[]): readonly ForecastMonth[] {
  const { today, start, figures } = projection;
  const warning = input.assumptions.cashWarningMinor;
  const months: ForecastMonth[] = [];
  let previous = { netWorthMinor: start.netWorthMinor, cashMinor: start.cashMinor, daysAhead: 0 };
  projection.months.forEach((month, index) => {
    const inMonth = days.filter((day) => monthOf(day.day) === month);
    const end = inMonth.at(-1);
    const daysAhead = previous.daysAhead + inMonth.length;
    const growth = investmentGrowth(start.investmentsMinor, input.assumptions.investmentReturn, index);
    const netWorthMinor = (end?.netWorthMinor ?? start.netWorthMinor) + growth;
    const half = rangeHalfWidth(figures.netFlows, daysAhead);
    const cashEndMinor = end?.cashMinor ?? previous.cashMinor;
    const cashLow = earliestLowest(inMonth) ?? { day: today, amountMinor: start.cashMinor };
    months.push({
      month,
      current: index === 0,
      netWorthMinor,
      changeMinor: netWorthMinor - previous.netWorthMinor,
      lowMinor: netWorthMinor - half,
      highMinor: netWorthMinor + half,
      investmentGrowthMinor: growth,
      cashStartMinor: previous.cashMinor,
      cashEndMinor,
      cashByDay: inMonth.map((day) => day.cashMinor),
      cashLow,
      belowWarning: warning !== null && cashLow.amountMinor < warning,
      plannedEvents: inMonth.flatMap((day) => day.entries).filter((entry) => entry.kind === 'planned').length,
    });
    previous = { netWorthMinor, cashMinor: cashEndMinor, daysAhead };
  });
  return months;
}

function investmentGrowth(investmentsMinor: bigint, investmentReturn: string, months: number): bigint {
  const value = compoundedValue(investmentsMinor, investmentReturn, months);
  if (value === undefined) throw new RangeError('the investment return was not validated');
  return value - investmentsMinor;
}

/** The earliest day with the lowest known cash. */
export function earliestLowest(
  days: readonly { readonly day: string; readonly cashMinor: bigint | null }[],
): { readonly day: string; readonly amountMinor: bigint } | undefined {
  let lowest: { readonly day: string; readonly amountMinor: bigint } | undefined;
  for (const { day, cashMinor } of days) {
    if (cashMinor !== null && (!lowest || cashMinor < lowest.amountMinor)) lowest = { day, amountMinor: cashMinor };
  }
  return lowest;
}

function sumOf(entries: readonly { readonly amountMinor: bigint }[]): bigint {
  return entries.reduce((sum, entry) => sum + entry.amountMinor, 0n);
}

/** The order of one day's entries: by kind, then name, then source. */
export function compareDayEntries(left: DayEntry, right: DayEntry): number {
  return kindOrder[left.kind] - kindOrder[right.kind] || compareText(left.name, right.name) || compareText(left.sourceId, right.sourceId);
}

function compareEvents(left: PlannedEvent, right: PlannedEvent): number {
  return compareText(left.day, right.day) || compareText(left.name, right.name) || compareText(left.id, right.id);
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
