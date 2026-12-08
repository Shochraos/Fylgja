import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { bookingsCsv } from '../exports/bookings-csv';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import { failureResponses } from './openapi-responses';
import { sessionGuard, signedInFailures } from './session-guard';

const csvFile = { schema: { type: 'string' as const } };

function attachment(day: string): string {
  return `attachment; filename="finance-tracker-bookings-${day}.csv"`;
}

export function createExportRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>().get(
    '/bookings',
    describeRoute({
      summary: 'Download your booked bookings with your categories as a CSV file',
      responses: {
        200: { description: 'The CSV file, UTF-8 with a byte order mark', content: { 'text/csv': csvFile } },
        ...failureResponses(...signedInFailures),
      },
    }),
    signedIn,
    async (c) => {
      const rows = await context.bookingExport.rows(c.var.user.id);
      return c.body(bookingsCsv(rows), 200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': attachment(accountDay(context.clock())),
      });
    },
  );
}
