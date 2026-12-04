import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describeRoute } from 'hono-openapi';
import { runSetup } from '../auth/setup';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { newUserBody, setupStateResponse, signedInResponse } from './auth-schemas';
import { jsonBody, jsonObject } from './json-body';
import { describedJson, failureResponses } from './openapi-responses';
import { startSession } from './session-start';
import { userJson } from './user-json';
import { writeGuards } from './write-guards';

export function createSetupRoutes(context: AppContext) {
  const setupOpen = createMiddleware<ApiEnv>(async (c, next) => {
    if (!(await context.setup.isNeeded())) return fail(c, 'setupClosed');
    await next();
  });
  return new Hono<ApiEnv>()
    .get(
      '/',
      describeRoute({
        summary: 'Report whether the first admin still has to be created',
        security: [],
        responses: { 200: describedJson('Setup state', setupStateResponse) },
      }),
      async (c) => c.json({ needed: await context.setup.isNeeded() }, 200),
    )
    .post(
      '/',
      describeRoute({
        summary: 'Create the first admin and sign in',
        security: [],
        responses: {
          201: describedJson('First admin created and signed in', signedInResponse),
          ...failureResponses(
            'invalidRequest',
            'usernameInvalid',
            'passwordInvalid',
            'displayNameInvalid',
            'originRejected',
            'setupClosed',
          ),
        },
      }),
      writeGuards(context.settings.publicUrl),
      setupOpen,
      jsonObject,
      jsonBody(newUserBody),
      async (c) => {
        const body = c.req.valid('json');
        const input = { username: body.username, password: body.password, displayName: body.displayName };
        const result = await runSetup({ setup: context.setup, now: context.clock() }, input);
        if (typeof result === 'string') return fail(c, result);
        await startSession(c, context, result);
        return c.json({ user: userJson(result) }, 201);
      },
    );
}
