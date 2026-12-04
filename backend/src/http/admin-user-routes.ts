import type { UserRecord } from '../auth/auth-store';
import { type AdminDeps, type AdminFailure, deleteUser, resetPassword, setAdmin, setDisabled } from '../auth/user-administration';
import { failure, jsonResponse, noContent } from './json-response';
import { readJsonBody } from './request-body';
import type { RouteContext, RouteSpec } from './route-spec';

type Handler = (ctx: RouteContext, actor: UserRecord, deps: AdminDeps, targetId: string) => Promise<Response>;

function withActor(handler: Handler): (ctx: RouteContext) => Promise<Response> {
  return (ctx) => {
    if (ctx.user === undefined) return Promise.resolve(failure('signInRequired'));
    const deps = { store: ctx.app.userAdmin, now: ctx.app.clock() };
    return handler(ctx, ctx.user, deps, ctx.params.id ?? '');
  };
}

function outcome(result: 'done' | AdminFailure): Response {
  return result === 'done' ? noContent() : failure(result);
}

async function list({ app }: RouteContext): Promise<Response> {
  return jsonResponse({ users: await app.userAdmin.list() });
}

const promote: Handler = async (ctx, _actor, deps, targetId) => {
  const body = await readJsonBody(ctx.request);
  if (typeof body === 'string') return failure(body);
  return outcome(await setAdmin(deps, targetId, body.admin));
};

const disable: Handler = async (_ctx, actor, deps, targetId) => outcome(await setDisabled(deps, actor, targetId, true));

const enable: Handler = async (_ctx, actor, deps, targetId) => outcome(await setDisabled(deps, actor, targetId, false));

const reset: Handler = async (_ctx, _actor, deps, targetId) => {
  const result = await resetPassword(deps, targetId);
  return typeof result === 'string' ? failure(result) : jsonResponse({ temporaryPassword: result.temporaryPassword });
};

const remove: Handler = async (_ctx, actor, deps, targetId) => outcome(await deleteUser(deps, actor, targetId));

export const adminUserRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/admin/users', access: 'admin', handler: list },
  { method: 'POST', path: '/api/admin/users/:id/admin', access: 'admin', handler: withActor(promote) },
  { method: 'POST', path: '/api/admin/users/:id/disable', access: 'admin', handler: withActor(disable) },
  { method: 'POST', path: '/api/admin/users/:id/enable', access: 'admin', handler: withActor(enable) },
  { method: 'POST', path: '/api/admin/users/:id/password-reset', access: 'admin', handler: withActor(reset) },
  { method: 'DELETE', path: '/api/admin/users/:id', access: 'admin', handler: withActor(remove) },
];
