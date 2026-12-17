import { z } from 'zod';
import { isCalendarDate } from '../dates/calendar-date';
import { isCalendarMonth } from '../dates/calendar-month';
import { accountIds } from './net-worth-schemas';
import { firstValue } from './read-query';

const maxPeriodDays = 366;

const maxMonths = 36;

const dayMillis = 86_400_000;

const day = firstValue.pipe(z.string().refine(isCalendarDate));

const month = firstValue.pipe(z.string().refine(isCalendarMonth));

const pending = firstValue
  .pipe(z.enum(['true', 'false']))
  .transform((value) => value === 'true')
  .default(false);

interface Range {
  readonly from: string;
  readonly to: string;
}

function daySpan({ from, to }: Range): number {
  return (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / dayMillis + 1;
}

function monthIndex(value: string): number {
  return Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
}

function monthSpan({ from, to }: Range): number {
  return monthIndex(to) - monthIndex(from) + 1;
}

export const spendingQuery = z
  .object({ from: day, to: day, accounts: accountIds, pending })
  .refine((range) => range.from <= range.to && daySpan(range) <= maxPeriodDays);

export const monthlySpendingQuery = z
  .object({ from: month, to: month, accounts: accountIds, pending })
  .refine((range) => range.from <= range.to && monthSpan(range) <= maxMonths);

const spentMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/);

const total = z.object({
  currency: z.string(),
  categoryId: z.string().nullable(),
  pending: z.boolean(),
  spentMinor,
  count: z.number().int().nonnegative(),
});

export const spendingResponse = z.object({ totals: z.array(total) });

export const monthlySpendingResponse = z.object({ months: z.array(z.object({ month: z.string(), totals: z.array(total) })) });
