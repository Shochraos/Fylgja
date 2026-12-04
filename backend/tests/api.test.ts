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
  'GET /api/admin/users',
  'POST /api/admin/users/:id/admin',
  'POST /api/admin/users/:id/disable',
  'POST /api/admin/users/:id/enable',
  'POST /api/admin/users/:id/password-reset',
  'DELETE /api/admin/users/:id',
  'GET /api/admin/settings',
  'PUT /api/admin/settings',
];

interface Operation {
  readonly summary?: string;
  readonly parameters?: readonly { readonly name?: string; readonly in?: string }[];
  readonly responses?: Record<string, { readonly content?: Record<string, { readonly schema?: unknown }> }>;
}

test('mounts the health, setup, auth and admin sub-apps under /api', async () => {
  await withOfflineContext((context) => {
    expect([...routeKeys(createApi(context))].sort()).toEqual([...nativeRoutes].sort());
  });
});

test('describes every route with a summary, a success response and failure responses', async () => {
  const specs = await withOfflineContext((context) => generateSpecs(createApi(context)));
  for (const route of nativeRoutes) {
    const [method = '', path = ''] = route.split(' ');
    const operation = (specs.paths[path.replaceAll(/:(\w+)/g, '{$1}')] as Record<string, Operation> | undefined)?.[method.toLowerCase()];
    expect(`${route} ${typeof operation?.summary}`).toBe(`${route} string`);
    if (path.includes(':id')) expect(operation?.parameters?.map((parameter) => `${parameter.in} ${parameter.name}`)).toEqual(['path id']);
    const statuses = Object.keys(operation?.responses ?? {});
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
