import { canRead } from '../access/item-access';
import { statementDetailJson, statementJson } from '../read-api/read-json';
import { isUuid } from '../storage/uuid-text';
import { failure, jsonResponse } from './json-response';
import { parseLimit, parseStatementId } from './read-query';
import type { RouteContext, RouteSpec } from './route-spec';

type DepotHandler = (ctx: RouteContext, depotId: string) => Promise<Response>;

const statementLimit = { fallback: 20, max: 100 };

async function readableDepot({ app, user, params }: RouteContext): Promise<string | undefined> {
  const id = params.id;
  if (user === undefined || id === undefined || !isUuid(id)) return undefined;
  return canRead(await app.access.depotRole(user.id, id)) ? id : undefined;
}

function forDepot(handler: DepotHandler): (ctx: RouteContext) => Promise<Response> {
  return async (ctx) => {
    const depotId = await readableDepot(ctx);
    return depotId === undefined ? failure('notFound') : handler(ctx, depotId);
  };
}

const statements: DepotHandler = async ({ app, request }, depotId) => {
  const limit = parseLimit(new URL(request.url).searchParams.get('limit'), statementLimit.fallback, statementLimit.max);
  if (limit === 'invalidRequest') return failure('invalidRequest');
  return jsonResponse({ statements: (await app.depotReads.statements(depotId, limit)).map(statementJson) });
};

const statement: DepotHandler = async ({ app, params }, depotId) => {
  const statementId = parseStatementId(params.statementId);
  const detail = statementId === undefined ? undefined : await app.depotReads.statement(depotId, statementId);
  return detail === undefined ? failure('notFound') : jsonResponse(statementDetailJson(detail));
};

const latest: DepotHandler = async ({ app }, depotId) => jsonResponse(statementDetailJson(await app.depotReads.latest(depotId)));

export const depotReadRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/depots/:id/statements', access: 'session', handler: forDepot(statements) },
  { method: 'GET', path: '/api/depots/:id/statements/:statementId', access: 'session', handler: forDepot(statement) },
  { method: 'GET', path: '/api/depots/:id/latest', access: 'session', handler: forDepot(latest) },
];
