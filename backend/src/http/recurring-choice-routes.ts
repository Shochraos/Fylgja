import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { listedPaymentAccount } from '../read-api/listed-payment';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { paymentIdParam, recurringChoiceBody } from './forecast-schemas';
import { notFoundParam } from './item-param';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { failureResponses } from './openapi-responses';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const failures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

export function createRecurringChoiceRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const paymentId = notFoundParam(paymentIdParam);
  return new Hono<ApiEnv>()
    .put(
      '/:id',
      describeRoute({
        summary: 'Confirm or dismiss one of the monthly payments that the forecast lists',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Choice saved' }, ...failureResponses(...failures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(recurringChoiceBody),
      paymentId,
      async (c) => {
        const { id } = c.req.valid('param');
        const userId = c.var.user.id;
        const accountId = await listedPaymentAccount(context.forecastReads, userId, id, accountDay(context.clock()));
        if (accountId === undefined) return fail(c, 'notFound');
        const { choice } = c.req.valid('json');
        const saved = await context.recurringChoices.choose(userId, { paymentId: id, accountId, choice });
        if (saved === 'userMissing') return fail(c, 'signInRequired');
        return saved === 'done' ? c.body(null, 204) : fail(c, saved);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Take back your choice on a monthly payment',
        description: bodylessWrite,
        responses: { 204: { description: 'Choice taken back' }, ...failureResponses(...failures) },
      }),
      writes,
      signedIn,
      paymentId,
      async (c) => {
        const cleared = await context.recurringChoices.clear(c.var.user.id, c.req.valid('param').id);
        return cleared === 'done' ? c.body(null, 204) : fail(c, cleared);
      },
    );
}
