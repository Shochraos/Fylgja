import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { describedJson, failureResponses } from './openapi-responses';
import { readQuery } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { lookupQuery, lookupResponse } from './user-lookup-schemas';

export function createUserLookupRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  return new Hono<ApiEnv>().get(
    '/lookup',
    describeRoute({
      summary: 'Find an enabled user by exact username, regardless of case, to confirm whom you share with',
      responses: {
        200: describedJson('User found', lookupResponse),
        ...failureResponses(...signedInFailures, 'invalidRequest', 'userNotFound'),
      },
    }),
    signedIn,
    readQuery(lookupQuery),
    async (c) => {
      const found = await context.userLookup.enabledByUsername(c.req.valid('query').username);
      return found === undefined ? fail(c, 'userNotFound') : c.json({ username: found.username, displayName: found.displayName }, 200);
    },
  );
}
