import { runSetup } from '../auth/setup';
import { failure, jsonResponse } from './json-response';
import { readJsonBody } from './request-body';
import type { RouteContext, RouteSpec } from './route-spec';
import { startSession } from './session-start';

async function setupState({ app }: RouteContext): Promise<Response> {
  return jsonResponse({ needed: await app.setup.isNeeded() });
}

async function createFirstAdmin({ app, request }: RouteContext): Promise<Response> {
  if (!(await app.setup.isNeeded())) return failure('setupClosed');
  const body = await readJsonBody(request);
  if (typeof body === 'string') return failure(body);
  const input = { username: body.username, password: body.password, displayName: body.displayName };
  const result = await runSetup({ setup: app.setup, now: app.clock() }, input);
  return typeof result === 'string' ? failure(result) : startSession(app, result, 201);
}

export const setupRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/setup', access: 'public', handler: setupState },
  { method: 'POST', path: '/api/setup', access: 'public', handler: createFirstAdmin },
];
