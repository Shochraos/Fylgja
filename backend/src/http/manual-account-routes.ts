import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { ownedItem } from './item-role-guards';
import { jsonBody, jsonObject } from './json-body';
import { accountChangeInput, newAccountInput } from './manual-body';
import { manualListingJson } from './manual-json';
import { manualItemFailures } from './manual-route-failures';
import { createdManualResponse, manualAccountBody, manualAccountChangeBody, manualListingResponse } from './manual-schemas';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const createFailures = [
  ...writeFailures,
  ...signedInFailures,
  'notFound',
  'displayNameInvalid',
  'kindInvalid',
  'currencyInvalid',
  'manualLimitReached',
] as const;

const changeFailures = [...manualItemFailures, 'displayNameInvalid', 'kindInvalid'] as const;

export function createManualAccountRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const accountId = notFoundParam(itemIdParam);
  const owned = ownedItem((userId, id) => context.access.manualAccountRole(userId, id));
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List your manual banks and manual accounts with their newest entries, in creation order',
        responses: { 200: describedJson('Manual banks and accounts', manualListingResponse), ...failureResponses(...signedInFailures) },
      }),
      signedIn,
      async (c) => c.json(manualListingJson(await context.manualAccounts.list(c.var.user.id)), 200),
    )
    .post(
      '/',
      describeRoute({
        summary: 'Add a manual account under one of your manual banks or under none',
        requestBody: requiredJsonBody,
        responses: { 201: describedJson('Manual account added', createdManualResponse), ...failureResponses(...createFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(manualAccountBody),
      async (c) => {
        const parsed = newAccountInput(c.req.valid('json'));
        if ('reason' in parsed) return fail(c, parsed.reason);
        const created = await context.manualAccounts.create(c.var.user.id, parsed.input, context.clock());
        return 'reason' in created ? fail(c, created.reason) : c.json({ id: created.id }, 201);
      },
    )
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename one of your manual accounts or set its kind',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Manual account changed' }, ...failureResponses(...changeFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(manualAccountChangeBody),
      accountId,
      owned,
      async (c) => {
        const parsed = accountChangeInput(c.req.valid('json'));
        if ('reason' in parsed) return fail(c, parsed.reason);
        const changed = await context.manualAccounts.change(c.var.user.id, c.req.valid('param').id, parsed.change);
        return changed === 'done' ? c.body(null, 204) : fail(c, changed);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Delete one of your manual accounts with its entries',
        description: bodylessWrite,
        responses: { 204: { description: 'Manual account deleted' }, ...failureResponses(...manualItemFailures) },
      }),
      writes,
      signedIn,
      accountId,
      owned,
      async (c) => {
        const removed = await context.manualAccounts.remove(c.var.user.id, c.req.valid('param').id);
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    );
}
