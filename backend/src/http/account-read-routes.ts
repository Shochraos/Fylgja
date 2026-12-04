import { canRead } from '../access/item-access';
import { decodeBookingCursor, encodeBookingCursor } from '../read-api/booking-cursor';
import { accountJson, balanceJson, bookingJson, depotJson, pendingJson, runJson } from '../read-api/read-json';
import { isUuid } from '../storage/uuid-text';
import { failure, jsonResponse } from './json-response';
import { parseDateRange, parseLimit } from './read-query';
import type { RouteContext, RouteSpec } from './route-spec';

type AccountHandler = (ctx: RouteContext, accountId: string, query: URLSearchParams) => Promise<Response>;

const bookingLimit = { fallback: 100, max: 500 };
const runLimit = { fallback: 20, max: 100 };

async function readableAccount({ app, user, params }: RouteContext): Promise<string | undefined> {
  const id = params.id;
  if (user === undefined || id === undefined || !isUuid(id)) return undefined;
  return canRead(await app.access.accountRole(user.id, id)) ? id : undefined;
}

function forAccount(handler: AccountHandler): (ctx: RouteContext) => Promise<Response> {
  return async (ctx) => {
    const accountId = await readableAccount(ctx);
    if (accountId === undefined) return failure('notFound');
    return handler(ctx, accountId, new URL(ctx.request.url).searchParams);
  };
}

async function list({ app, user }: RouteContext): Promise<Response> {
  if (user === undefined) return failure('signInRequired');
  const accounts = await app.accountReads.list(user.id);
  const depots = await app.depotReads.list(user.id);
  return jsonResponse({ items: [...accounts.map(accountJson), ...depots.map(depotJson)] });
}

const bookings: AccountHandler = async ({ app }, accountId, query) => {
  const range = parseDateRange(query);
  const limit = parseLimit(query.get('limit'), bookingLimit.fallback, bookingLimit.max);
  const cursorText = query.get('cursor');
  const after = cursorText === null ? undefined : decodeBookingCursor(cursorText);
  if (range === 'invalidRequest' || limit === 'invalidRequest' || after === 'invalidRequest') return failure('invalidRequest');
  const page = await app.accountReads.bookings(accountId, { ...range, after, limit });
  return jsonResponse({
    bookings: page.bookings.map(bookingJson),
    nextCursor: page.next === undefined ? null : encodeBookingCursor(page.next),
  });
};

const pending: AccountHandler = async ({ app }, accountId) =>
  jsonResponse({ pending: (await app.accountReads.pending(accountId)).map(pendingJson) });

const balances: AccountHandler = async ({ app }, accountId, query) => {
  const range = parseDateRange(query);
  if (range === 'invalidRequest') return failure('invalidRequest');
  return jsonResponse({ balances: (await app.accountReads.balances(accountId, range)).map(balanceJson) });
};

const runs: AccountHandler = async ({ app }, accountId, query) => {
  const limit = parseLimit(query.get('limit'), runLimit.fallback, runLimit.max);
  if (limit === 'invalidRequest') return failure('invalidRequest');
  return jsonResponse({ runs: (await app.accountReads.runs(accountId, limit)).map(runJson) });
};

export const accountReadRoutes: readonly RouteSpec[] = [
  { method: 'GET', path: '/api/accounts', access: 'session', handler: list },
  { method: 'GET', path: '/api/accounts/:id/bookings', access: 'session', handler: forAccount(bookings) },
  { method: 'GET', path: '/api/accounts/:id/pending', access: 'session', handler: forAccount(pending) },
  { method: 'GET', path: '/api/accounts/:id/balances', access: 'session', handler: forAccount(balances) },
  { method: 'GET', path: '/api/accounts/:id/runs', access: 'session', handler: forAccount(runs) },
];
