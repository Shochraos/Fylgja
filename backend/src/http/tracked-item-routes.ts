import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { PostgresTrackedItemEdits } from '../storage/postgres-tracked-item-edits';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { ownedItem } from './item-role-guards';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { accountChangeBody, changedName, chosenKind, depotChangeBody } from './tracked-item-schemas';
import { writeFailures, writeGuards } from './write-guards';

const changeFailures = [...writeFailures, ...signedInFailures, 'notFound', 'displayNameInvalid'] as const;

const removeFailures = [...writeFailures, ...signedInFailures, 'notFound', 'runInProgress', 'syncRunning'] as const;

export function createTrackedAccountRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const accountId = notFoundParam(itemIdParam);
  const owned = ownedItem((userId, id) => context.access.accountRole(userId, id));
  const items = new PostgresTrackedItemEdits(context.db);
  return new Hono<ApiEnv>()
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename an account you own or set its kind',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Account changed' }, ...failureResponses(...changeFailures, 'kindInvalid') },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(accountChangeBody),
      accountId,
      owned,
      async (c) => {
        const body = c.req.valid('json');
        const displayName = changedName(body.displayName);
        if (displayName === 'displayNameInvalid') return fail(c, displayName);
        const kind = chosenKind(body.kind);
        if (kind === 'kindInvalid') return fail(c, kind);
        const change = { ...(displayName === undefined ? {} : { displayName }), ...(kind === undefined ? {} : { kind }) };
        const updated = await items.updateAccount(c.req.valid('param').id, change);
        return updated === 'done' ? c.body(null, 204) : fail(c, updated);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Remove an account you own for yourself; the last owner deletes it with its history',
        description: bodylessWrite,
        responses: { 204: { description: 'Account removed' }, ...failureResponses(...removeFailures) },
      }),
      writes,
      signedIn,
      accountId,
      owned,
      async (c) => {
        const { id } = c.req.valid('param');
        const userId = c.var.user.id;
        const loginId = await items.accountLogin(id);
        const remove = () => items.removeAccount(userId, id);
        const removed = loginId === undefined ? await remove() : await context.runner.exclusive(loginId, remove);
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    );
}

export function createTrackedDepotRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const depotId = notFoundParam(itemIdParam);
  const owned = ownedItem((userId, id) => context.access.depotRole(userId, id));
  const items = new PostgresTrackedItemEdits(context.db);
  return new Hono<ApiEnv>()
    .patch(
      '/:id',
      describeRoute({
        summary: 'Rename a depot you own',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Depot changed' }, ...failureResponses(...changeFailures) },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(depotChangeBody),
      depotId,
      owned,
      async (c) => {
        const displayName = changedName(c.req.valid('json').displayName);
        if (displayName === 'displayNameInvalid') return fail(c, displayName);
        const updated = await items.updateDepot(c.req.valid('param').id, displayName === undefined ? {} : { displayName });
        return updated === 'done' ? c.body(null, 204) : fail(c, updated);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Stop tracking a depot you own and delete its snapshots',
        description: bodylessWrite,
        responses: { 204: { description: 'Depot deleted' }, ...failureResponses(...removeFailures) },
      }),
      writes,
      signedIn,
      depotId,
      owned,
      async (c) => {
        const { id } = c.req.valid('param');
        const loginId = await items.depotLogin(id);
        if (loginId === undefined) return fail(c, 'notFound');
        const removed = await context.runner.exclusive(loginId, () => items.removeDepot(id));
        return removed === 'done' ? c.body(null, 204) : fail(c, removed);
      },
    );
}
