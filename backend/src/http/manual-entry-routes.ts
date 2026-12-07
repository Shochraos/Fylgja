import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { accountDay } from '../banking/fints/checks';
import { parseEntryDay } from '../manual-accounts/manual-input';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { ownedItem, readableItem } from './item-role-guards';
import { jsonBody, jsonObject } from './json-body';
import { entryInput } from './manual-body';
import { manualEntryJson } from './manual-json';
import { manualBalanceFailures, manualItemFailures } from './manual-route-failures';
import { manualEntriesResponse, manualEntryBody, manualEntryParam } from './manual-schemas';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeGuards } from './write-guards';

export function createManualEntryRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const accountId = notFoundParam(itemIdParam);
  const entryDay = notFoundParam(manualEntryParam);
  const role = (userId: string, id: string) => context.access.manualAccountRole(userId, id);
  return new Hono<ApiEnv>()
    .get(
      '/:id/entries',
      describeRoute({
        summary: 'List every entry of a manual account, newest first',
        responses: {
          200: describedJson('Manual entries', manualEntriesResponse),
          ...failureResponses(...signedInFailures, 'notFound'),
        },
      }),
      signedIn,
      accountId,
      readableItem(role),
      async (c) => {
        const listed = await context.manualEntries.list(c.var.user.id, c.req.valid('param').id);
        return listed === 'notFound'
          ? fail(c, listed)
          : c.json({ entries: listed.entries.map((entry) => manualEntryJson(listed.kind, entry)) }, 200);
      },
    )
    .put(
      '/:id/entries/:day',
      describeRoute({
        summary: 'Save or replace the balance of one of your manual accounts on one day',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Entry saved' }, ...failureResponses(...manualBalanceFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(manualEntryBody),
      entryDay,
      ownedItem(role),
      async (c) => {
        const now = context.clock();
        const { id, day } = c.req.valid('param');
        const checked = parseEntryDay(day, accountDay(now));
        if ('reason' in checked) return fail(c, checked.reason);
        const parsed = entryInput(c.req.valid('json'), checked.day);
        if ('reason' in parsed) return fail(c, parsed.reason);
        const saved = await context.manualEntries.put(c.var.user.id, id, parsed.entry, now);
        return saved === 'done' ? c.body(null, 204) : fail(c, saved);
      },
    )
    .delete(
      '/:id/entries/:day',
      describeRoute({
        summary: 'Delete the entry of one of your manual accounts on one day',
        description: bodylessWrite,
        responses: { 204: { description: 'Entry deleted' }, ...failureResponses(...manualItemFailures) },
      }),
      writes,
      signedIn,
      entryDay,
      ownedItem(role),
      async (c) => {
        const { id, day } = c.req.valid('param');
        const removed = await context.manualEntries.remove(c.var.user.id, id, day);
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    );
}
