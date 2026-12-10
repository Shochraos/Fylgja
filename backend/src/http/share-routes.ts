import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { AccessStore } from '../access/item-access';
import type { ShareKind } from '../access/share-rules';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { ApiReason } from './api-reasons';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { type ItemRole, ownedItem } from './item-role-guards';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { shareJson } from './share-json';
import { shareBody, shareChangeBody, shareParam, shareResponse, sharesResponse } from './share-schemas';
import { writeFailures, writeGuards } from './write-guards';

const nouns: Readonly<Record<ShareKind, string>> = { account: 'account', depot: 'depot', manualAccount: 'manual account' };

const roles: Readonly<Record<ShareKind, (access: AccessStore) => ItemRole>> = {
  account: (access) => (userId, id) => access.accountRole(userId, id),
  depot: (access) => (userId, id) => access.depotRole(userId, id),
  manualAccount: (access) => (userId, id) => access.manualAccountRole(userId, id),
};

const writeBase = [...writeFailures, ...signedInFailures, 'notFound', 'selfAction'] as const;

function accountOnly(kind: ShareKind, ...reasons: readonly ApiReason[]): readonly ApiReason[] {
  return kind === 'account' ? reasons : [];
}

export function createShareRoutes(context: AppContext, kind: ShareKind) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const itemId = notFoundParam(itemIdParam);
  const shareId = notFoundParam(shareParam);
  const owned = ownedItem(roles[kind](context.access));
  const noun = nouns[kind];
  return new Hono<ApiEnv>()
    .get(
      '/:id/shares',
      describeRoute({
        summary: `List everyone with access to a ${noun} you own, by grant time, then username`,
        responses: { 200: describedJson('Shares', sharesResponse), ...failureResponses(...signedInFailures, 'notFound') },
      }),
      signedIn,
      itemId,
      owned,
      async (c) => {
        const listed = await context.shares.list(kind, c.var.user.id, c.req.valid('param').id);
        return listed === 'notFound' ? fail(c, listed) : c.json({ shares: listed.map(shareJson) }, 200);
      },
    )
    .post(
      '/:id/shares',
      describeRoute({
        summary: `Share a ${noun} you own with another user`,
        requestBody: requiredJsonBody,
        responses: {
          201: describedJson('Share granted', shareResponse),
          ...failureResponses(...writeBase, 'userNotFound', 'alreadyShared', 'shareLimitReached', ...accountOnly(kind, 'ibanTracked')),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(shareBody(kind)),
      itemId,
      owned,
      async (c) => {
        const granted = await context.shares.grant(kind, c.var.user.id, c.req.valid('param').id, c.req.valid('json'), context.clock());
        return granted.kind === 'granted' ? c.json(shareJson(granted.share), 201) : fail(c, granted.kind);
      },
    )
    .put(
      '/:id/shares/:userId',
      describeRoute({
        summary: `Change the role of another user on a ${noun} you own`,
        requestBody: requiredJsonBody,
        responses: {
          204: { description: 'Role changed' },
          ...failureResponses(...writeBase, ...accountOnly(kind, 'userNotFound', 'holderAccess', 'ibanTracked')),
        },
      }),
      writes,
      signedIn,
      jsonObject,
      jsonBody(shareChangeBody(kind)),
      shareId,
      owned,
      async (c) => {
        const { id, userId } = c.req.valid('param');
        const changed = await context.shares.change(kind, c.var.user.id, id, userId, c.req.valid('json').role);
        return changed === 'done' ? c.body(null, 204) : fail(c, changed);
      },
    )
    .delete(
      '/:id/shares/:userId',
      describeRoute({
        summary: `Revoke another user's access to a ${noun} you own`,
        description: bodylessWrite,
        responses: { 204: { description: 'Share revoked' }, ...failureResponses(...writeBase, ...accountOnly(kind, 'holderAccess')) },
      }),
      writes,
      signedIn,
      shareId,
      owned,
      async (c) => {
        const { id, userId } = c.req.valid('param');
        const revoked = await context.shares.revoke(kind, c.var.user.id, id, userId);
        return revoked === 'done' ? c.body(null, 204) : fail(c, revoked);
      },
    );
}
