import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describeRoute } from 'hono-openapi';
import { runSetup } from '../auth/setup';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { newUserBody, signedInResponse } from './auth-schemas';
import { hashingGuard } from './hashing-guard';
import { jsonBody, jsonObject } from './json-body';
import { requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { startNewUserSession } from './session-start';
import { setupStateResponse } from './setup-schemas';
import { userJson } from './user-json';
import { writeFailures, writeGuards } from './write-guards';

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
        requestBody: requiredJsonBody,
        security: [],
        responses: {
          201: describedJson('First admin created and signed in', signedInResponse),
          ...failureResponses(
            ...writeFailures,
            'usernameInvalid',
            'passwordInvalid',
            'displayNameInvalid',
            'setupClosed',
            'tooManyAttempts',
          ),
        },
      }),
      writeGuards(context.settings.publicUrl),
      setupOpen,
      jsonObject,
      jsonBody(newUserBody),
      hashingGuard(context.hashing),
      async (c) => {
        const body = c.req.valid('json');
        const input = { username: body.username, password: body.password, displayName: body.displayName };
        const result = await runSetup({ setup: context.setup, now: context.clock() }, input);
        if (typeof result === 'string') return fail(c, result);
        await startNewUserSession(c, context, result);
        return c.json({ user: userJson(result) }, 201);
      },
    );
}
