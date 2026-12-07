import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { openApiFileText, openApiFileUrl } from '../src/http/openapi-file';
import { publicRoutes, servedRoutes } from './fixtures/api-routes';

interface Operation {
  readonly description?: string;
  readonly requestBody?: { readonly required?: boolean };
  readonly security?: readonly unknown[];
  readonly responses: Record<string, { readonly description: string }>;
}

interface OpenApiFile {
  readonly openapi: string;
  readonly info: { readonly title: string; readonly version: string };
  readonly security: readonly Record<string, readonly string[]>[];
  readonly components: { readonly securitySchemes: Record<string, unknown> };
  readonly paths: Record<string, Record<string, Operation>>;
}

const committed = readFileSync(openApiFileUrl, 'utf8');
const document = JSON.parse(committed) as OpenApiFile;
const packageVersion = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

function operations(): readonly (readonly [string, Operation])[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.entries(item).map(
      ([method, operation]) => [`${method.toUpperCase()} ${path.replaceAll(/\{(\w+)\}/g, ':$1')}`, operation] as const,
    ),
  );
}

test('the committed OpenAPI file equals a fresh generation, which is stable', async () => {
  const fresh = await openApiFileText();
  expect(await openApiFileText()).toBe(fresh);
  expect(committed).toBe(fresh);
});

test('the file describes exactly the routes the server serves', async () => {
  expect(
    operations()
      .map(([route]) => route)
      .sort(),
  ).toEqual([...(await servedRoutes())].sort());
});

test('the file names the API and its version from package.json', () => {
  expect(document.openapi).toBe('3.1.0');
  expect(document.info.title).toBe('Finance Tracker API');
  expect(document.info.version).toBe(packageVersion);
});

test('every route needs the session cookie except the R19 public routes', () => {
  expect(document.components.securitySchemes).toEqual({ sessionCookie: { type: 'apiKey', in: 'cookie', name: 'ft_session' } });
  expect(document.security).toEqual([{ sessionCookie: [] }]);
  const open = operations().filter(([, operation]) => operation.security !== undefined);
  expect(open.map(([, operation]) => operation.security)).toEqual(open.map(() => []));
  expect(open.map(([route]) => route).sort()).toEqual([...publicRoutes].sort());
});

test('no route carries the generic validation error response', () => {
  for (const [route, operation] of operations()) {
    for (const [status, response] of Object.entries(operation.responses))
      expect(`${route} ${status} ${response.description}`).not.toContain('Validation Error');
  }
  const paramOnly = ['GET /api/accounts/:id/pending', 'GET /api/depots/:id/latest', 'GET /api/depots/:id/statements/:statementId'];
  for (const [route, operation] of operations().filter(([candidate]) => paramOnly.includes(candidate)))
    expect(`${route} ${Object.keys(operation.responses).join(' ')}`).toBe(`${route} 200 401 403 404`);
});

test('every JSON request body is required and every body-less write states the content type rule', () => {
  const writes = operations().filter(([route]) => !route.startsWith('GET '));
  expect(writes.length).toBeGreaterThanOrEqual(13);
  const described = writes.map(([route, operation]) =>
    operation.requestBody === undefined
      ? `${route} ${operation.description?.includes('Content-Type: application/json')}`
      : `${route} required ${operation.requestBody.required}`,
  );
  expect(described).toEqual(
    writes.map(([route, operation]) => (operation.requestBody === undefined ? `${route} true` : `${route} required true`)),
  );
  expect(
    writes
      .filter(([, operation]) => operation.requestBody !== undefined)
      .map(([route]) => route)
      .sort(),
  ).toEqual(
    [
      'POST /api/setup',
      'POST /api/auth/login',
      'POST /api/auth/register',
      'POST /api/auth/password',
      'POST /api/admin/users/:id/admin',
      'PUT /api/admin/settings',
      'POST /api/bank-logins',
      'PATCH /api/bank-logins/:id',
      'PUT /api/bank-logins/:id/credentials',
      'POST /api/bank-logins/:id/accounts',
      'POST /api/bank-logins/:id/depots',
      'PATCH /api/accounts/:id',
      'PATCH /api/depots/:id',
      'POST /api/categories',
      'PATCH /api/categories/:id',
      'PUT /api/categories/assignments',
      'POST /api/manual-banks',
      'PATCH /api/manual-banks/:id',
      'PUT /api/manual-banks/:id/balances',
      'POST /api/manual-accounts',
      'PATCH /api/manual-accounts/:id',
      'PUT /api/manual-accounts/:id/entries/:day',
      'POST /api/accounts/:id/shares',
      'PUT /api/accounts/:id/shares/:userId',
      'POST /api/depots/:id/shares',
      'PUT /api/depots/:id/shares/:userId',
      'POST /api/manual-accounts/:id/shares',
      'PUT /api/manual-accounts/:id/shares/:userId',
      'PATCH /api/profile',
      'PUT /api/profile/photo',
      'PATCH /api/preferences',
      'PUT /api/preferences/views/:page',
    ].sort(),
  );
});
