import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { monthOf } from '../dates/calendar-month';
import { recentEntryJson } from '../read-api/read-json';
import { newestFirst } from '../read-api/recent-transactions';
import type { ApiEnv } from './api-env';
import type { AppContext } from './app-context';
import { describedJson, failureResponses } from './openapi-responses';
import { readQuery, recentQuery } from './read-query';
import { recentTransactionsResponse } from './read-schemas';
import { sessionGuard, signedInFailures } from './session-guard';

const queryFailures = [...signedInFailures, 'invalidRequest'] as const;

export function createTransactionRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>().get(
    '/',
    describeRoute({
      summary: 'List the newest booked and pending entries of the accounts you own',
      responses: {
        200: describedJson('Newest entries and the uncategorised count', recentTransactionsResponse),
        ...failureResponses(...queryFailures),
      },
    }),
    signedIn,
    readQuery(recentQuery),
    async (c) => {
      const { limit } = c.req.valid('query');
      const month = monthOf(accountDay(context.clock()));
      const rows = await context.transactionReads.recent(c.var.user.id, { limit, month });
      return c.json(
        { transactions: newestFirst(rows.booked, rows.pending, limit).map(recentEntryJson), uncategorized: rows.uncategorized },
        200,
      );
    },
  );
}
