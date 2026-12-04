import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describeRoute, validator } from 'hono-openapi';
import { canRead } from '../access/item-access';
import { encodeBookingCursor } from '../read-api/booking-cursor';
import { accountJson, balanceJson, bookingJson, depotJson, pendingJson, runJson } from '../read-api/read-json';
import type { ApiEnv, SignedInEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { describedJson, failureResponses } from './openapi-responses';
import { balanceQuery, bookingQuery, itemIdParam, readQuery, runQuery } from './read-query';
import { accountsResponse, balancesResponse, bookingPageResponse, pendingResponse, runsResponse } from './read-schemas';
import { sessionGuard } from './session-guard';

const signedInFailures = ['signInRequired', 'passwordChangeRequired'] as const;

const accountFailures = [...signedInFailures, 'notFound'] as const;

const queryFailures = [...accountFailures, 'invalidRequest'] as const;

type ItemParam = { out: { param: { id: string } } };

export function createAccountReadRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  const accountId = validator('param', itemIdParam, (result, c) => (result.success ? undefined : fail(c, 'notFound')));
  const readable = createMiddleware<SignedInEnv, string, ItemParam>(async (c, next) => {
    if (!canRead(await context.access.accountRole(c.var.user.id, c.req.valid('param').id))) return fail(c, 'notFound');
    await next();
  });
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List the accounts and depots the user can read',
        responses: { 200: describedJson('Accounts and depots', accountsResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => {
        const accounts = await context.accountReads.list(c.var.user.id);
        const depots = await context.depotReads.list(c.var.user.id);
        return c.json({ items: [...accounts.map(accountJson), ...depots.map(depotJson)] }, 200);
      },
    )
    .get(
      '/:id/bookings',
      describeRoute({
        summary: 'Page through the booked bookings of an account, newest first',
        responses: { 200: describedJson('One page of bookings', bookingPageResponse), ...failureResponses(...queryFailures) },
      }),
      signedIn,
      accountId,
      readable,
      readQuery(bookingQuery),
      async (c) => {
        const { from, to, cursor, limit } = c.req.valid('query');
        const page = await context.accountReads.bookings(c.req.valid('param').id, { from, to, after: cursor, limit });
        return c.json(
          { bookings: page.bookings.map(bookingJson), nextCursor: page.next === undefined ? null : encodeBookingCursor(page.next) },
          200,
        );
      },
    )
    .get(
      '/:id/pending',
      describeRoute({
        summary: 'List the current pending entries of an account',
        responses: { 200: describedJson('Pending entries', pendingResponse), ...failureResponses(...accountFailures) },
      }),
      signedIn,
      accountId,
      readable,
      async (c) => c.json({ pending: (await context.accountReads.pending(c.req.valid('param').id)).map(pendingJson) }, 200),
    )
    .get(
      '/:id/balances',
      describeRoute({
        summary: 'List the booked balance snapshots of an account',
        responses: { 200: describedJson('Balance snapshots', balancesResponse), ...failureResponses(...queryFailures) },
      }),
      signedIn,
      accountId,
      readable,
      readQuery(balanceQuery),
      async (c) => {
        const { from, to } = c.req.valid('query');
        return c.json({ balances: (await context.accountReads.balances(c.req.valid('param').id, { from, to })).map(balanceJson) }, 200);
      },
    )
    .get(
      '/:id/runs',
      describeRoute({
        summary: 'List the recent sync runs of an account',
        responses: { 200: describedJson('Sync runs', runsResponse), ...failureResponses(...queryFailures) },
      }),
      signedIn,
      accountId,
      readable,
      readQuery(runQuery),
      async (c) =>
        c.json({ runs: (await context.accountReads.runs(c.req.valid('param').id, c.req.valid('query').limit)).map(runJson) }, 200),
    );
}
