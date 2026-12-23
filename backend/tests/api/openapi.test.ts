import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { apiReasonStatus } from '../../src/http/api-reasons';
import { openApiFileText, openApiFileUrl } from '../../src/http/openapi-file';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { defaultViewOptions } from '../../src/preferences/view-options';
import type { ViewPage } from '../../src/preferences/view-pages';
import { publicRoutes, servedRoutes } from '../fixtures/api-routes';

interface JsonSchema {
  readonly type?: string;
  readonly properties?: Record<string, JsonSchema>;
  readonly additionalProperties?: unknown;
  readonly anyOf?: readonly JsonSchema[];
  readonly items?: JsonSchema;
  readonly format?: string;
  readonly enum?: readonly string[];
  readonly required?: readonly string[];
}

interface JsonContent {
  readonly content?: { readonly 'application/json'?: { readonly schema?: JsonSchema } };
}

interface DescribedResponse {
  readonly description: string;
  readonly content?: Record<string, { readonly schema?: JsonSchema }>;
  readonly headers?: Record<string, unknown>;
}

interface Operation {
  readonly summary?: string;
  readonly description?: string;
  readonly parameters?: readonly { readonly name?: string; readonly in?: string }[];
  readonly requestBody?: { readonly required?: boolean } & JsonContent;
  readonly security?: readonly unknown[];
  readonly responses: Record<string, DescribedResponse>;
}

interface OpenApiFile {
  readonly openapi: string;
  readonly info: { readonly title: string; readonly version: string };
  readonly security: readonly Record<string, readonly string[]>[];
  readonly components: { readonly securitySchemes: Record<string, unknown> };
  readonly paths: Record<string, Record<string, Operation>>;
}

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
  'GET /api/transactions': ['limit', 'from', 'to', 'accounts', 'search', 'filter', 'sort', 'page'],
  'GET /api/users/lookup': ['username'],
  'GET /api/forecast': ['months', 'accounts', 'investments', 'liabilities'],
  'GET /api/forecast/days': ['month', 'accounts'],
  'GET /api/forecast/upcoming': ['limit', 'accounts'],
  'GET /api/goals/:id/bookings': ['limit', 'page'],
};

const runRoutes = ['POST /api/categories/sorting/run', 'POST /api/forecast/model/run', 'POST /api/goals/:id/match'];

const redirectRoutes = ['GET /api/auth/oidc/start', 'GET /api/auth/oidc/callback'];

const committed = readFileSync(openApiFileUrl, 'utf8');
const document = JSON.parse(committed) as OpenApiFile;
const packageVersion = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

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
  expect(document.info.title).toBe('Fylgja API');
  expect(document.info.version).toBe(packageVersion);
});

test('every route needs the session cookie except the R19 public routes', () => {
  expect(document.components.securitySchemes).toEqual({ sessionCookie: { type: 'apiKey', in: 'cookie', name: 'fylgja_session' } });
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

test('every JSON request body is required with its schema and every body-less write states the content type and Origin rule', () => {
  const writes = operations().filter(([route]) => !route.startsWith('GET '));
  expect(writes.length).toBeGreaterThanOrEqual(13);
  const described = writes.map(([route, operation]) =>
    operation.requestBody === undefined
      ? `${route} ${operation.description?.includes('Content-Type: application/json') && operation.description.includes('Origin')}`
      : `${route} required ${operation.requestBody.required}`,
  );
  expect(described).toEqual(
    writes.map(([route, operation]) => (operation.requestBody === undefined ? `${route} true` : `${route} required true`)),
  );
  for (const [route, operation] of writes.filter(([, candidate]) => candidate.requestBody !== undefined)) {
    expect(`${route} ${operation.requestBody?.content?.['application/json']?.schema === undefined}`).toBe(`${route} false`);
  }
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
      'POST /api/auth/oidc/link',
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
      'PATCH /api/categories/sorting',
      'PUT /api/categories/assignments',
      'POST /api/manual-banks',
      'PATCH /api/manual-banks/:id',
      'PUT /api/manual-banks/:id/balances',
      'POST /api/manual-accounts',
      'PATCH /api/manual-accounts/:id',
      'PUT /api/manual-accounts/:id/entries/:day',
      'POST /api/accounts/:id/shares',
      'POST /api/accounts/:id/import',
      'PUT /api/accounts/:id/shares/:userId',
      'POST /api/depots/:id/shares',
      'PUT /api/depots/:id/shares/:userId',
      'POST /api/manual-accounts/:id/shares',
      'PUT /api/manual-accounts/:id/shares/:userId',
      'PATCH /api/profile',
      'PUT /api/profile/photo',
      'PATCH /api/preferences',
      'PUT /api/preferences/views/:page',
      'POST /api/forecast/events',
      'PATCH /api/forecast/events/:id',
      'PUT /api/forecast/assumptions',
      'PUT /api/forecast/recurring/:id',
      'POST /api/goals',
      'PATCH /api/goals/:id',
      'PUT /api/goals/tags',
    ].sort(),
  );
});

function operation(route: string): Operation | undefined {
  return operations().find(([candidate]) => candidate === route)?.[1];
}

function requestSchema(route: string): JsonSchema | undefined {
  return operation(route)?.requestBody?.content?.['application/json']?.schema;
}

function closedKeys(schema: JsonSchema | undefined): string {
  return `${schema?.type} ${schema?.additionalProperties} ${Object.keys(schema?.properties ?? {})
    .sort()
    .join(',')}`;
}

function pageKeys(page: ViewPage): string {
  return `object false ${Object.keys(defaultViewOptions(page)).sort().join(',')}`;
}

test('the preference change body lists the seven preferences and no other key', () => {
  expect(closedKeys(requestSchema('PATCH /api/preferences'))).toBe(`object false ${Object.keys(defaultPreferences).sort().join(',')}`);
});

test('an assignment takes the source of an automatic category, never that of the user', () => {
  const body = requestSchema('PUT /api/categories/assignments');
  expect(closedKeys(body)).toBe('object false bookings,categoryId,source');
  expect(body?.required).toEqual(['bookings', 'categoryId']);
  expect(body?.properties?.source?.enum).toEqual(['payee', 'model']);
});

test('the view options body is the closed dashboard, categories or forecast object, not a free-form object', () => {
  const body = requestSchema('PUT /api/preferences/views/:page');
  expect(body?.additionalProperties).not.toEqual({});
  expect((body?.anyOf ?? []).map(closedKeys)).toEqual([pageKeys('dashboard'), pageKeys('categories'), pageKeys('forecast')]);
  const trendAccounts = body?.anyOf?.[0]?.properties?.trendAccounts;
  expect(trendAccounts?.anyOf?.map((choice) => `${choice.type} ${choice.items?.type ?? ''} ${choice.items?.format ?? ''}`.trim())).toEqual([
    'array string uuid',
    'null',
  ]);
  expect(pageKeys('dashboard')).toContain(',layout,');
  expect(pageKeys('dashboard')).not.toContain('sections');
  const layout = body?.anyOf?.[0]?.properties?.layout?.anyOf?.find((choice) => choice.type === 'object');
  expect(closedKeys(layout)).toBe('object false cards,narrow');
  expect(closedKeys(layout?.properties?.cards?.items)).toBe('object false account,category,depot,h,id,step,type,w,x,y');
  expect(layout?.properties?.cards?.items?.properties?.type?.enum).toEqual([
    'cashBalance',
    'netWorth',
    'banks',
    'comingUp',
    'recentTransactions',
    'account',
    'depot',
    'monthSpending',
    'category',
    'toSort',
    'netWorthForecast',
  ]);
});

function answerSchema(route: string): JsonSchema | undefined {
  return operation(route)?.responses['200']?.content?.['application/json']?.schema;
}

test('the view options read answer lists the fields of each page beside the default layout, and the write answer the options alone', () => {
  const read = answerSchema('GET /api/preferences/views/:page');
  expect(Object.keys(read?.properties ?? {}).sort()).toEqual(['defaultLayout', 'options']);
  expect((read?.properties?.options?.anyOf ?? []).map(closedKeys)).toEqual([
    pageKeys('dashboard'),
    pageKeys('categories'),
    pageKeys('forecast'),
  ]);
  expect(Object.keys(read?.properties?.defaultLayout?.properties ?? {}).sort()).toEqual(['cards', 'narrow']);
  expect(Object.keys(read?.properties?.defaultLayout?.properties?.cards?.items?.properties ?? {}).sort()).toEqual([
    'account',
    'category',
    'depot',
    'h',
    'id',
    'step',
    'type',
    'w',
    'x',
    'y',
  ]);
  const written = answerSchema('PUT /api/preferences/views/:page');
  expect(Object.keys(written?.properties ?? {})).toEqual(['options']);
  expect((written?.properties?.options?.anyOf ?? []).map(closedKeys)).toEqual([
    pageKeys('dashboard'),
    pageKeys('categories'),
    pageKeys('forecast'),
  ]);
});

test('every route has a summary, its path and query parameters, and a success and failure answer, or is a body-less redirect', () => {
  for (const [route, operation] of operations()) {
    const [, path = ''] = route.split(' ');
    expect(`${route} ${typeof operation.summary}`).toBe(`${route} string`);
    const parameters = (operation.parameters ?? []).map((parameter) => `${parameter.in} ${parameter.name}`);
    const expected = [
      ...[...path.matchAll(/:(\w+)/g)].map((match) => `path ${match[1]}`),
      ...(queryParameters[route] ?? []).map((name) => `query ${name}`),
    ];
    expect(`${route} ${parameters.join(', ')}`).toBe(`${route} ${expected.join(', ')}`);
    const statuses = Object.keys(operation.responses);
    if (redirectRoutes.includes(route)) {
      expect(statuses).toEqual(['302']);
      expect(operation.responses['302']?.description).toEqual(expect.any(String));
      expect(operation.responses['302']?.headers).toEqual({ Location: { description: 'Redirect target', schema: { type: 'string' } } });
      expect(operation.responses['302']?.content).toBeUndefined();
      continue;
    }
    expect(statuses.some((status) => status.startsWith('2'))).toBe(true);
    if (route !== 'GET /api/health' && route !== 'GET /api/setup' && route !== 'GET /api/auth/options') {
      expect(statuses.some((status) => status.startsWith('4'))).toBe(true);
    }
    for (const [status, response] of Object.entries(operation.responses)) {
      if (route === 'GET /api/profile/photo' && status === '200') {
        const binary = { schema: { type: 'string', format: 'binary' } };
        expect(response.content).toEqual({ 'image/png': binary, 'image/jpeg': binary });
        continue;
      }
      if (route === 'GET /api/export/bookings' && status === '200') {
        expect(response.content).toEqual({ 'text/csv': { schema: { type: 'string' } } });
        continue;
      }
      if (runRoutes.includes(route) && status === '202') {
        expect(response.content).toBeUndefined();
        continue;
      }
      if (status !== '204')
        expect(`${route} ${status} ${response.content?.['application/json']?.schema === undefined}`).toBe(`${route} ${status} false`);
    }
  }
});

test('every failure answer lists its reasons under their fixed status in a closed error schema', () => {
  const failures = operations().flatMap(([route, operation]) =>
    Object.entries(operation.responses)
      .filter(([status]) => status.startsWith('4') || status.startsWith('5'))
      .map(([status, response]) => [route, status, response] as const),
  );
  expect(failures.length).toBeGreaterThan(operations().length);
  for (const [route, status, response] of failures) {
    const schema = response.content?.['application/json']?.schema;
    const reasons = schema?.properties?.error?.enum ?? [];
    expect(`${route} ${status} ${response.description}`).toBe(`${route} ${status} ${reasons.join(', ')}`);
    expect(`${route} ${status} ${schema?.type} ${schema?.additionalProperties} ${schema?.required}`).toBe(
      `${route} ${status} object false error`,
    );
    for (const reason of reasons)
      expect(`${route} ${reason} ${apiReasonStatus[reason as keyof typeof apiReasonStatus]}`).toBe(`${route} ${reason} ${status}`);
  }
});
