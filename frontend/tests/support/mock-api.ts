import { expect, type Page, type Route } from '@playwright/test';
import { todayInBerlin } from '../../src/lib/berlin-day';
import type { CategorySorting } from '../../src/lib/category-sorting';
import type { ForecastModel } from '../../src/lib/forecast-model';
import type { HistoryImport } from '../../src/lib/history-import';
import type { CategoriesViewOptions, DashboardViewOptions, ForecastViewOptions } from '../../src/lib/view-options';
import {
  type AdminSettingsResponse,
  type AdminUsersResponse,
  type AuthOptionsResponse,
  type BankLoginsResponse,
  type BookedEntry,
  byDayThenName,
  type CategoriesResponse,
  entryDay,
  type ForecastAssumptions,
  fixtureAdminSettings,
  fixtureAssumptions,
  fixtureBookingAccounts,
  fixtureCashBalance,
  fixtureCategories,
  fixtureDepotId,
  fixtureDepotLatest,
  fixtureEntries,
  fixtureForecast,
  fixtureForecastDays,
  fixtureForecastUpcoming,
  fixtureLogin,
  fixtureManualListing,
  fixtureMe,
  fixtureNetWorthHistory,
  fixtureOverview,
  fixturePlannedEvents,
  fixturePreferences,
  fixtureSpendingTotals,
  fixtureTransactions,
  fixtureUncategorizedIncome,
  fixtureUser,
  fixtureUsers,
  type ManualListingResponse,
  type MonthlySpendingResponse,
  type NetWorthHistoryResponse,
  type OverviewResponse,
  type PlannedEventFixture,
  type SetupResponse,
  type SignedInResponse,
  type SpendingResponse,
  type TransactionEntry,
  type TransactionsResponse,
  type ViewOptionsResponse,
} from './fixtures';
import { goalApi } from './goal-api';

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

/** The default layout of each page, as the API serves it beside the options. */
export const fixtureDefaultLayouts: {
  readonly dashboard: NonNullable<DashboardViewOptions['layout']>;
  readonly categories: NonNullable<CategoriesViewOptions['layout']>;
  readonly forecast: NonNullable<ForecastViewOptions['layout']>;
} = {
  dashboard: {
    cards: [
      { id: 'cash-balance', type: 'cashBalance', x: 0, y: 0, w: 10, step: 1 },
      { id: 'net-worth', type: 'netWorth', x: 0, y: 1, w: 4, step: 1 },
      { id: 'banks', type: 'banks', x: 4, y: 1, w: 6, step: 1 },
      { id: 'coming-up', type: 'comingUp', x: 0, y: 2, w: 4, step: 1 },
      { id: 'recent-transactions', type: 'recentTransactions', x: 0, y: 3, w: 10, step: 0 },
    ],
    narrow: ['cash-balance', 'net-worth', 'banks', 'coming-up', 'recent-transactions'],
  },
  categories: {
    cards: [
      { id: 'spending-charts', type: 'spendingCharts', x: 0, y: 0, w: 10, step: 1 },
      { id: 'transactions', type: 'transactions', x: 0, y: 1, w: 10, step: 1 },
    ],
    narrow: ['spending-charts', 'transactions'],
  },
  forecast: {
    cards: [
      { id: 'summary', type: 'summary', x: 0, y: 0, w: 10, step: 1 },
      { id: 'months', type: 'months', x: 0, y: 1, w: 10, step: 1 },
      { id: 'calendar', type: 'calendar', x: 0, y: 2, w: 10, step: 1 },
    ],
    narrow: ['summary', 'months', 'calendar'],
  },
};

type DashboardLayout = NonNullable<DashboardViewOptions['layout']>;

/** The default dashboard layout without the cards of `types`, in `cards` and `narrow` alike. */
export function fixtureDashboardLayoutWithout(...types: DashboardLayout['cards'][number]['type'][]): DashboardLayout {
  const cards = fixtureDefaultLayouts.dashboard.cards.filter((card) => !types.includes(card.type));
  return { cards, narrow: cards.map((card) => card.id) };
}

const dashboardOptions: ViewOptionsResponse = {
  defaultLayout: fixtureDefaultLayouts.dashboard,
  options: {
    panelOpen: true,
    trendAccounts: null,
    showProjection: true,
    showPreviousMonth: false,
    shadeWeekends: true,
    countInvestments: true,
    subtractCreditCards: true,
    history: '12m',
    layout: null,
  },
};

const categoriesOptions: ViewOptionsResponse = {
  options: { panelOpen: true, groupSmallShares: true, includePending: false, layout: null },
  defaultLayout: fixtureDefaultLayouts.categories,
};

const forecastOptions: ViewOptionsResponse = {
  options: { panelOpen: true, horizon: 12, calendarEntries: 'recurring', layout: null },
  defaultLayout: fixtureDefaultLayouts.forecast,
};

const viewOptions: Readonly<Record<string, ViewOptionsResponse>> = {
  dashboard: dashboardOptions,
  categories: categoriesOptions,
  forecast: forecastOptions,
};

/**
 * Setup done, registration off, no OIDC, signed in as the fixture admin with one synced login and the manual bank of
 * the fixture overview; the dashboard reads answer the fixture overview, and a cash balance and a forecast for whichever
 * month is asked.
 * Every auth and admin write succeeds, and an account import stores nothing new. The categories, transactions and
 * spending routes come from a fresh `categoryApi()` per `mockApi` call, the forecast, its assumptions and its planned
 * events from a fresh `forecastApi()`, and the goal routes from a fresh `goalApi()` without goals.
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
  'GET /api/depots/:id/latest': ({ params }) => (params.id === fixtureDepotId ? ok(fixtureDepotLatest) : notFound),
  'GET /api/cash-balance': ({ query }) => ok(fixtureCashBalance(query.month ?? todayInBerlin().slice(0, 7))),
  'GET /api/net-worth/history': () => ok(fixtureNetWorthHistory satisfies NetWorthHistoryResponse),
  'GET /api/forecast/days': ({ query }) => ok(fixtureForecastDays(query.month ?? todayInBerlin().slice(0, 7))),
  'GET /api/forecast/upcoming': () => ok(fixtureForecastUpcoming()),
  'GET /api/forecast/model': () => ok({ enabled: true, running: false, failed: false } satisfies ForecastModel),
  'GET /api/categories/sorting': () =>
    ok({
      enabled: true,
      running: false,
      failed: false,
      ranAt: null,
      model: null,
      payees: 20,
      neededPayees: 20,
      set: 0,
      suggested: 0,
    } satisfies CategorySorting),
  'GET /api/profile/photo': () => notFound,
  'POST /api/accounts/:id/import': () => ok({ added: 0, skipped: 0, from: null, to: null } satisfies HistoryImport),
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

type Category = CategoriesResponse['categories'][number];

const invalidRequest: MockReply = { status: 400, json: { error: 'invalidRequest' } };
const refusal = (error: string): MockReply => ({ status: 400, json: { error } });

const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the name rule refuses control characters.
const controlCharacter = /[\u0000-\u001f\u007f-\u009f]/;
const dayLength = 86_400_000;

const isDay = (value: string | undefined): value is string =>
  value !== undefined && dayPattern.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/** `from` and `to` as the API's 366-day period rule takes them, or `undefined` when they break it. */
function periodOf(from: string | undefined, to: string | undefined): { readonly from: string; readonly to: string } | undefined {
  if (!isDay(from) || !isDay(to) || from > to) return undefined;
  return (Date.parse(to) - Date.parse(from)) / dayLength + 1 <= 366 ? { from, to } : undefined;
}

function lastDayOfMonth(month: string): string {
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()).padStart(2, '0')}`;
}

function monthAfter(month: string): string {
  const [year = 0, monthNumber = 0] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, monthNumber, 1));
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The chosen account IDs (lower case); `undefined` for every owned account; `'invalid'` or `'notFound'` refusals. */
function chosenAccounts(value: string | undefined): readonly string[] | undefined | 'invalid' | 'notFound' {
  if (value === undefined) return undefined;
  const ids = value.toLowerCase().split(',');
  if (ids.length > 20 || ids.some((id) => !guidPattern.test(id))) return 'invalid';
  return ids.every((id) => fixtureBookingAccounts.some((account) => account.id === id)) ? ids : 'notFound';
}

function accountReply(chosen: readonly string[] | undefined | 'invalid' | 'notFound'): MockReply | undefined {
  if (chosen === 'invalid') return invalidRequest;
  if (chosen === 'notFound') return notFound;
  return undefined;
}

/** `newest`: by day (pending on `today`), pending first on a day, pending by account and position, booked by descending ID. */
const newestFirst =
  (today: string) =>
  (a: TransactionEntry, b: TransactionEntry): number => {
    const dayA = entryDay(a, today);
    const dayB = entryDay(b, today);
    if (dayA !== dayB) return dayA > dayB ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === 'pending' ? -1 : 1;
    if (a.kind === 'pending' && b.kind === 'pending')
      return a.account.id === b.account.id ? a.position - b.position : a.account.id < b.account.id ? -1 : 1;
    if (a.kind === 'booked' && b.kind === 'booked') return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
    return 0;
  };

/** No fixture booking is older. */
const firstListedDay = '2026-09-01';

const reservedNames = new Set(['transfer', 'uncategorized']);

export interface CategoryApiOptions {
  /** The day the entries are listed as of; default today in Berlin. Pass the pinned browser day of a test. */
  readonly today?: string;
  /** The categories at the start; default `fixtureCategories`. */
  readonly categories?: readonly Category[];
}

/** Who chose a booking's category; a category without a source does not exist. */
type AssignmentSource = NonNullable<BookedEntry['categorySource']>;

interface Assigned {
  readonly categoryId: string;
  readonly source: AssignmentSource;
}

/** What a sorting run answers, by booking ID. */
export interface SortedBookings {
  readonly set?: Readonly<Record<string, { readonly categoryId: string; readonly source: Exclude<AssignmentSource, 'user'> }>>;
  readonly suggested?: Readonly<Record<string, string>>;
}

export interface CategoryApi {
  /** The categories, assignments, transactions and spending routes, for `mockApi`. */
  readonly handlers: MockApi;
  /** The categories as the next read returns them. */
  categories(): Category[];
  /** The category of every booking that an assignment or a sorting run changed, by booking ID. */
  assignments(): ReadonlyMap<string, string | null>;
  /** The bookings whose automatic category the user replaced or removed. */
  refusals(): ReadonlySet<string>;
  /** Stores what a sorting run answers, as the server does: only on bookings without a category or a refusal, and in place of every earlier suggestion. */
  sort(sorted: SortedBookings): void;
  /** The entries of a range as the next read lists them, with every assignment and deletion applied. */
  entries(range: { readonly from: string; readonly to: string }): TransactionEntry[];
}

/**
 * A stateful stand-in for the category routes and the reads they change: writes change the categories and the
 * bookings' categories that later reads of categories, transactions and spending answer. The transactions route
 * honours every parameter over `fixtureEntries` of the requested period; without a period (the dashboard's call) it
 * answers `fixtureTransactions` with the assignments applied. The spending routes sum the same entries.
 */
export function categoryApi({
  today = todayInBerlin(),
  categories: initial = fixtureCategories.categories,
}: CategoryApiOptions = {}): CategoryApi {
  let categories = initial.map((category) => ({ ...category }));
  const assignments = new Map<string, Assigned | null>();
  const refusals = new Set<string>();
  const suggestions = new Map<string, string>();
  let created = 0;

  const sorted = () =>
    [...categories].sort((a, b) =>
      a.builtIn !== b.builtIn ? (a.builtIn === null ? 1 : -1) : a.name.toLowerCase().localeCompare(b.name.toLowerCase(), 'en'),
    );
  const transferId = () => categories.find(({ builtIn }) => builtIn === 'transfer')?.id ?? '';
  const withState = (entry: TransactionEntry): TransactionEntry => {
    if (entry.kind !== 'booked') return entry;
    const stored = assignments.get(entry.id);
    const initial = entry.categoryId === null ? null : { categoryId: entry.categoryId, source: 'user' as const };
    const assigned = stored === undefined ? initial : stored;
    if (assigned !== null && categories.some(({ id }) => id === assigned.categoryId))
      return { ...entry, categoryId: assigned.categoryId, categorySource: assigned.source, suggestedCategoryId: null };
    // A suggestion stays while the booking has a category, and shows again without one.
    return { ...entry, categoryId: null, categorySource: null, suggestedCategoryId: suggestions.get(entry.id) ?? null };
  };
  const entries = (range: { readonly from: string; readonly to: string }) => fixtureEntries(range, today).map(withState);

  /** The name rule of `parseCategoryName`, and no other category of the user by that name. */
  const nameReason = (value: unknown, self?: string): string | undefined => {
    if (typeof value !== 'string') return 'categoryNameInvalid';
    const name = value.trim();
    const length = [...name].length;
    if (length < 1 || length > 100 || controlCharacter.test(name)) return 'categoryNameInvalid';
    if (reservedNames.has(name.toLowerCase())) return 'categoryNameTaken';
    const taken = categories.some(({ id, name: other }) => id !== self && other.toLowerCase() === name.toLowerCase());
    return taken ? 'categoryNameTaken' : undefined;
  };
  /** `parseHue`: a whole number from 0 to 359, else `colourInvalid`. */
  const hueValid = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 359;
  const objectBody = (body: unknown): Record<string, unknown> =>
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  /** The strict body schemas: a key other than `name` and `hue`, such as 1.0's `colour`, is `invalidRequest`. */
  const unknownKey = (body: Record<string, unknown>) => Object.keys(body).some((key) => key !== 'name' && key !== 'hue');

  const handlers: MockApi = {
    'GET /api/categories': () => ok({ categories: sorted() } satisfies CategoriesResponse),
    'POST /api/categories': ({ body }) => {
      const fields = objectBody(body);
      if (unknownKey(fields)) return invalidRequest;
      const { name, hue } = fields;
      const reason = nameReason(name) ?? (hueValid(hue) ? undefined : 'colourInvalid');
      if (reason !== undefined) return refusal(reason);
      if (categories.filter(({ builtIn }) => builtIn === null).length >= 100) return refusal('categoryLimitReached');
      created += 1;
      const id = `0c000000-0000-4000-8000-${String(created).padStart(12, '0')}`;
      categories.push({ id, name: String(name).trim(), hue: Number(hue), builtIn: null });
      return { status: 201, json: { id } };
    },
    'PATCH /api/categories/:id': ({ params, body }) => {
      const change = objectBody(body);
      if (unknownKey(change) || (change.name === undefined && change.hue === undefined)) return invalidRequest;
      const reason =
        (change.name === undefined ? undefined : nameReason(change.name, params.id)) ??
        (change.hue === undefined || hueValid(change.hue) ? undefined : 'colourInvalid');
      if (reason !== undefined) return refusal(reason);
      const category = categories.find(({ id }) => id === params.id);
      if (category === undefined) return notFound;
      if (category.builtIn !== null) return refusal('categoryBuiltIn');
      categories = categories.map((item) =>
        item.id === category.id
          ? {
              ...item,
              ...(change.name === undefined ? {} : { name: String(change.name).trim() }),
              ...(change.hue === undefined ? {} : { hue: Number(change.hue) }),
            }
          : item,
      );
      return { status: 204 };
    },
    'DELETE /api/categories/:id': ({ params }) => {
      const category = categories.find(({ id }) => id === params.id);
      if (category === undefined) return notFound;
      if (category.builtIn !== null) return refusal('categoryBuiltIn');
      categories = categories.filter(({ id }) => id !== category.id);
      for (const [booking, assigned] of assignments) if (assigned?.categoryId === category.id) assignments.set(booking, null);
      for (const [booking, suggested] of suggestions) if (suggested === category.id) suggestions.delete(booking);
      return { status: 204 };
    },
    'PUT /api/categories/assignments': ({ body }) => {
      const { bookings, categoryId, source, ...unknown } = objectBody(body);
      if (Object.keys(unknown).length > 0) return invalidRequest;
      if (!Array.isArray(bookings) || bookings.length < 1 || bookings.length > 500 || !bookings.every((id) => typeof id === 'string'))
        return invalidRequest;
      if (categoryId !== null && typeof categoryId !== 'string') return invalidRequest;
      if (source !== undefined && (categoryId === null || (source !== 'payee' && source !== 'model'))) return invalidRequest;
      if (categoryId !== null && !categories.some(({ id }) => id === categoryId)) return notFound;
      for (const id of bookings as string[]) {
        const before = assignments.get(id);
        const automatic = before !== undefined && before !== null && before.source !== 'user';
        // With a source this puts an automatic category back; without one it is the user's choice.
        if (source !== undefined) refusals.delete(id);
        else if (automatic && before.categoryId !== categoryId) refusals.add(id);
        assignments.set(id, categoryId === null ? null : { categoryId, source: source ?? 'user' });
      }
      return { status: 204 };
    },
    'GET /api/transactions': ({ query }) => {
      const limit = query.limit ?? '10';
      const page = query.page ?? '1';
      const filter = query.filter ?? 'all';
      const sort = query.sort ?? 'newest';
      const search = query.search?.trim();
      if (!/^[1-9]\d{0,3}$/.test(limit) || Number(limit) > 50 || !/^[1-9]\d{0,4}$/.test(page) || Number(page) > 10_000)
        return invalidRequest;
      if (!['all', 'uncategorized', 'automatic', 'pending'].includes(filter) || !['newest', 'oldest'].includes(sort)) return invalidRequest;
      if (search !== undefined && (search.length < 1 || search.length > 100)) return invalidRequest;
      const chosen = chosenAccounts(query.accounts);
      const refused = accountReply(chosen);
      if (refused !== undefined) return refused;
      if (query.from === undefined && query.to === undefined) {
        // The dashboard's call: its fixed recent list, as the dashboard specs pin it.
        return ok({
          ...fixtureTransactions,
          transactions: fixtureTransactions.transactions.map(withState),
        } satisfies TransactionsResponse);
      }
      const period = periodOf(query.from, query.to);
      if (period === undefined) return invalidRequest;
      const needle = search?.toLowerCase();
      const matching = entries(period).filter(
        (entry) =>
          (chosen === undefined || chosen.includes(entry.account.id)) &&
          (needle === undefined || (entry.description?.toLowerCase().includes(needle) ?? false)),
      );
      const groups = {
        all: matching,
        uncategorized: matching.filter((entry) => entry.kind === 'booked' && entry.categoryId === null),
        automatic: matching.filter((entry) => entry.kind === 'booked' && entry.categorySource !== null && entry.categorySource !== 'user'),
        pending: matching.filter((entry) => entry.kind === 'pending'),
      };
      const counts = {
        all: groups.all.length,
        uncategorized: groups.uncategorized.length,
        automatic: groups.automatic.length,
        pending: groups.pending.length,
      };
      const listed = [...groups[filter as keyof typeof groups]].sort(newestFirst(today));
      if (sort === 'oldest') listed.reverse();
      const size = Number(limit);
      const start = (Number(page) - 1) * size;
      const month = today.slice(0, 7);
      const uncategorized = entries({ from: `${month}-01`, to: lastDayOfMonth(month) }).filter(
        (entry) => entry.kind === 'booked' && entry.categoryId === null,
      ).length;
      return ok({ transactions: listed.slice(start, start + size), uncategorized, counts } satisfies TransactionsResponse);
    },
    'GET /api/spending': ({ query }) => {
      const period = periodOf(query.from, query.to);
      const pending = query.pending ?? 'false';
      if (period === undefined || (pending !== 'true' && pending !== 'false')) return invalidRequest;
      const chosen = chosenAccounts(query.accounts);
      const refused = accountReply(chosen);
      if (refused !== undefined) return refused;
      const counted = entries(period).filter((entry) => chosen === undefined || chosen.includes(entry.account.id));
      return ok({
        totals: fixtureSpendingTotals(counted, { pending: pending === 'true', transferId: transferId() }),
        uncategorizedIncome: fixtureUncategorizedIncome(counted, { pending: pending === 'true' }),
      } satisfies SpendingResponse);
    },
    'GET /api/spending/monthly': ({ query }) => {
      const { from, to } = query;
      const pending = query.pending ?? 'false';
      if (from === undefined || to === undefined || !monthPattern.test(from) || !monthPattern.test(to) || from > to) return invalidRequest;
      if (pending !== 'true' && pending !== 'false') return invalidRequest;
      const chosen = chosenAccounts(query.accounts);
      const refused = accountReply(chosen);
      if (refused !== undefined) return refused;
      const months: string[] = [];
      for (let month = from; month <= to; month = monthAfter(month)) months.push(month);
      if (months.length > 36) return invalidRequest;
      return ok({
        months: months.map((month) => ({
          month,
          totals: fixtureSpendingTotals(
            entries({ from: `${month}-01`, to: lastDayOfMonth(month) }).filter(
              (entry) => chosen === undefined || chosen.includes(entry.account.id),
            ),
            { pending: pending === 'true', transferId: transferId() },
          ),
        })),
      } satisfies MonthlySpendingResponse);
    },
  };

  return {
    handlers,
    categories: sorted,
    assignments: () => new Map([...assignments].map(([booking, assigned]) => [booking, assigned?.categoryId ?? null])),
    refusals: () => new Set(refusals),
    sort: ({ set = {}, suggested = {} }) => {
      const open = new Set(
        entries({ from: firstListedDay, to: today }).flatMap((entry) =>
          entry.kind === 'booked' && entry.categoryId === null && !refusals.has(entry.id) ? [entry.id] : [],
        ),
      );
      suggestions.clear();
      for (const [booking, categoryId] of Object.entries(suggested)) if (open.has(booking)) suggestions.set(booking, categoryId);
      for (const [booking, assigned] of Object.entries(set)) if (open.has(booking)) assignments.set(booking, assigned);
    },
    entries,
  };
}

export interface ForecastApiOptions {
  /** The day the forecast is seen on; default today in Berlin. Pass the pinned browser day of a test. */
  readonly today?: string;
  /** The stored assumptions at the start; default `fixtureAssumptions(today)`. */
  readonly assumptions?: ForecastAssumptions;
  /** The planned events at the start; default `fixturePlannedEvents(today)`. */
  readonly events?: readonly PlannedEventFixture[];
}

export interface ForecastApi {
  /** `GET /api/forecast`, the assumptions and the planned-event routes, for `mockApi`. */
  readonly handlers: MockApi;
  /** The assumptions as the next read returns them. */
  assumptions(): ForecastAssumptions;
  /** The planned events as the next read lists them. */
  events(): PlannedEventFixture[];
}

const earliestEventDay = '1900-01-01';
const maxForecastAmount = 10n ** 12n;
const maxEvents = 200;
const canonicalInteger = /^(0|-?[1-9]\d*)$/;
const canonicalReturn = /^-?(0|[1-9]\d?)(\.\d?[1-9])?$/;
const eventFields = ['name', 'day', 'amountMinor', 'currency', 'repeat'];
const assumptionFields = ['spendingBasis', 'monthlyIncomeMinor', 'investmentReturn', 'cashWarningMinor'];

const objectOf = (body: unknown): Record<string, unknown> | undefined =>
  typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;

/** A canonical amount from `min` to 10^12 minor units; `nonZero` refuses 0. */
function isForecastAmount(value: unknown, min: bigint, nonZero = false): boolean {
  if (typeof value !== 'string' || !canonicalInteger.test(value)) return false;
  const amount = BigInt(value);
  return amount >= min && amount <= maxForecastAmount && (!nonZero || amount !== 0n);
}

function isReturn(value: unknown): boolean {
  if (typeof value !== 'string' || value === '-0' || !canonicalReturn.test(value)) return false;
  const [whole = '0', fraction = ''] = value.replace('-', '').split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')) <= 5000n;
}

/** The reason the API answers for the event fields of `body`, first field first; `undefined` when they are valid. */
function eventReason(body: Record<string, unknown>): string | undefined {
  const { name, day, amountMinor, currency, repeat } = body;
  if (name !== undefined) {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if ([...trimmed].length < 1 || [...trimmed].length > 100 || controlCharacter.test(trimmed)) return 'nameInvalid';
  }
  if (day !== undefined && (typeof day !== 'string' || !isDay(day) || day < earliestEventDay)) return 'dayInvalid';
  if (amountMinor !== undefined && !isForecastAmount(amountMinor, -maxForecastAmount, true)) return 'amountInvalid';
  if (currency !== undefined && (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))) return 'currencyInvalid';
  if (repeat !== undefined && repeat !== 'once' && repeat !== 'yearly') return 'invalidRequest';
  return undefined;
}

/** The reason the API answers for an assumptions body; `undefined` when it is valid. */
function assumptionsReason(body: Record<string, unknown>): string | undefined {
  const keys = Object.keys(body);
  if (keys.some((key) => !assumptionFields.includes(key)) || assumptionFields.some((key) => !(key in body))) return 'invalidRequest';
  if (!['automatic', 'lastMonth', '3m', '12m'].includes(String(body.spendingBasis))) return 'invalidRequest';
  if (body.monthlyIncomeMinor !== null && !isForecastAmount(body.monthlyIncomeMinor, 0n)) return 'amountInvalid';
  if (!isReturn(body.investmentReturn)) return 'invalidRequest';
  if (body.cashWarningMinor !== null && !isForecastAmount(body.cashWarningMinor, 0n)) return 'amountInvalid';
  return undefined;
}

/**
 * A stateful stand-in for the forecast and the routes that change it: assumption and planned-event writes change
 * what the next read of the assumptions, the events and `GET /api/forecast` answers. The forecast answers the
 * requested `months` (default 12) from `fixtureForecast`; it reads the accounts it is given as the default trend
 * accounts. Bodies are checked as the API checks them, with the same reasons.
 */
export function forecastApi({
  today = todayInBerlin(),
  assumptions: initialAssumptions = fixtureAssumptions(today),
  events: initialEvents = fixturePlannedEvents(today),
}: ForecastApiOptions = {}): ForecastApi {
  let assumptions: ForecastAssumptions = { ...initialAssumptions };
  let events: PlannedEventFixture[] = initialEvents.map((event) => ({ ...event }));
  let created = 0;
  const sorted = () => [...events].sort(byDayThenName);

  const handlers: MockApi = {
    'GET /api/forecast': ({ query }) => {
      const months = query.months ?? '12';
      if (!/^[1-9]\d?$/.test(months) || Number(months) > 36) return invalidRequest;
      return ok(fixtureForecast(Number(months), today, { assumptions, events: sorted() }));
    },
    'GET /api/forecast/assumptions': () => ok({ assumptions }),
    'PUT /api/forecast/assumptions': ({ body }) => {
      const fields = objectOf(body);
      if (fields === undefined) return invalidRequest;
      const reason = assumptionsReason(fields);
      if (reason !== undefined) return refusal(reason);
      assumptions = fields as unknown as ForecastAssumptions;
      return ok({ assumptions });
    },
    'GET /api/forecast/events': () => ok({ events: sorted() }),
    'POST /api/forecast/events': ({ body }) => {
      const fields = objectOf(body);
      const keys = fields === undefined ? [] : Object.keys(fields);
      if (fields === undefined || keys.length !== eventFields.length || keys.some((key) => !eventFields.includes(key)))
        return invalidRequest;
      const reason = eventReason(fields);
      if (reason !== undefined) return refusal(reason);
      if (events.length >= maxEvents) return { status: 409, json: { error: 'eventLimitReached' } };
      created += 1;
      const event = {
        ...(fields as unknown as Omit<PlannedEventFixture, 'id'>),
        name: String(fields.name).trim(),
        id: `0e000000-0000-4000-8000-${String(created).padStart(12, '0')}`,
      };
      events.push(event);
      return { status: 201, json: { event } };
    },
    'PATCH /api/forecast/events/:id': ({ params, body }) => {
      const fields = objectOf(body);
      const keys = fields === undefined ? [] : Object.keys(fields);
      if (fields === undefined || keys.length === 0 || keys.some((key) => !eventFields.includes(key))) return invalidRequest;
      const reason = eventReason(fields);
      if (reason !== undefined) return refusal(reason);
      const event = events.find(({ id }) => id === params.id);
      if (event === undefined) return notFound;
      const changed = {
        ...event,
        ...(fields as Partial<PlannedEventFixture>),
        ...(fields.name === undefined ? {} : { name: String(fields.name).trim() }),
        id: event.id,
      };
      events = events.map((item) => (item.id === event.id ? changed : item));
      return ok({ event: changed });
    },
    'DELETE /api/forecast/events/:id': ({ params }) => {
      if (!events.some(({ id }) => id === params.id)) return notFound;
      events = events.filter(({ id }) => id !== params.id);
      return { status: 204 };
    },
  };

  return { handlers, assumptions: () => ({ ...assumptions }), events: sorted };
}

export interface AdminSettingsApi {
  /** `GET` and `PUT /api/admin/settings`, for `mockApi`. */
  readonly handlers: MockApi;
  /** The settings as the next read answers them. */
  settings(): AdminSettingsResponse;
  /** Changes the stored settings the way another admin's save would, without a request of this page. */
  store(change: Partial<AdminSettingsResponse>): void;
}

/**
 * A stateful stand-in for the instance settings: a save changes what the next read answers, as the server does.
 * `answer` decides each save's reply; only a 204 changes the settings.
 */
export function adminSettingsApi(
  initial: Partial<AdminSettingsResponse> = {},
  answer: () => MockReply | Promise<MockReply> = () => ({ status: 204 }),
): AdminSettingsApi {
  let settings: AdminSettingsResponse = { ...fixtureAdminSettings, ...initial };
  const handlers: MockApi = {
    'GET /api/admin/settings': () => ok(settings),
    'PUT /api/admin/settings': async ({ body }) => {
      const reply = await answer();
      if (reply.status !== 204) return reply;
      const change = body as {
        registrationOpen?: boolean;
        productId?: string;
        forecastModel?: boolean;
        oidc?: { issuer: string; clientId: string; label: string; clientSecret?: string } | null;
      };
      const oidc =
        change.oidc === undefined
          ? settings.oidc
          : change.oidc === null
            ? null
            : { issuer: new URL(change.oidc.issuer).href, clientId: change.oidc.clientId, label: change.oidc.label, clientSecretSet: true };
      settings = {
        ...settings,
        ...(change.registrationOpen === undefined ? {} : { registrationOpen: change.registrationOpen }),
        ...(change.productId === undefined ? {} : { productId: change.productId }),
        ...(change.forecastModel === undefined ? {} : { forecastModel: change.forecastModel }),
        oidc,
      };
      return reply;
    },
  };
  return {
    handlers,
    settings: () => ({ ...settings }),
    store: (change) => {
      settings = { ...settings, ...change };
    },
  };
}

interface CompiledRoute {
  readonly method: string;
  readonly segments: readonly string[];
  readonly handler: MockHandler;
}

const parameterCount = ({ segments }: CompiledRoute) => segments.filter((segment) => segment.startsWith(':')).length;

/** The routes with the fixed paths first, so that `/api/categories/sorting` is not taken for `/api/categories/:id`. */
function compile(handlers: MockApi): CompiledRoute[] {
  return Object.entries(handlers)
    .map(([key, handler]) => {
      const [method = '', path = ''] = key.split(' ');
      return { method, segments: path.split('/'), handler };
    })
    .sort((a, b) => parameterCount(a) - parameterCount(b));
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

const isWrite = (method: string) => method !== 'GET' && method !== 'HEAD';

/** Whether the API's write guard takes a request with these headers: every write needs a JSON content type, also one without a body. */
function hasJsonContentType(headers: MockRequest['headers']): boolean {
  return headers['content-type']?.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

/**
 * Installs the API mock on `page`; `overrides` replace or add handlers by key. A write without a JSON content type is
 * refused before its handler, as the API refuses it.
 */
export async function mockApi(page: Page, overrides: Partial<MockApi> = {}): Promise<MockedApi> {
  const merged: MockApi = { ...defaultMockApi, ...categoryApi().handlers, ...forecastApi().handlers, ...goalApi({ goals: [] }).handlers };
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
      if (isWrite(method)) writes.push(request);
      const refused = isWrite(method) && !hasJsonContentType(request.headers);
      const reply = refused ? { status: 400, json: { error: 'invalidRequest' } } : await candidate.handler(request);
      await route.fulfill(fulfilment(reply));
      return;
    }
    expect.soft(`${method} ${pathname}`, 'API request without a mock handler').toBe('a mocked request');
    await route.fulfill({ status: 500, json: { error: 'unmocked' } });
  });

  return { writes };
}
