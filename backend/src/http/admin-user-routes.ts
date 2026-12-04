import { Hono } from 'hono';
import { describeRoute, validator } from 'hono-openapi';
import { deleteUser, resetPassword, setAdmin, setDisabled } from '../auth/user-administration';
import { adminGuard } from './admin-guard';
import { adminFlagBody, adminUsersResponse, temporaryPasswordResponse, userIdParam } from './admin-schemas';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { jsonBody, jsonObject } from './json-body';
import { describedJson, failureResponses } from './openapi-responses';
import { sessionGuard } from './session-guard';
import { writeGuards } from './write-guards';

const adminFailures = ['signInRequired', 'passwordChangeRequired', 'adminRequired'] as const;

const writeFailures = ['invalidRequest', 'originRejected', 'notFound', ...adminFailures] as const;

export function createAdminUserRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl);
  const signedIn = sessionGuard(context);
  const targetUser = validator('param', userIdParam, (result, c) => (result.success ? undefined : fail(c, 'notFound')));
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
        responses: { 204: { description: 'Admin rights changed' }, ...failureResponses(...writeFailures, 'lastAdmin') },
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
        responses: { 204: { description: 'User disabled' }, ...failureResponses(...writeFailures, 'lastAdmin', 'selfAction') },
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
        responses: { 204: { description: 'User enabled' }, ...failureResponses(...writeFailures) },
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
        responses: {
          200: describedJson('Temporary password, shown once', temporaryPasswordResponse),
          ...failureResponses(...writeFailures),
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
        responses: {
          204: { description: 'User deleted' },
          ...failureResponses(...writeFailures, 'lastAdmin', 'selfAction', 'syncRunning'),
        },
      }),
      writes,
      signedIn,
      adminGuard,
      targetUser,
      async (c) => {
        const result = await deleteUser(deps(), c.var.user, c.req.valid('param').id);
        return result === 'done' ? c.body(null, 204) : fail(c, result);
      },
    );
}
