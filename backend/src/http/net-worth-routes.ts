import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { BankLoginReads } from '../read-api/bank-login-reads';
import { cashBalanceJson, historyJson, overviewJson } from '../read-api/net-worth-json';
import { NetWorthReads } from '../read-api/net-worth-reads';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { cashBalanceQuery, cashBalanceResponse, historyQuery, historyResponse, overviewQuery, overviewResponse } from './net-worth-schemas';
import { describedJson, failureResponses } from './openapi-responses';
import { readQuery } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';

const queryFailures = [...signedInFailures, 'invalidRequest'] as const;

const cashFailures = [...queryFailures, 'notFound'] as const;

function netWorthReads(context: AppContext): NetWorthReads {
  return new NetWorthReads(
    context.netWorthReads,
    context.manualReads,
    new BankLoginReads(context.bankLogins, context.runner, context.clock),
    context.clock,
  );
}

export function createOverviewRoutes(context: AppContext) {
  const reads = netWorthReads(context);
  return new Hono<ApiEnv>().get(
    '/',
    describeRoute({
      summary: 'Show the bank groups with their items, the shared items, the manual groups and the net worth',
      responses: { 200: describedJson('Overview', overviewResponse), ...failureResponses(...queryFailures) },
    }),
    sessionGuard(context),
    readQuery(overviewQuery),
    async (c) => c.json(overviewJson(await reads.overview(c.var.user.id, c.req.valid('query'))), 200),
  );
}

export function createNetWorthRoutes(context: AppContext) {
  const reads = netWorthReads(context);
  return new Hono<ApiEnv>().get(
    '/history',
    describeRoute({
      summary: 'Show the net worth at each month end and today',
      responses: { 200: describedJson('Net worth history', historyResponse), ...failureResponses(...queryFailures) },
    }),
    sessionGuard(context),
    readQuery(historyQuery),
    async (c) => {
      const { months, ...options } = c.req.valid('query');
      const history = await reads.history(c.var.user.id, months, options);
      return history === 'invalidRequest' ? fail(c, history) : c.json(historyJson(history), 200);
    },
  );
}

export function createCashBalanceRoutes(context: AppContext) {
  const reads = netWorthReads(context);
  return new Hono<ApiEnv>().get(
    '/',
    describeRoute({
      summary: 'Show the daily cash balance of the chosen accounts in a month and the month before',
      responses: { 200: describedJson('Daily cash balance', cashBalanceResponse), ...failureResponses(...cashFailures) },
    }),
    sessionGuard(context),
    readQuery(cashBalanceQuery),
    async (c) => {
      const { month, accounts } = c.req.valid('query');
      const cash = await reads.cashBalance(c.var.user.id, month, accounts);
      return typeof cash === 'string' ? fail(c, cash) : c.json(cashBalanceJson(cash), 200);
    },
  );
}
