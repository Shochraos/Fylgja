import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { parseBankName } from '../manual-accounts/manual-input';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { ownedItem } from './item-role-guards';
import { jsonBody, jsonObject } from './json-body';
import { batchInput } from './manual-body';
import { createdManualResponse, manualBankBody, manualBatchBody } from './manual-schemas';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const createFailures = [...writeFailures, ...signedInFailures, 'nameInvalid', 'manualLimitReached'] as const;

const renameFailures = [...writeFailures, ...signedInFailures, 'notFound', 'nameInvalid'] as const;

const removeFailures = [...writeFailures, ...signedInFailures, 'notFound'] as const;

const batchFailures = [...removeFailures, 'dayInvalid', 'amountInvalid', 'manualLimitReached'] as const;

export function createManualBankRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const bankId = notFoundParam(itemIdParam);
  const owned = ownedItem((userId, id) => context.access.manualBankRole(userId, id));
  return new Hono<ApiEnv>()
    .post(
      '/',
      describeRoute({
        summary: 'Add a manual bank',
        requestBody: requiredJsonBody,
        responses: { 201: describedJson('Manual bank added', createdManualResponse), ...failureResponses(...createFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(manualBankBody),
      async (c) => {
        const name = parseBankName(c.req.valid('json').name);
        if ('reason' in name) return fail(c, name.reason);
        const created = await context.manualBanks.create(c.var.user.id, name.name, context.clock());
        return 'reason' in created ? fail(c, created.reason) : c.json({ id: created.id }, 201);
      },
    )
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename one of your manual banks',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Manual bank renamed' }, ...failureResponses(...renameFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(manualBankBody),
      bankId,
      owned,
      async (c) => {
        const name = parseBankName(c.req.valid('json').name);
        if ('reason' in name) return fail(c, name.reason);
        const renamed = await context.manualBanks.rename(c.var.user.id, c.req.valid('param').id, name.name);
        return renamed === 'done' ? c.body(null, 204) : fail(c, renamed);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Delete one of your manual banks with its accounts and their entries',
        description: bodylessWrite,
        responses: { 204: { description: 'Manual bank deleted' }, ...failureResponses(...removeFailures) },
      }),
      writes,
      signedIn,
      bankId,
      owned,
      async (c) => {
        const removed = await context.manualBanks.remove(c.var.user.id, c.req.valid('param').id);
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    )
    .put(
      '/:id/balances',
      describeRoute({
        summary: 'Save the balances of several accounts of one manual bank for one day, all or nothing',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Balances saved' }, ...failureResponses(...batchFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(manualBatchBody),
      bankId,
      owned,
      async (c) => {
        const now = context.clock();
        const batch = batchInput(c.req.valid('json'), accountDay(now));
        if ('reason' in batch) return fail(c, batch.reason);
        const saved = await context.manualEntries.putBatch(c.var.user.id, c.req.valid('param').id, batch.day, batch.entries, now);
        return saved === 'done' ? c.body(null, 204) : fail(c, saved);
      },
    );
}
