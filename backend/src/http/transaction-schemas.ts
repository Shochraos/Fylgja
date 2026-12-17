import { z } from 'zod';
import { accountIds } from './net-worth-schemas';
import { isReadablePeriod } from './period-query';
import { calendarDate, firstValue, limit } from './read-query';

const maxPage = 10_000;

const search = firstValue.pipe(z.string().trim().min(1).max(100)).optional();

const filter = firstValue.pipe(z.enum(['all', 'uncategorized', 'pending'])).default('all');

const sort = firstValue.pipe(z.enum(['newest', 'oldest'])).default('newest');

const page = firstValue
  .pipe(z.string().regex(/^[1-9][0-9]{0,4}$/))
  .transform(Number)
  .pipe(z.number().max(maxPage))
  .default(1);

function periodAllowed({ from, to }: { readonly from?: string | undefined; readonly to?: string | undefined }): boolean {
  if (from === undefined || to === undefined) return from === to;
  return isReadablePeriod({ from, to });
}

export const transactionQuery = z
  .object({ limit: limit(10, 50), from: calendarDate, to: calendarDate, accounts: accountIds, search, filter, sort, page })
  .refine(periodAllowed);
