import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { deleteUser, resetPassword, setAdmin, setDisabled } from '../auth/user-administration';
import { adminFailures, adminGuard } from './admin-guard';
import { adminFlagBody, adminUsersResponse, temporaryPasswordResponse, userIdParam } from './admin-schemas';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { jsonBody, jsonObject } from './json-body';
import { bodylessWrite, requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const targetFailures = [...writeFailures, 'notFound', ...adminFailures] as const;

export function createAdminUserRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const targetUser = notFoundParam(userIdParam);
  const deps = () => ({ store: context.userAdmin, now: context.clock() });
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'List all users',
        responses: { 200: describedJson('Users', adminUsersResponse), ...failureResponses(...adminFailures) },
      }),
      signedIn,
      adminGuard,
      async (c) => {
        const users = await context.userAdmin.list();
        return c.json({ users: users.map((user) => ({ ...user, createdAt: user.createdAt.toISOString() })) }, 200);
      },
    )
    .post(
      '/:id/admin',
      describeRoute({
        summary: 'Grant or revoke admin rights',
        requestBody: requiredJsonBody,
        responses: { 204: { description: 'Admin rights changed' }, ...failureResponses(...targetFailures, 'lastAdmin') },
      }),
      writes,
      signedIn,
      adminGuard,
      jsonObject,
      jsonBody(adminFlagBody),
      targetUser,
      async (c) => {
        const result = await setAdmin(deps(), c.req.valid('param').id, c.req.valid('json').admin);
        return result === 'done' ? c.body(null, 204) : fail(c, result);
      },
    )
    .post(
      '/:id/disable',
      describeRoute({
        summary: 'Disable a user and end their sessions',
        description: bodylessWrite,
        responses: { 204: { description: 'User disabled' }, ...failureResponses(...targetFailures, 'lastAdmin', 'selfAction') },
      }),
      writes,
      signedIn,
      adminGuard,
      targetUser,
      async (c) => {
        const result = await setDisabled(deps(), c.var.user, c.req.valid('param').id, true);
        return result === 'done' ? c.body(null, 204) : fail(c, result);
      },
    )
    .post(
      '/:id/enable',
      describeRoute({
        summary: 'Enable a disabled user',
        description: bodylessWrite,
        responses: { 204: { description: 'User enabled' }, ...failureResponses(...targetFailures) },
      }),
      writes,
      signedIn,
      adminGuard,
      targetUser,
      async (c) => {
        const result = await setDisabled(deps(), c.var.user, c.req.valid('param').id, false);
        return result === 'done' ? c.body(null, 204) : fail(c, result);
      },
    )
    .post(
      '/:id/password-reset',
      describeRoute({
        summary: 'Reset a password to a temporary one that must be changed',
        description: bodylessWrite,
        responses: {
          200: describedJson('Temporary password, shown once', temporaryPasswordResponse),
          ...failureResponses(...targetFailures),
        },
      }),
      writes,
      signedIn,
      adminGuard,
      targetUser,
      async (c) => {
        const result = await resetPassword(deps(), c.req.valid('param').id);
        return typeof result === 'string' ? fail(c, result) : c.json({ temporaryPassword: result.temporaryPassword }, 200);
      },
    )
    .delete(
      '/:id',
      describeRoute({
        summary: 'Delete a user with their bank logins and data',
        description: bodylessWrite,
        responses: {
          204: { description: 'User deleted' },
          ...failureResponses(...targetFailures, 'lastAdmin', 'selfAction', 'syncRunning'),
        },
      }),
      writes,
      signedIn,
      adminGuard,
      targetUser,
      async (c) => {
        const { id } = c.req.valid('param');
        const logins = await context.bankLogins.heldLoginIds(id);
        const result = await context.runner.exclusiveAll(logins, () => deleteUser(deps(), c.var.user, id));
        if (result === 'runInProgress') return fail(c, 'syncRunning');
        return result === 'done' ? c.body(null, 204) : fail(c, result);
      },
    );
}
