import { runSetup } from '../auth/setup';
import { signedInResponse } from './auth-routes';
import { failure, jsonResponse } from './json-response';
import { readJsonBody } from './request-body';
import type { RouteContext, RouteSpec } from './route-spec';

async function setupState({ app }: RouteContext): Promise<Response> {
  return jsonResponse({ needed: await app.setupNeeded() });
}

async function createFirstAdmin({ app, request }: RouteContext): Promise<Response> {
  const body = await readJsonBody(request);
  if (typeof body === 'string') return failure(body);
  const input = { username: body.username, password: body.password, displayName: body.displayName };
  const result = await runSetup({ setup: app.setup, now: app.clock() }, input);
  return typeof result === 'string' ? failure(result) : signedInResponse(app, result, 201);
}

export const setupRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/setup', access: 'public', handler: setupState },
  { method: 'POST', path: '/api/setup', access: 'public', handler: createFirstAdmin },
];
