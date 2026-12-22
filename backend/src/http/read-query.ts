import { validator } from 'hono-openapi';
import { type ZodType, z } from 'zod';
import { isCalendarDate } from '../dates/calendar-date';
import { decodeBookingCursor } from '../read-api/booking-cursor';
import { fail } from './api-failure';

export const firstValue = z
  .union([z.string(), z.tuple([z.string()], z.string())])
  .transform((value) => (typeof value === 'string' ? value : value[0]));

export const calendarDate = firstValue.pipe(z.string().refine(isCalendarDate)).optional();

const bookingCursor = firstValue
  .transform((text, ctx) => {
    const cursor = decodeBookingCursor(text);
    if (cursor !== 'invalidRequest') return cursor;
    ctx.addIssue({ code: 'custom', input: text });
    return z.NEVER;
  })
  .optional();

export function limit(fallback: number, max: number) {
  return firstValue
    .pipe(z.string().regex(/^[1-9][0-9]{0,3}$/))
    .transform(Number)
    .pipe(z.number().max(max))
    .default(fallback);
}

const maxPage = 10_000;

export const pageNumber = firstValue
  .pipe(z.string().regex(/^[1-9][0-9]{0,4}$/))
  .transform(Number)
  .pipe(z.number().max(maxPage))
  .default(1);

function inOrder({ from, to }: { readonly from?: string | undefined; readonly to?: string | undefined }): boolean {
  return from === undefined || to === undefined || from <= to;
}

export const itemIdParam = z.object({ id: z.guid() });

export const statementParam = z.object({
  id: z.guid(),
  statementId: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/)
    .transform(Number),
});

export const bookingQuery = z
  .object({ from: calendarDate, to: calendarDate, cursor: bookingCursor, limit: limit(100, 500) })
  .refine(inOrder);

export const balanceQuery = z.object({ from: calendarDate, to: calendarDate }).refine(inOrder);

export const runQuery = z.object({ limit: limit(20, 100) });

export const statementListQuery = z.object({ limit: limit(20, 100) });

export function readQuery<S extends ZodType>(schema: S) {
  return validator('query', schema, (result, c) => (result.success ? undefined : fail(c, 'invalidRequest')));
}
