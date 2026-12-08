import { expect, test } from 'bun:test';
import { inspectRoutes } from 'hono/dev';
import { generateSpecs } from 'hono-openapi';
import { createApi } from '../../src/http/api';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';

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
  'PATCH /api/accounts/:id',
  'DELETE /api/accounts/:id',
  'GET /api/depots/:id/statements',
  'GET /api/depots/:id/statements/:statementId',
  'GET /api/depots/:id/latest',
  'PATCH /api/depots/:id',
  'DELETE /api/depots/:id',
  'GET /api/bank-logins',
  'POST /api/bank-logins',
  'GET /api/bank-logins/:id',
  'PATCH /api/bank-logins/:id',
  'PUT /api/bank-logins/:id/credentials',
  'DELETE /api/bank-logins/:id',
  'POST /api/bank-logins/:id/listing',
  'POST /api/bank-logins/:id/sync',
  'POST /api/bank-logins/:id/recover',
  'POST /api/bank-logins/:id/web-sign-in',
  'GET /api/bank-logins/:id/listing',
  'POST /api/bank-logins/:id/accounts',
  'POST /api/bank-logins/:id/depots',
  'GET /api/overview',
  'GET /api/net-worth/history',
  'GET /api/cash-balance',
  'GET /api/categories',
  'POST /api/categories',
  'PUT /api/categories/assignments',
  'PATCH /api/categories/:id',
  'DELETE /api/categories/:id',
  'POST /api/manual-banks',
  'PATCH /api/manual-banks/:id',
  'DELETE /api/manual-banks/:id',
  'PUT /api/manual-banks/:id/balances',
  'GET /api/manual-accounts',
  'POST /api/manual-accounts',
  'PATCH /api/manual-accounts/:id',
  'DELETE /api/manual-accounts/:id',
  'GET /api/manual-accounts/:id/entries',
  'PUT /api/manual-accounts/:id/entries/:day',
  'DELETE /api/manual-accounts/:id/entries/:day',
  'GET /api/spending',
  'GET /api/spending/monthly',
  'GET /api/accounts/:id/shares',
  'POST /api/accounts/:id/shares',
  'PUT /api/accounts/:id/shares/:userId',
  'DELETE /api/accounts/:id/shares/:userId',
  'GET /api/depots/:id/shares',
  'POST /api/depots/:id/shares',
  'PUT /api/depots/:id/shares/:userId',
  'DELETE /api/depots/:id/shares/:userId',
  'GET /api/manual-accounts/:id/shares',
  'POST /api/manual-accounts/:id/shares',
  'PUT /api/manual-accounts/:id/shares/:userId',
  'DELETE /api/manual-accounts/:id/shares/:userId',
  'GET /api/users/lookup',
  'PATCH /api/profile',
  'PUT /api/profile/photo',
  'GET /api/profile/photo',
  'DELETE /api/profile/photo',
  'PATCH /api/preferences',
  'GET /api/preferences/views/:page',
  'PUT /api/preferences/views/:page',
  'DELETE /api/preferences/views/:page',
  'GET /api/export/bookings',
];

const queryParameters: Record<string, readonly string[]> = {
  'GET /api/accounts/:id/bookings': ['from', 'to', 'cursor', 'limit'],
  'GET /api/accounts/:id/balances': ['from', 'to'],
  'GET /api/accounts/:id/runs': ['limit'],
  'GET /api/depots/:id/statements': ['limit'],
  'GET /api/auth/oidc/callback': ['code', 'state'],
  'GET /api/overview': ['investments', 'liabilities'],
  'GET /api/net-worth/history': ['months', 'investments', 'liabilities'],
  'GET /api/cash-balance': ['month', 'accounts'],
  'GET /api/spending': ['from', 'to', 'accounts', 'pending'],
  'GET /api/spending/monthly': ['from', 'to', 'accounts', 'pending'],
  'GET /api/users/lookup': ['username'],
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

test('mounts the health, setup, auth, OIDC, admin, read, bank login and net worth sub-apps under /api', async () => {
  await withOfflineContext((context) => {
    expect([...routeKeys(createApi(context))].sort()).toEqual([...nativeRoutes].sort());
  });
});

test('every method and path has exactly one final handler', async () => {
  await withOfflineContext((context) => {
    const counts = new Map<string, number>();
    for (const route of inspectRoutes(createApi(context)).filter((entry) => entry.method !== 'ALL' && !entry.isMiddleware)) {
      const key = `${route.method} ${route.path}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect([...counts].filter(([, count]) => count !== 1)).toEqual([]);
    expect([...counts.keys()].sort()).toEqual([...nativeRoutes].sort());
  });
});

test('describes every route with a summary and its success and failure responses, or a body-less redirect', async () => {
  const specs = await withOfflineContext((context) => generateSpecs(createApi(context)));
  for (const route of nativeRoutes) {
    const [method = '', path = ''] = route.split(' ');
    const operation = (specs.paths[path.replaceAll(/:(\w+)/g, '{$1}')] as Record<string, Operation> | undefined)?.[method.toLowerCase()];
    expect(`${route} ${typeof operation?.summary}`).toBe(`${route} string`);
    const parameters = (operation?.parameters ?? []).map((parameter) => `${parameter.in} ${parameter.name}`);
    const expected = [
      ...[...path.matchAll(/:(\w+)/g)].map((match) => `path ${match[1]}`),
      ...(queryParameters[route] ?? []).map((name) => `query ${name}`),
    ];
    expect(`${route} ${parameters.join(', ')}`).toBe(`${route} ${expected.join(', ')}`);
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
      if (route === 'GET /api/profile/photo' && status === '200') {
        const binary = { schema: { type: 'string', format: 'binary' } };
        expect(response.content).toEqual({ 'image/png': binary, 'image/jpeg': binary });
        continue;
      }
      if (route === 'GET /api/export/bookings' && status === '200') {
        expect(response.content).toEqual({ 'text/csv': { schema: { type: 'string' } } });
        continue;
      }
      if (status !== '204')
        expect(`${route} ${status} ${response.content?.['application/json']?.schema === undefined}`).toBe(`${route} ${status} false`);
    }
  }
});
