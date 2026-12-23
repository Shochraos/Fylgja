import { z } from 'zod';
import { isCalendarMonth } from '../dates/calendar-month';
import { maxPathReplays } from '../forecast/balance-path';
import { eventRepeats, forecastMonths, spendingBases, spendingBasisChoices } from '../forecast/forecast-types';
import { recurringChoices } from '../forecast/recurring-choices';
import { upcomingLimit } from '../read-api/forecast-reads';
import { accountIds } from './net-worth-schemas';
import { firstValue } from './read-query';

const amountMinor = z.string().regex(/^(0|-?[1-9][0-9]*)$/);

export const plannedEventResponse = z.object({
  id: z.string(),
  name: z.string(),
  day: z.iso.date(),
  amountMinor,
  currency: z.string(),
  repeat: z.enum(eventRepeats),
});

export const plannedEventsResponse = z.object({ events: z.array(plannedEventResponse) });

export const changedEventResponse = z.object({ event: plannedEventResponse });

export const assumptionsResponse = z.object({
  spendingBasis: z.enum(spendingBasisChoices),
  monthlyIncomeMinor: amountMinor.nullable(),
  investmentReturn: z.string(),
  cashWarningMinor: amountMinor.nullable(),
});

export const storedAssumptionsResponse = z.object({ assumptions: assumptionsResponse });

const flag = firstValue
  .pipe(z.enum(['true', 'false']))
  .transform((value) => value === 'true')
  .default(true);

function count(bounds: { readonly min: number; readonly max: number; readonly fallback: number }) {
  return firstValue
    .pipe(z.string().regex(/^[1-9][0-9]?$/))
    .transform(Number)
    .pipe(z.number().min(bounds.min).max(bounds.max))
    .default(bounds.fallback);
}

export const forecastQuery = z.object({ months: count(forecastMonths), accounts: accountIds, investments: flag, liabilities: flag });

export const forecastDaysQuery = z.object({ month: firstValue.pipe(z.string().refine(isCalendarMonth)).optional(), accounts: accountIds });

export const upcomingQuery = z.object({ limit: count(upcomingLimit), accounts: accountIds });

/** The ID that the forecast answers for a monthly payment. */
export const paymentIdParam = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) });

/** `enabled` is false while an admin has switched the model off or the server has no Python for it. */
export const forecastModelResponse = z.object({ enabled: z.boolean(), running: z.boolean(), failed: z.boolean() });

export const recurringChoiceBody = z.strictObject({ choice: z.enum(recurringChoices) });

const calendarDate = z.iso.date();

const dayAmount = z.object({ day: calendarDate, amountMinor });

const notEnoughHistory = z.object({
  status: z.literal('notEnoughHistory'),
  completeMonths: z.number().int(),
  requiredMonths: z.number().int(),
});

const entry = z.object({
  day: calendarDate,
  kind: z.enum(['income', 'payment', 'transfer', 'planned']),
  name: z.string(),
  amountMinor,
  accountId: z.string().nullable(),
  sourceId: z.string(),
});

/** `other` is a booking outside every monthly entry; only booked days have it. */
const dayEntry = entry.extend({ kind: z.enum([...entry.shape.kind.options, 'other']) });

const basis = z.object({
  basis: z.enum(spendingBases),
  available: z.boolean(),
  incomeMinor: amountMinor.nullable(),
  spendingMinor: amountMinor.nullable(),
});

const forecastMonth = z.object({
  month: z.string(),
  current: z.boolean(),
  netWorthMinor: amountMinor,
  changeMinor: amountMinor,
  lowMinor: amountMinor,
  highMinor: amountMinor,
  investmentGrowthMinor: amountMinor,
  cashStartMinor: amountMinor,
  cashEndMinor: amountMinor,
  cashByDayMinor: z.array(amountMinor),
  cashLow: dayAmount,
  belowWarning: z.boolean(),
  plannedEvents: z.number().int(),
});

const recurringEntry = z.object({
  id: z.string(),
  accountId: z.string(),
  kind: z.enum(['income', 'payment', 'transfer']),
  name: z.string(),
  amountMinor,
  dayOfMonth: z.number().int(),
  cash: z.boolean(),
  choice: z.enum(recurringChoices).nullable(),
});

/** What makes the cash forecast: the model, or the averages while it is off, another basis is chosen or no path of it fits. */
const cashForecast = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('model'),
    model: z.string(),
    madeAt: z.iso.datetime(),
    through: calendarDate,
    until: calendarDate,
    historyMonths: z.number().int(),
    accuracy: z.object({ forecasts: z.number().int().min(1).max(maxPathReplays), averageMissMinor: amountMinor }).nullable(),
  }),
  z.object({ method: z.literal('rules'), reason: z.enum(['off', 'basisChosen', 'none']) }),
]);

const readyForecast = z.object({
  status: z.literal('ready'),
  currency: z.string(),
  today: calendarDate,
  firstMonth: z.string(),
  start: z.object({ netWorthMinor: amountMinor, cashMinor: amountMinor, investmentsMinor: amountMinor }),
  cash: cashForecast,
  missing: z.array(z.string()),
  bases: z.array(basis),
  basis: z.enum(spendingBases),
  assumptions: assumptionsResponse,
  incomeMinor: amountMinor,
  spendingMinor: amountMinor,
  savedMinor: amountMinor,
  months: z.array(forecastMonth),
  summary: z.object({
    netWorthMinor: amountMinor,
    changeMinor: amountMinor,
    lowMinor: amountMinor,
    highMinor: amountMinor,
    savedPerMonthMinor: amountMinor,
    investmentGrowthMinor: amountMinor,
    lowestCash: dayAmount,
  }),
  recurring: z.array(recurringEntry),
  plannedEvents: z.array(plannedEventResponse),
});

export const forecastResponse = z.discriminatedUnion('status', [notEnoughHistory, readyForecast]);

const forecastDay = z.object({
  day: calendarDate,
  booked: z.boolean(),
  cashMinor: amountMinor.nullable(),
  range: z.object({ lowMinor: amountMinor, highMinor: amountMinor }).nullable(),
  entries: z.array(dayEntry),
});

export const daysResponse = z.discriminatedUnion('status', [
  notEnoughHistory,
  z.object({
    status: z.literal('ready'),
    currency: z.string(),
    month: z.string(),
    cash: cashForecast,
    startMinor: amountMinor.nullable(),
    days: z.array(forecastDay),
    lowest: dayAmount.nullable(),
  }),
]);

export const upcomingResponse = z.discriminatedUnion('status', [
  notEnoughHistory,
  z.object({ status: z.literal('ready'), currency: z.string(), entries: z.array(entry), nextIncome: entry.nullable() }),
]);
