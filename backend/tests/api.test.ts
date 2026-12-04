import { expect, test } from 'bun:test';
import { generateSpecs } from 'hono-openapi';
import { createApi } from '../src/http/api';
import { routeKeys, withOfflineContext } from './fixtures/api-routes';

const nativeRoutes = [
  'GET /api/health',
  'GET /api/setup',
  'POST /api/setup',
  'GET /api/auth/options',
  'POST /api/auth/login',
  'POST /api/auth/register',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'POST /api/auth/password',
  'GET /api/auth/oidc/start',
  'GET /api/auth/oidc/callback',
  'POST /api/auth/oidc/link',
  'DELETE /api/auth/oidc/link',
  'GET /api/admin/users',
  'POST /api/admin/users/:id/admin',
  'POST /api/admin/users/:id/disable',
  'POST /api/admin/users/:id/enable',
  'POST /api/admin/users/:id/password-reset',
  'DELETE /api/admin/users/:id',
  'GET /api/admin/settings',
  'PUT /api/admin/settings',
  'GET /api/accounts',
  'GET /api/accounts/:id/bookings',
  'GET /api/accounts/:id/pending',
  'GET /api/accounts/:id/balances',
  'GET /api/accounts/:id/runs',
  'GET /api/depots/:id/statements',
  'GET /api/depots/:id/statements/:statementId',
  'GET /api/depots/:id/latest',
];

const queryParameters: Record<string, readonly string[]> = {
  'GET /api/accounts/:id/bookings': ['from', 'to', 'cursor', 'limit'],
  'GET /api/accounts/:id/balances': ['from', 'to'],
  'GET /api/accounts/:id/runs': ['limit'],
  'GET /api/depots/:id/statements': ['limit'],
};

const redirectRoutes = ['GET /api/auth/oidc/start', 'GET /api/auth/oidc/callback'];

interface DescribedResponse {
  readonly content?: Record<string, { readonly schema?: unknown }>;
  readonly headers?: Record<string, unknown>;
}

interface Operation {
  readonly summary?: string;
  readonly parameters?: readonly { readonly name?: string; readonly in?: string }[];
  readonly responses?: Record<string, DescribedResponse>;
}

test('mounts the health, setup, auth, OIDC, admin and read sub-apps under /api', async () => {
  await withOfflineContext((context) => {
    expect([...routeKeys(createApi(context))].sort()).toEqual([...nativeRoutes].sort());
  });
});

test('describes every route with a summary and its success and failure responses, or a body-less redirect', async () => {
  const specs = await withOfflineContext((context) => generateSpecs(createApi(context)));
  for (const route of nativeRoutes) {
    const [method = '', path = ''] = route.split(' ');
    const operation = (specs.paths[path.replaceAll(/:(\w+)/g, '{$1}')] as Record<string, Operation> | undefined)?.[method.toLowerCase()];
    expect(`${route} ${typeof operation?.summary}`).toBe(`${route} string`);
    const located = (where: string) =>
      (operation?.parameters ?? []).filter((parameter) => parameter.in === where).map((parameter) => parameter.name);
    expect(`${route} ${located('path').join(' ')}`).toBe(`${route} ${[...path.matchAll(/:(\w+)/g)].map((match) => match[1]).join(' ')}`);
    if (route !== 'GET /api/auth/oidc/callback')
      expect(`${route} ${located('query').join(' ')}`).toBe(`${route} ${(queryParameters[route] ?? []).join(' ')}`);
    const statuses = Object.keys(operation?.responses ?? {});
    if (redirectRoutes.includes(route)) {
      expect(statuses).toEqual(['302']);
      expect(Object.keys(operation?.responses?.['302']?.headers ?? {})).toEqual(['Location']);
      expect(operation?.responses?.['302']?.content).toBeUndefined();
      continue;
    }
    expect(statuses.some((status) => status.startsWith('2'))).toBe(true);
    if (route !== 'GET /api/health' && route !== 'GET /api/setup' && route !== 'GET /api/auth/options') {
      expect(statuses.some((status) => status.startsWith('4'))).toBe(true);
    }
    for (const [status, response] of Object.entries(operation?.responses ?? {})) {
      if (status !== '204')
        expect(`${route} ${status} ${response.content?.['application/json']?.schema === undefined}`).toBe(`${route} ${status} false`);
    }
  }
});
