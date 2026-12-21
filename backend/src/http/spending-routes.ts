import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { monthlySpendingJson, spendingJson } from '../read-api/spending-json';
import { SpendingReads } from '../read-api/spending-reads';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { describedJson, failureResponses } from './openapi-responses';
import { readQuery } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { monthlySpendingQuery, monthlySpendingResponse, spendingQuery, spendingResponse } from './spending-schemas';

const queryFailures = [...signedInFailures, 'invalidRequest', 'notFound'] as const;

export function createSpendingRoutes(context: AppContext) {
  const reads = new SpendingReads(context.spendingReads);
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'Show the spending per category and currency of your accounts from one day to another',
        responses: {
          200: describedJson('Spending per category and the uncategorised inflow', spendingResponse),
          ...failureResponses(...queryFailures),
        },
      }),
      signedIn,
      readQuery(spendingQuery),
      async (c) => {
        const { from, to, accounts, pending } = c.req.valid('query');
        const spending = await reads.period(c.var.user.id, { from, to, accounts, pending, today: accountDay(context.clock()) });
        return spending === 'notFound' ? fail(c, spending) : c.json(spendingJson(spending), 200);
      },
    )
    .get(
      '/monthly',
      describeRoute({
        summary: 'Show the spending per category and currency of your accounts for each month of a range',
        responses: { 200: describedJson('Spending per month', monthlySpendingResponse), ...failureResponses(...queryFailures) },
      }),
      signedIn,
      readQuery(monthlySpendingQuery),
      async (c) => {
        const { from, to, accounts, pending } = c.req.valid('query');
        const months = await reads.monthly(c.var.user.id, { from, to, accounts, pending, today: accountDay(context.clock()) });
        return months === 'notFound' ? fail(c, months) : c.json(monthlySpendingJson(months), 200);
      },
    );
}
