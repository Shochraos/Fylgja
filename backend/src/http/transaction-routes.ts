import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { monthOf } from '../dates/calendar-month';
import { recentEntryJson } from '../read-api/read-json';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { describedJson, failureResponses } from './openapi-responses';
import { readQuery } from './read-query';
import { recentTransactionsResponse } from './read-schemas';
import { sessionGuard, signedInFailures } from './session-guard';
import { transactionQuery } from './transaction-schemas';

const queryFailures = [...signedInFailures, 'invalidRequest', 'notFound'] as const;

export function createTransactionRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>().get(
    '/',
    describeRoute({
      summary: 'List the booked and pending entries of the accounts you own, filtered and paged',
      responses: {
        200: describedJson('One page of entries, the count per filter and the uncategorised count', recentTransactionsResponse),
        ...failureResponses(...queryFailures),
      },
    }),
    signedIn,
    readQuery(transactionQuery),
    async (c) => {
      const { from, to, accounts, search, ...query } = c.req.valid('query');
      const period = from === undefined || to === undefined ? undefined : { from, to };
      const today = accountDay(context.clock());
      const page = await context.transactionReads.page(c.var.user.id, {
        ...query,
        accounts,
        search,
        period,
        today,
        month: monthOf(today),
      });
      if (page === 'notFound') return fail(c, page);
      return c.json({ transactions: page.entries.map(recentEntryJson), uncategorized: page.uncategorized, counts: page.counts }, 200);
    },
  );
}
