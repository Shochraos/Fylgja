import { expect, type Page, type Route } from '@playwright/test';
import { todayInBerlin } from '../../src/lib/berlin-day';
import {
  type AdminSettingsResponse,
  type AdminUsersResponse,
  type AuthOptionsResponse,
  type BankLoginsResponse,
  type CategoriesResponse,
  fixtureAdminSettings,
  fixtureCashBalance,
  fixtureCategories,
  fixtureLogin,
  fixtureManualListing,
  fixtureMe,
  fixtureNetWorthHistory,
  fixtureOverview,
  fixturePreferences,
  fixtureTransactions,
  fixtureUser,
  fixtureUsers,
  type ManualListingResponse,
  type NetWorthHistoryResponse,
  type OverviewResponse,
  type SetupResponse,
  type SignedInResponse,
  type TransactionsResponse,
  type ViewOptionsResponse,
} from './fixtures';

// Answers every `/api/**` request of a page from handlers keyed by
// `METHOD /api/path` (`:name` matches one path segment). Tests pass overrides
// for the keys they change. A request without a handler answers 500 and fails
// the running test, so no test reaches the network.

export interface MockRequest {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  /** The query string's values by name; the last one wins for a repeated name. */
  readonly query: Readonly<Record<string, string>>;
  /** Request headers, names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface MockReply {
  readonly status: number;
  readonly json?: unknown;
  /** A non-JSON answer (a photo), sent with `contentType`. */
  readonly body?: Buffer;
  readonly contentType?: string;
}

export type MockHandler = (request: MockRequest) => MockReply | Promise<MockReply>;

export type MockApi = Record<string, MockHandler>;

export interface MockedApi {
  /** Every request other than `GET`/`HEAD`, in order. */
  readonly writes: MockRequest[];
}

const ok = (json: unknown): MockReply => ({ status: 200, json });
const notFound: MockReply = { status: 404, json: { error: 'notFound' } };
const signedIn: SignedInResponse = { user: fixtureUser };

const dashboardOptions: ViewOptionsResponse = {
  options: {
    panelOpen: true,
    trendAccounts: null,
    compareLastMonth: true,
    shadeWeekends: true,
    countInvestments: true,
    subtractCreditCards: true,
    history: '12m',
    sections: { recentTransactions: true },
  },
};

const categoriesOptions: ViewOptionsResponse = { options: { panelOpen: true, groupSmallShares: true, includePending: false } };

const viewOptions: Readonly<Record<string, ViewOptionsResponse>> = { dashboard: dashboardOptions, categories: categoriesOptions };

/**
 * Setup done, registration off, no OIDC, signed in as the fixture admin with one synced login and the manual bank of
 * the fixture overview; the dashboard reads answer the fixture overview and a cash balance for whichever month is asked.
 * Every auth and admin write succeeds.
 */
export const defaultMockApi: MockApi = {
  'GET /api/setup': () => ok({ needed: false } satisfies SetupResponse),
  'GET /api/auth/options': () => ok({ registration: false, oidc: null } satisfies AuthOptionsResponse),
  'GET /api/auth/me': () => ok(fixtureMe),
  'GET /api/bank-logins': () => ok({ logins: [fixtureLogin('synced')] } satisfies BankLoginsResponse),
  'GET /api/manual-accounts': () => ok(fixtureManualListing satisfies ManualListingResponse),
  'GET /api/preferences/views/:page': ({ params }) => {
    const options = params.page === undefined ? undefined : viewOptions[params.page];
    return options === undefined ? notFound : ok(options);
  },
  'PUT /api/preferences/views/:page': ({ params, body }) =>
    params.page !== undefined && params.page in viewOptions ? ok({ options: body }) : notFound,
  'PATCH /api/preferences': ({ body }) => ok({ preferences: { ...fixturePreferences, ...(body as object) } }),
  'GET /api/overview': () => ok(fixtureOverview satisfies OverviewResponse),
  'GET /api/cash-balance': ({ query }) => ok(fixtureCashBalance(query.month ?? todayInBerlin().slice(0, 7))),
  'GET /api/net-worth/history': () => ok(fixtureNetWorthHistory satisfies NetWorthHistoryResponse),
  'GET /api/transactions': () => ok(fixtureTransactions satisfies TransactionsResponse),
  'GET /api/categories': () => ok(fixtureCategories satisfies CategoriesResponse),
  'GET /api/profile/photo': () => notFound,
  'PATCH /api/profile': ({ body }) =>
    ok({
      user: { ...fixtureUser, displayName: String((body as { displayName?: unknown }).displayName).trim() },
    } satisfies SignedInResponse),
  'PUT /api/profile/photo': () => ({ status: 204 }),
  'DELETE /api/profile/photo': () => ({ status: 204 }),
  'POST /api/setup': () => ({ status: 201, json: signedIn }),
  'POST /api/auth/login': () => ok(signedIn),
  'POST /api/auth/register': () => ({ status: 201, json: signedIn }),
  'POST /api/auth/password': () => ({ status: 204 }),
  'POST /api/auth/logout': () => ({ status: 204 }),
  'GET /api/admin/settings': () => ok(fixtureAdminSettings satisfies AdminSettingsResponse),
  'PUT /api/admin/settings': () => ({ status: 204 }),
  'GET /api/admin/users': () => ok({ users: [...fixtureUsers] } satisfies AdminUsersResponse),
  'POST /api/admin/users/:id/admin': () => ({ status: 204 }),
  'POST /api/admin/users/:id/disable': () => ({ status: 204 }),
  'POST /api/admin/users/:id/enable': () => ({ status: 204 }),
  'POST /api/admin/users/:id/password-reset': () => ok({ temporaryPassword: 'tmp-Pa55word-fixture' }),
  'DELETE /api/admin/users/:id': () => ({ status: 204 }),
};

interface CompiledRoute {
  readonly method: string;
  readonly segments: readonly string[];
  readonly handler: MockHandler;
}

function compile(handlers: MockApi): CompiledRoute[] {
  return Object.entries(handlers).map(([key, handler]) => {
    const [method = '', path = ''] = key.split(' ');
    return { method, segments: path.split('/'), handler };
  });
}

function matchRoute(route: CompiledRoute, method: string, segments: readonly string[]): Record<string, string> | undefined {
  if (route.method !== method || route.segments.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, pattern] of route.segments.entries()) {
    const segment = segments[index] ?? '';
    if (pattern.startsWith(':')) params[pattern.slice(1)] = decodeURIComponent(segment);
    else if (pattern !== segment) return undefined;
  }
  return params;
}

function fulfilment(reply: MockReply): Parameters<Route['fulfill']>[0] {
  if (reply.body !== undefined)
    return { status: reply.status, body: reply.body, contentType: reply.contentType ?? 'application/octet-stream' };
  return reply.json === undefined ? { status: reply.status } : { status: reply.status, json: reply.json };
}

function requestBody(route: Route): unknown {
  const text = route.request().postData();
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Installs the API mock on `page`; `overrides` replace or add handlers by key. */
export async function mockApi(page: Page, overrides: Partial<MockApi> = {}): Promise<MockedApi> {
  const merged: MockApi = { ...defaultMockApi };
  for (const [key, handler] of Object.entries(overrides)) if (handler !== undefined) merged[key] = handler;
  const routes = compile(merged);
  const writes: MockRequest[] = [];

  await page.route('**/api/**', async (route) => {
    const method = route.request().method();
    const { pathname, searchParams } = new URL(route.request().url());
    const segments = pathname.split('/');
    for (const candidate of routes) {
      const params = matchRoute(candidate, method, segments);
      if (params === undefined) continue;
      const request: MockRequest = {
        method,
        path: pathname,
        params,
        query: Object.fromEntries(searchParams),
        headers: route.request().headers(),
        body: requestBody(route),
      };
      if (method !== 'GET' && method !== 'HEAD') writes.push(request);
      const reply = await candidate.handler(request);
      await route.fulfill(fulfilment(reply));
      return;
    }
    expect.soft(`${method} ${pathname}`, 'API request without a mock handler').toBe('a mocked request');
    await route.fulfill({ status: 500, json: { error: 'unmocked' } });
  });

  return { writes };
}
