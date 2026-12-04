import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describeRoute, validator } from 'hono-openapi';
import { canRead } from '../access/item-access';
import { statementDetailJson, statementJson } from '../read-api/read-json';
import type { ApiEnv, SignedInEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam, readQuery, statementListQuery, statementParam } from './read-query';
import { statementDetailResponse, statementsResponse } from './read-schemas';
import { sessionGuard } from './session-guard';

const depotFailures = ['signInRequired', 'passwordChangeRequired', 'notFound'] as const;

type ItemParam = { out: { param: { id: string } } };

export function createDepotReadRoutes(context: AppContext) {
  const signedIn = sessionGuard(context);
  const depotId = validator('param', itemIdParam, (result, c) => (result.success ? undefined : fail(c, 'notFound')));
  const statementId = validator('param', statementParam, (result, c) => (result.success ? undefined : fail(c, 'notFound')));
  const readable = createMiddleware<SignedInEnv, string, ItemParam>(async (c, next) => {
    if (!canRead(await context.access.depotRole(c.var.user.id, c.req.valid('param').id))) return fail(c, 'notFound');
    await next();
  });
  return new Hono<ApiEnv>()
    .get(
      '/:id/statements',
      describeRoute({
        summary: 'List the statements of a depot, newest first',
        responses: { 200: describedJson('Statements', statementsResponse), ...failureResponses(...depotFailures, 'invalidRequest') },
      }),
      signedIn,
      depotId,
      readable,
      readQuery(statementListQuery),
      async (c) =>
        c.json(
          { statements: (await context.depotReads.statements(c.req.valid('param').id, c.req.valid('query').limit)).map(statementJson) },
          200,
        ),
    )
    .get(
      '/:id/statements/:statementId',
      describeRoute({
        summary: 'Show one statement of a depot with its holdings',
        responses: { 200: describedJson('Statement with holdings', statementDetailResponse), ...failureResponses(...depotFailures) },
      }),
      signedIn,
      statementId,
      readable,
      async (c) => {
        const { id, statementId: statement } = c.req.valid('param');
        const detail = await context.depotReads.statement(id, statement);
        return detail === undefined ? fail(c, 'notFound') : c.json(statementDetailJson(detail), 200);
      },
    )
    .get(
      '/:id/latest',
      describeRoute({
        summary: 'Show the newest statement of a depot with its holdings, or none',
        responses: { 200: describedJson('Newest statement with holdings', statementDetailResponse), ...failureResponses(...depotFailures) },
      }),
      signedIn,
      depotId,
      readable,
      async (c) => c.json(statementDetailJson(await context.depotReads.latest(c.req.valid('param').id)), 200),
    );
}
