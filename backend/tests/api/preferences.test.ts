import { describe, expect, test } from 'bun:test';
import { servedRoutes } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart } from '../fixtures/api-server';
import { seedUser } from '../fixtures/auth-users';
import { grantViewer, type Reader, seedAccount, seedDepot, seedReader, signedIn } from '../fixtures/read-api-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const unknownId = '00000000-0000-4000-8000-0000000000aa';
const later = new Date('2026-12-04T11:00:00.000Z');

const defaults = {
  locale: 'en-DE',
  weekStart: 'monday',
  theme: 'system',
  colourScheme: 'mono',
  startPage: 'dashboard',
  hideAmounts: false,
  compactTables: false,
};

const allowed: [string, readonly unknown[]][] = [
  ['locale', ['en-DE', 'en-GB', 'en-US', 'de-DE']],
  ['weekStart', ['monday', 'sunday']],
  ['theme', ['system', 'light', 'dark']],
  ['colourScheme', ['mono', 'kanagawa', 'catppuccin', 'nord', 'gruvbox', 'rose-pine', 'petrol']],
  ['startPage', ['dashboard', 'categories', 'forecast']],
  ['hideAmounts', [true, false]],
  ['compactTables', [true, false]],
];

const dashboardDefaults = {
  panelOpen: true,
  trendAccounts: null,
  showProjection: true,
  showPreviousMonth: false,
  countInvestments: true,
  subtractCreditCards: true,
  history: '12m',
  layout: null,
};

const categoriesDefaults = { panelOpen: true, groupSmallShares: true, layout: null };

const dashboard = {
  panelOpen: false,
  trendAccounts: null,
  showProjection: false,
  showPreviousMonth: true,
  countInvestments: true,
  subtractCreditCards: false,
  history: '24m',
  layout: null,
};

const categories = { panelOpen: false, groupSmallShares: false, layout: null };

const forecastDefaults = { panelOpen: true, horizon: 12, calendarEntries: 'recurring', layout: null };

const forecast = { panelOpen: false, horizon: 24, calendarEntries: 'all', layout: null };

interface Card {
  readonly id: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly step: number;
  readonly h?: unknown;
  readonly account?: string;
  readonly depot?: string;
  readonly category?: string;
}

/** The card types that show one item each, named in the field of the same name. */
type BoundType = 'account' | 'depot' | 'category';

interface Layout {
  readonly cards: readonly Card[];
  readonly narrow: readonly string[];
}

const dashboardLayout: Layout = {
  cards: [
    { id: 'cash-balance', type: 'cashBalance', x: 0, y: 0, w: 10, step: 1 },
    { id: 'net-worth', type: 'netWorth', x: 0, y: 1, w: 4, step: 1 },
    { id: 'banks', type: 'banks', x: 4, y: 1, w: 6, step: 1 },
    { id: 'coming-up', type: 'comingUp', x: 0, y: 2, w: 4, step: 1 },
    { id: 'recent-transactions', type: 'recentTransactions', x: 0, y: 3, w: 10, step: 0 },
  ],
  narrow: ['cash-balance', 'net-worth', 'banks', 'coming-up', 'recent-transactions'],
};

const categoriesLayout: Layout = {
  cards: [
    { id: 'spending-charts', type: 'spendingCharts', x: 0, y: 0, w: 10, step: 1 },
    { id: 'transactions', type: 'transactions', x: 0, y: 1, w: 10, step: 1 },
  ],
  narrow: ['spending-charts', 'transactions'],
};

const forecastLayout: Layout = {
  cards: [
    { id: 'summary', type: 'summary', x: 0, y: 0, w: 10, step: 1 },
    { id: 'months', type: 'months', x: 0, y: 1, w: 10, step: 1 },
    { id: 'calendar', type: 'calendar', x: 0, y: 2, w: 10, step: 1 },
  ],
  narrow: ['summary', 'months', 'calendar'],
};

/** The default dashboard layout without the cards of `types`, in `cards` and `narrow` alike. */
function dashboardWithout(...types: string[]): Layout {
  const cards = dashboardLayout.cards.filter((card) => !types.includes(card.type));
  return { cards, narrow: dashboardLayout.narrow.filter((id) => cards.some((card) => card.id === id)) };
}

/** `layout` with `card` added below its other cards and last in `narrow`. */
function withCard(layout: Layout, card: Card): Layout {
  return { cards: [...layout.cards, card], narrow: [...layout.narrow, card.id] };
}

/** `layout` with the card `id` changed by `change`. */
function changedCard(layout: Layout, id: string, change: Partial<Card>): Layout {
  return { ...layout, cards: layout.cards.map((card) => (card.id === id ? { ...card, ...change } : card)) };
}

function boundCard(type: BoundType, id: string, item: string | undefined, y: number): Card {
  return { id, type, x: 0, y, w: 5, step: 1, ...(item === undefined ? {} : { [type]: item }) };
}

const accountCard = (id: string, account: string | undefined, y: number) => boundCard('account', id, account, y);

/** `cards` alone on the page, in their order on one column. */
function layoutOf(...cards: Card[]): Layout {
  return { cards, narrow: cards.map((card) => card.id) };
}

let now = apiServerStart;

async function call(server: ApiServer, method: Method, path: string, cookie?: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = cookie === undefined ? {} : { cookie };
  if (method !== 'GET') {
    headers.origin = server.origin;
    headers['content-type'] = 'application/json';
  }
  return fetch(`${server.base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

async function expectAnswer(response: Response, status: number, reason?: string): Promise<void> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toBe(`${status} ${reason === undefined ? text : `{"error":"${reason}"}`}`);
}

async function changed(server: ApiServer, reader: Reader, change: unknown): Promise<unknown> {
  const response = await call(server, 'PATCH', '/api/preferences', reader.cookie, change);
  expect(response.status).toBe(200);
  return ((await response.json()) as { preferences: unknown }).preferences;
}

async function shownOnMe(server: ApiServer, cookie: string): Promise<unknown> {
  const response = await call(server, 'GET', '/api/auth/me', cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { preferences: unknown }).preferences;
}

async function readAnswer(server: ApiServer, page: string, reader: Pick<Reader, 'cookie'>): Promise<Record<string, unknown>> {
  const response = await call(server, 'GET', `/api/preferences/views/${page}`, reader.cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function readOptions(server: ApiServer, page: string, reader: Pick<Reader, 'cookie'>): Promise<unknown> {
  return (await readAnswer(server, page, reader)).options;
}

async function putOptions(server: ApiServer, page: string, reader: Reader, options: unknown, stored = options): Promise<void> {
  const response = await call(server, 'PUT', `/api/preferences/views/${page}`, reader.cookie, options);
  expect(`${response.status} ${await response.text()}`).toBe(`200 ${JSON.stringify({ options: stored })}`);
}

async function storeRaw(server: ApiServer, reader: Reader, page: string, options: unknown): Promise<void> {
  await server.sql`
    insert into user_view_options (user_id, page, options, updated_at)
    values (${reader.userId}, ${page}, (${JSON.stringify(options)}::text)::jsonb, now())
    on conflict (user_id, page) do update set options = excluded.options`;
}

async function storedPages(server: ApiServer, reader: Pick<Reader, 'userId'>): Promise<string[]> {
  const rows: { page: string }[] = await server.sql`select page from user_view_options where user_id = ${reader.userId} order by page`;
  return rows.map((row) => row.page);
}

async function preferenceRows(server: ApiServer, reader: Pick<Reader, 'userId'>): Promise<unknown[]> {
  return server.sql`
    select locale, week_start, theme, colour_scheme, start_page, hide_amounts, compact_tables, updated_at
    from user_preferences where user_id = ${reader.userId}`;
}

async function accountIn(server: ApiServer, reader: Reader, key: string, currency = 'EUR'): Promise<string> {
  const id = await seedAccount(server.sql, reader, key);
  await server.sql`update accounts set currency = ${currency} where id = ${id}`;
  return id;
}

async function categoryOf(server: ApiServer, reader: Reader, name: string): Promise<string> {
  const response = await call(server, 'POST', '/api/categories', reader.cookie, { name, colour: '#dc7f8f' });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** The user's built-in Transfer category, which the first category write creates. */
async function transferOf(server: ApiServer, reader: Reader): Promise<string> {
  const [row] = await server.sql`select id from categories where user_id = ${reader.userId} and built_in = 'transfer'`;
  return (row as { id: string }).id;
}

async function bareMember(server: ApiServer, username: string): Promise<Pick<Reader, 'userId' | 'cookie'>> {
  const user = await seedUser(server.app, username, null);
  return { userId: user.id, cookie: await signedIn(server.app, user.id) };
}

function without(options: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([field]) => field !== key));
}

describe.skipIf(!databaseAvailable)('preferences', () => {
  const shared = sharedServer({ clock: () => now });

  const everyRoute: [Method, string, unknown][] = [
    ['PATCH', '/api/preferences', { theme: 'dark' }],
    ['GET', '/api/preferences/views/dashboard', undefined],
    ['PUT', '/api/preferences/views/categories', categories],
    ['DELETE', '/api/preferences/views/dashboard', undefined],
  ];

  test('every preference route needs a session and, during a forced password change, answers passwordChangeRequired and stores nothing', async () => {
    const server = shared();
    const routes = (await servedRoutes()).filter((route) => route.includes('/api/preferences'));
    expect([...routes].sort()).toEqual([
      'DELETE /api/preferences/views/:page',
      'GET /api/preferences/views/:page',
      'PATCH /api/preferences',
      'PUT /api/preferences/views/:page',
    ]);
    for (const [method, path, body] of everyRoute)
      await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
    const alice = await seedReader(server.app, server.sql, 'forced-alice');
    await server.app.users.setPassword(alice.userId, '$argon2id$x', true, apiServerStart);
    for (const [method, path, body] of everyRoute)
      await expectAnswer(await call(server, method, path, alice.cookie, body), 403, 'passwordChangeRequired');
    expect(await preferenceRows(server, alice)).toEqual([]);
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test('a fresh user reads the default preferences without a stored row, and a first change stores the defaults with the change', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'first-alice');
    const other = await signedIn(server.app, alice.userId);
    expect(await shownOnMe(server, alice.cookie)).toEqual(defaults);
    expect(await preferenceRows(server, alice)).toEqual([]);
    expect(await changed(server, alice, { theme: 'dark', hideAmounts: true })).toEqual({ ...defaults, theme: 'dark', hideAmounts: true });
    expect(await preferenceRows(server, alice)).toEqual([
      {
        locale: 'en-DE',
        week_start: 'monday',
        theme: 'dark',
        colour_scheme: 'mono',
        start_page: 'dashboard',
        hide_amounts: true,
        compact_tables: false,
        updated_at: apiServerStart,
      },
    ]);
    now = later;
    try {
      expect(await changed(server, alice, { theme: 'light', locale: 'en-GB' })).toEqual({
        ...defaults,
        theme: 'light',
        locale: 'en-GB',
        hideAmounts: true,
      });
    } finally {
      now = apiServerStart;
    }
    expect(await preferenceRows(server, alice)).toEqual([
      {
        locale: 'en-GB',
        week_start: 'monday',
        theme: 'light',
        colour_scheme: 'mono',
        start_page: 'dashboard',
        hide_amounts: true,
        compact_tables: false,
        updated_at: later,
      },
    ]);
    expect(await shownOnMe(server, other)).toEqual({ ...defaults, theme: 'light', locale: 'en-GB', hideAmounts: true });
  });

  test('PATCH accepts every listed value of each preference, alone or together, and reads every column back', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'values-alice');
    let expected: Record<string, unknown> = { ...defaults };
    for (const [key, values] of allowed)
      for (const value of values) {
        expected = { ...expected, [key]: value };
        expect(await changed(server, alice, { [key]: value })).toEqual(expected);
      }
    const everything = {
      locale: 'de-DE',
      weekStart: 'sunday',
      theme: 'dark',
      colourScheme: 'rose-pine',
      startPage: 'forecast',
      hideAmounts: true,
      compactTables: true,
    };
    expect(await changed(server, alice, everything)).toEqual(everything);
    expect(await shownOnMe(server, alice.cookie)).toEqual(everything);
    expect(await preferenceRows(server, alice)).toEqual([
      {
        locale: 'de-DE',
        week_start: 'sunday',
        theme: 'dark',
        colour_scheme: 'rose-pine',
        start_page: 'forecast',
        hide_amounts: true,
        compact_tables: true,
        updated_at: apiServerStart,
      },
    ]);
  });

  test('PATCH refuses a value outside its list, a non-boolean switch, an unknown key even beside a valid one, a smuggled userId and an empty change', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'refused-alice');
    const bob = await seedReader(server.app, server.sql, 'refused-bob');
    expect(await changed(server, alice, { locale: 'en-GB' })).toEqual({ ...defaults, locale: 'en-GB' });
    const refused: unknown[] = [
      { locale: 'fr-FR' },
      { locale: 'en-de' },
      { locale: null },
      { weekStart: 'saturday' },
      { theme: 'Dark' },
      { theme: 'sepia' },
      { theme: null },
      { colourScheme: 'solarized' },
      { startPage: 'settings' },
      { hideAmounts: 'true' },
      { compactTables: 1 },
      { theme: 'dark', fontSize: 'large' },
      { theme: 'dark', userId: bob.userId },
      {},
    ];
    for (const body of refused)
      await expectAnswer(await call(server, 'PATCH', '/api/preferences', alice.cookie, body), 400, 'preferencesInvalid');
    expect(await shownOnMe(server, alice.cookie)).toEqual({ ...defaults, locale: 'en-GB' });
    expect(await preferenceRows(server, bob)).toEqual([]);
  });

  test('a fresh user reads the defaults of every view page without a stored row, beside the page default layout', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'views-alice');
    expect(await readAnswer(server, 'dashboard', alice)).toEqual({ options: dashboardDefaults, defaultLayout: dashboardLayout });
    expect(await readAnswer(server, 'categories', alice)).toEqual({ options: categoriesDefaults, defaultLayout: categoriesLayout });
    expect(await readAnswer(server, 'forecast', alice)).toEqual({ options: forecastDefaults, defaultLayout: forecastLayout });
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test('PUT replaces the options of one page as a jsonb object with the newer time, and GET reads them back', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'replace-alice');
    await putOptions(server, 'categories', alice, categoriesDefaults);
    now = later;
    try {
      await putOptions(server, 'categories', alice, categories);
    } finally {
      now = apiServerStart;
    }
    expect(await readOptions(server, 'categories', alice)).toEqual(categories);
    expect(await readOptions(server, 'dashboard', alice)).toEqual(dashboardDefaults);
    await putOptions(server, 'dashboard', alice, dashboard);
    expect(
      await server.sql`
        select page, jsonb_typeof(options) as kind, options->>'history' as history, options->>'panelOpen' as panel,
          options->>'groupSmallShares' as grouped, updated_at
        from user_view_options where user_id = ${alice.userId} order by page`,
    ).toEqual([
      { page: 'categories', kind: 'object', history: null, panel: 'false', grouped: 'false', updated_at: later },
      { page: 'dashboard', kind: 'object', history: '24m', panel: 'false', grouped: null, updated_at: apiServerStart },
    ]);
    expect(await readOptions(server, 'dashboard', alice)).toEqual(dashboard);
    for (const horizon of [1, 36, 24]) await putOptions(server, 'forecast', alice, { ...forecast, horizon });
    expect(await readOptions(server, 'forecast', alice)).toEqual(forecast);
    expect(await storedPages(server, alice)).toEqual(['categories', 'dashboard', 'forecast']);
  });

  test('PUT accepts each history and refuses an unknown or missing field, a wrong type, a 1.0 sections field, a horizon outside 1 to 36 and another page with viewOptionsInvalid', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'shape-alice');
    for (const history of ['6m', '12m', '24m', 'all']) await putOptions(server, 'dashboard', alice, { ...dashboard, history });
    await server.sql`delete from user_view_options where user_id = ${alice.userId}`;
    const ids = Array.from({ length: 21 }, (_, index) => `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`);
    const refused: [string, unknown][] = [
      ['categories', { ...categories, colour: 'red' }],
      ['categories', { ...categories, includePending: true }],
      ['categories', { ...categories, panelOpen: 'yes' }],
      ['categories', { panelOpen: true, groupSmallShares: true }],
      ['categories', dashboard],
      ...Object.keys(categories).map((key): [string, unknown] => ['categories', without(categories, key)]),
      ['dashboard', { ...dashboard, layout: 'wide' }],
      ['dashboard', { ...dashboard, showProjection: 'yes' }],
      ['dashboard', { ...dashboard, shadeWeekends: true }],
      ['dashboard', { ...dashboard, compareLastMonth: true }],
      ['dashboard', { ...dashboard, sections: { recentTransactions: true, comingUp: true } }],
      ['dashboard', { ...dashboard, layout: dashboardLayout, sections: { recentTransactions: true, comingUp: true } }],
      ['dashboard', { ...dashboard, history: '3m' }],
      ['dashboard', { ...dashboard, history: '36m' }],
      ['dashboard', { ...dashboard, trendAccounts: [] }],
      ['dashboard', { ...dashboard, trendAccounts: ['not-a-uuid'] }],
      ['dashboard', { ...dashboard, trendAccounts: ids }],
      ['dashboard', categories],
      ...Object.keys(dashboard).map((key): [string, unknown] => ['dashboard', without(dashboard, key)]),
      ...[0, 37, 1.5, '12', null].map((horizon): [string, unknown] => ['forecast', { ...forecast, horizon }]),
      ...['planned', null, true].map((calendarEntries): [string, unknown] => ['forecast', { ...forecast, calendarEntries }]),
      ['forecast', { ...forecast, months: 12 }],
      ['forecast', { ...forecast, panelOpen: 'yes' }],
      ['forecast', categories],
      ['categories', forecast],
      ...Object.keys(forecast).map((key): [string, unknown] => ['forecast', without(forecast, key)]),
    ];
    for (const [page, body] of refused)
      await expectAnswer(await call(server, 'PUT', `/api/preferences/views/${page}`, alice.cookie, body), 400, 'viewOptionsInvalid');
    for (const body of [null, 'dashboard', [dashboard]])
      await expectAnswer(await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, body), 400, 'invalidRequest');
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test('PUT stores trend accounts lowercased once each in first-seen order, twenty at most after duplicates collapse', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'trend-alice');
    const ids: string[] = [];
    for (let index = 0; index < 20; index += 1) ids.push(await accountIn(server, alice, `trend-${index}`));
    const [first = '', second = ''] = ids;
    await putOptions(
      server,
      'dashboard',
      alice,
      { ...dashboard, trendAccounts: [second.toUpperCase(), first, second] },
      {
        ...dashboard,
        trendAccounts: [second, first],
      },
    );
    expect(await readOptions(server, 'dashboard', alice)).toEqual({ ...dashboard, trendAccounts: [second, first] });
    await putOptions(server, 'dashboard', alice, { ...dashboard, trendAccounts: ids });
    await putOptions(
      server,
      'dashboard',
      alice,
      { ...dashboard, trendAccounts: [...ids, first.toUpperCase()] },
      { ...dashboard, trendAccounts: ids },
    );
    expect(await server.sql`select options->'trendAccounts' as ids from user_view_options where user_id = ${alice.userId}`).toEqual([
      { ids },
    ]);
  });

  test('PUT accepts readable accounts in one currency, an account the user only views and no trend accounts', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'readable-alice');
    const bob = await seedReader(server.app, server.sql, 'readable-bob');
    const euro = await accountIn(server, alice, 'readable-euro');
    const otherEuro = await accountIn(server, alice, 'readable-other-euro');
    const dollar = await accountIn(server, alice, 'readable-dollar', 'USD');
    const viewedByBob = await accountIn(server, alice, 'readable-shared');
    await grantViewer(server.sql, bob.userId, { accountId: viewedByBob });
    await putOptions(server, 'dashboard', alice, { ...dashboard, trendAccounts: [euro, otherEuro] });
    await putOptions(server, 'dashboard', alice, { ...dashboard, trendAccounts: [dollar] });
    await putOptions(server, 'dashboard', alice, dashboard);
    await putOptions(server, 'dashboard', bob, { ...dashboard, trendAccounts: [viewedByBob] });
  });

  test('PUT answers notFound for an account the user cannot read, also among two currencies, before viewOptionsInvalid for two currencies, and stores nothing', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'unreadable-alice');
    const bob = await seedReader(server.app, server.sql, 'unreadable-bob');
    const euro = await accountIn(server, alice, 'unreadable-euro');
    const dollar = await accountIn(server, alice, 'unreadable-dollar', 'USD');
    const foreign = await accountIn(server, bob, 'unreadable-foreign');
    const viewedDollar = await accountIn(server, bob, 'unreadable-viewed', 'USD');
    await grantViewer(server.sql, alice.userId, { accountId: viewedDollar });
    for (const ids of [[euro, foreign], [foreign.toUpperCase()], [unknownId], [euro, dollar, foreign], [foreign, euro, dollar]])
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, { ...dashboard, trendAccounts: ids }),
        404,
        'notFound',
      );
    for (const ids of [
      [euro, dollar],
      [euro, viewedDollar],
    ])
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, { ...dashboard, trendAccounts: ids }),
        400,
        'viewOptionsInvalid',
      );
    expect(await storedPages(server, alice)).toEqual([]);
    const carol = await bareMember(server, 'unreadable-carol');
    for (const ids of [[foreign], [unknownId]])
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', carol.cookie, { ...dashboard, trendAccounts: ids }),
        404,
        'notFound',
      );
    expect(await storedPages(server, carol)).toEqual([]);
  });

  test('GET drops a trend account whose viewer share was revoked and reads null when none is left, keeping the stored list', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'revoked-alice');
    const bob = await seedReader(server.app, server.sql, 'revoked-bob');
    const kept = await accountIn(server, alice, 'revoked-kept');
    const revoked = await accountIn(server, alice, 'revoked-gone');
    for (const accountId of [kept, revoked]) await grantViewer(server.sql, bob.userId, { accountId });
    const sent = { ...dashboard, trendAccounts: [kept, revoked] };
    await putOptions(server, 'dashboard', bob, sent);
    await server.sql`delete from account_access where account_id = ${revoked} and user_id = ${bob.userId}`;
    expect(await readOptions(server, 'dashboard', bob)).toEqual({ ...dashboard, trendAccounts: [kept] });
    await server.sql`delete from account_access where account_id = ${kept} and user_id = ${bob.userId}`;
    expect(await readOptions(server, 'dashboard', bob)).toEqual({ ...dashboard, trendAccounts: null });
    expect(await server.app.viewOptions.read(bob.userId, 'dashboard')).toEqual(sent);
  });

  test('GET of the categories and forecast pages does not query the readable accounts or the items of the cards', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'cheap-alice');
    await putOptions(server, 'categories', alice, categories);
    const readable = server.app.readableAccounts;
    const { currencies } = readable;
    const { layoutItems } = server.app;
    const itemsOf = layoutItems.of;
    readable.currencies = async () => {
      throw new Error('readable accounts queried');
    };
    layoutItems.of = async () => {
      throw new Error('card items queried');
    };
    try {
      expect(await readOptions(server, 'categories', alice)).toEqual(categories);
      await putOptions(server, 'forecast', alice, forecast);
      expect(await readOptions(server, 'forecast', alice)).toEqual(forecast);
    } finally {
      readable.currencies = currencies;
      layoutItems.of = itemsOf;
    }
  });

  test('GET reads a stored object field by field over the defaults and drops what no longer parses', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'stored-alice');
    const own = await accountIn(server, alice, 'stored-own');
    const read = async (page: string, stored: unknown, expected: unknown) => {
      await storeRaw(server, alice, page, stored);
      expect(await readOptions(server, page, alice)).toEqual(expected);
    };
    await read(
      'dashboard',
      { ...without(dashboard, 'layout'), history: '36m', sections: { recentTransactions: false, comingUp: 'no' }, footer: true },
      {
        ...dashboard,
        history: '12m',
        layout: dashboardWithout('recentTransactions'),
      },
    );
    expect(await server.sql`select jsonb_typeof(options) as kind from user_view_options where user_id = ${alice.userId}`).toEqual([
      { kind: 'object' },
    ]);
    for (const stored of [null, 'broken', [true], { sections: 'none' }, { trendAccounts: ['abc'] }])
      await read('dashboard', stored, dashboardDefaults);
    await read('categories', 7, categoriesDefaults);
    await read(
      'dashboard',
      { ...dashboardDefaults, panelOpen: false, history: '3m', trendAccounts: [own], legacy: 1 },
      {
        ...dashboardDefaults,
        panelOpen: false,
        trendAccounts: [own],
      },
    );
    await read('dashboard', { trendAccounts: [own.toUpperCase(), own] }, { ...dashboardDefaults, trendAccounts: [own] });
    // Fylgja 1.0 saved the comparison as `compareLastMonth`, on by default; the renamed option ignores it.
    await read('dashboard', { ...without(dashboardDefaults, 'showPreviousMonth'), compareLastMonth: true }, dashboardDefaults);
    // Versions up to 1.2.1 saved whether the chart shades weekends. What is read saves again without it.
    await read('dashboard', { ...dashboard, shadeWeekends: false }, dashboard);
    await putOptions(server, 'dashboard', alice, dashboard);
    await read(
      'categories',
      { panelOpen: true, groupSmallShares: false, showPending: true },
      {
        panelOpen: true,
        groupSmallShares: false,
        layout: null,
      },
    );
    // Fylgja up to 1.2.1 stored `includePending`; the reader ignores it, and what it answers can be saved again.
    await read(
      'categories',
      { panelOpen: false, groupSmallShares: false, includePending: true, layout: null },
      { panelOpen: false, groupSmallShares: false, layout: null },
    );
    await putOptions(server, 'categories', alice, await readOptions(server, 'categories', alice));
    await read('forecast', { panelOpen: false, horizon: 37, months: 3 }, { ...forecastDefaults, panelOpen: false });
    // An object stored before the calendar had its switch.
    await read('forecast', { panelOpen: false, horizon: 36, layout: null }, { ...forecastDefaults, panelOpen: false, horizon: 36 });
    await read('forecast', { calendarEntries: 'planned' }, forecastDefaults);
  });

  test('PUT refuses a layout that breaks a generic bound with viewOptionsInvalid and stores nothing', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'bounds-alice');
    const accounts: string[] = [];
    for (let index = 0; index < 11; index += 1) accounts.push(await accountIn(server, alice, `bounds-${index}`));
    const [first = ''] = accounts;
    const manyCards = Array.from({ length: 25 }, (_, index) => accountCard(`card-${index}`, accounts[index % 11], index));
    const boundTypes = ['account', 'depot', 'category'] as const;
    // The bounds come before the question whose item a card shows, so any IDs do for every bound type.
    const badlyBound = boundTypes.flatMap((type): [string, Layout][] => {
      const other = type === 'account' ? 'depot' : 'account';
      return [
        ['dashboard', layoutOf(boundCard(type, 'first', first, 0), boundCard(type, 'second', first.toUpperCase(), 1))],
        ['dashboard', layoutOf(...accounts.map((item, index) => boundCard(type, `${type}-${index}`, item, index)))],
        ['dashboard', withCard(dashboardLayout, boundCard(type, 'no-item', undefined, 4))],
        ['dashboard', withCard(dashboardLayout, { ...boundCard(type, 'two-items', first, 4), [other]: first })],
        ['dashboard', changedCard(dashboardLayout, 'net-worth', { [type]: first })],
        ['categories', withCard(categoriesLayout, boundCard(type, type, first, 2))],
      ];
    });
    const twiceOnPage = ['monthSpending', 'toSort', 'netWorthForecast'].map((type): [string, Layout] => {
      const card = { type, x: 0, w: 5, step: 1 };
      return ['dashboard', layoutOf({ ...card, id: 'first', y: 0 }, { ...card, id: 'second', y: 1 })];
    });
    const pageOptions: Record<string, object> = { dashboard, categories, forecast };
    const twice = changedCard(dashboardLayout, 'banks', { id: 'net-worth' });
    const refused: [string, Layout][] = [
      ...badlyBound,
      ...twiceOnPage,
      ['forecast', withCard(forecastLayout, { id: 'cash-balance', type: 'cashBalance', x: 0, y: 3, w: 10, step: 1 })],
      ['dashboard', withCard(dashboardLayout, { id: 'net-worth-2', type: 'netWorth', x: 0, y: 4, w: 4, step: 1 })],
      ['dashboard', layoutOf(...manyCards)],
      ['dashboard', { ...twice, narrow: twice.cards.map((card) => card.id) }],
      [
        'dashboard',
        {
          ...changedCard(dashboardLayout, 'cash-balance', { id: 'Bad_ID' }),
          narrow: ['Bad_ID', ...dashboardLayout.narrow.slice(1)],
        },
      ],
      ['dashboard', { cards: [{ id: 'x'.repeat(41), type: 'banks', x: 0, y: 0, w: 4, step: 1 }], narrow: ['x'.repeat(41)] }],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { x: 10, w: 1 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { x: -1 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { w: 0 })],
      ['dashboard', changedCard(dashboardLayout, 'cash-balance', { w: 11 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { x: 6, w: 5 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { w: 1.5 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { y: -1 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { y: 24 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { step: 3 })],
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { step: -1 })],
      ...[0, -1, 1.5, 301, '12', null].map((h): [string, Layout] => ['dashboard', changedCard(dashboardLayout, 'coming-up', { h })]),
      ['dashboard', changedCard(dashboardLayout, 'coming-up', { y: 1 })],
      ['dashboard', changedCard(dashboardLayout, 'banks', { x: 3, w: 7 })],
      ['dashboard', { ...dashboardLayout, narrow: dashboardLayout.narrow.slice(1) }],
      ['dashboard', { ...dashboardLayout, narrow: [...dashboardLayout.narrow, 'calendar'] }],
      ['dashboard', { ...dashboardLayout, narrow: [...dashboardLayout.narrow.slice(1), 'banks'] }],
      ['dashboard', { cards: dashboardLayout.cards, narrow: [] }],
    ];
    const bodies: [string, unknown][] = [
      ...refused.map(([page, layout]): [string, unknown] => [page, { ...pageOptions[page], layout }]),
      ['dashboard', { ...dashboard, layout: { cards: [] } }],
      ['dashboard', { ...dashboard, layout: { cards: [], narrow: [], wide: true } }],
      ['dashboard', { ...dashboard, layout: { ...dashboardLayout, cards: [{ ...dashboardLayout.cards[0], colour: 'red' }] } }],
    ];
    for (const [page, body] of bodies)
      await expectAnswer(await call(server, 'PUT', `/api/preferences/views/${page}`, alice.cookie, body), 400, 'viewOptionsInvalid');
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test('PUT answers notFound for an Account card on an account the user does not own and stores nothing', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'card-owner-alice');
    const bob = await seedReader(server.app, server.sql, 'card-owner-bob');
    const own = await accountIn(server, alice, 'card-owner-own');
    const foreign = await accountIn(server, bob, 'card-owner-foreign');
    const viewed = await accountIn(server, bob, 'card-owner-viewed');
    await grantViewer(server.sql, alice.userId, { accountId: viewed });
    for (const accounts of [[foreign], [foreign.toUpperCase()], [viewed], [unknownId], [own, foreign]]) {
      const layout = accounts.reduce(
        (built, account, index) => withCard(built, accountCard(`account-${index}`, account, 4 + index)),
        dashboardLayout,
      );
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, { ...dashboard, layout }),
        404,
        'notFound',
      );
    }
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test("PUT answers notFound for a Depot card on a depot the user cannot read and a Category card on another user's category or Transfer, and stores nothing", async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'card-item-alice');
    const bob = await seedReader(server.app, server.sql, 'card-item-bob');
    const ownDepot = await seedDepot(server.sql, alice, 'card-item-own');
    const ownCategory = await categoryOf(server, alice, 'Groceries');
    const foreignDepot = await seedDepot(server.sql, bob, 'card-item-foreign');
    const foreignCategory = await categoryOf(server, bob, 'Groceries');
    const refused: Card[][] = [
      [boundCard('depot', 'depot-1', foreignDepot, 0)],
      [boundCard('depot', 'depot-1', unknownId, 0)],
      [boundCard('depot', 'depot-1', ownDepot, 0), boundCard('depot', 'depot-2', foreignDepot, 1)],
      [boundCard('category', 'category-1', foreignCategory, 0)],
      [boundCard('category', 'category-1', (await transferOf(server, alice)).toUpperCase(), 0)],
      [boundCard('category', 'category-1', ownCategory, 0), boundCard('category', 'category-2', unknownId, 1)],
      // An item of another kind is none of the card's own.
      [boundCard('depot', 'depot-1', ownCategory, 0)],
      [boundCard('category', 'category-1', ownDepot, 0)],
    ];
    for (const cards of refused)
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, { ...dashboard, layout: layoutOf(...cards) }),
        404,
        'notFound',
      );
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test('PUT stores ten Depot cards, shared depots included, ten Category cards and the other new cards, and GET drops those of an unshared depot and a deleted category', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'card-types-alice');
    const bob = await seedReader(server.app, server.sql, 'card-types-bob');
    const depots: string[] = [];
    const categoryIds: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      depots.push(await seedDepot(server.sql, index === 0 ? bob : alice, `card-types-${index}`));
      categoryIds.push(await categoryOf(server, alice, `Category ${index}`));
    }
    const [sharedDepot = ''] = depots;
    const [firstCategory = ''] = categoryIds;
    await grantViewer(server.sql, alice.userId, { depotId: sharedDepot });
    // A Depot card and a Category card side by side in each row slot.
    const cards = (id: (item: string) => string): Card[] => [
      { id: 'month-spending', type: 'monthSpending', x: 0, y: 10, w: 5, step: 1 },
      { id: 'to-sort', type: 'toSort', x: 5, y: 10, w: 4, step: 0 },
      { id: 'net-worth-forecast', type: 'netWorthForecast', x: 0, y: 11, w: 5, step: 2 },
      ...depots.map((depot, index) => boundCard('depot', `depot-${index}`, id(depot), index)),
      ...categoryIds.map((category, index) => ({ ...boundCard('category', `category-${index}`, id(category), index), x: 5 })),
    ];
    const layout = layoutOf(...cards((item) => item));
    await putOptions(
      server,
      'dashboard',
      alice,
      { ...dashboard, layout: layoutOf(...cards((item) => item.toUpperCase())) },
      { ...dashboard, layout },
    );
    expect(await readOptions(server, 'dashboard', alice)).toEqual({ ...dashboard, layout });

    await server.sql`delete from depot_access where depot_id = ${sharedDepot} and user_id = ${alice.userId}`;
    await expectAnswer(await call(server, 'DELETE', `/api/categories/${firstCategory}`, alice.cookie), 204);
    const kept = layoutOf(...layout.cards.filter(({ id }) => id !== 'depot-0' && id !== 'category-0'));
    expect(await readOptions(server, 'dashboard', alice)).toEqual({ ...dashboard, layout: kept });
  });

  test('PUT accepts a null, an empty and the default layout, set heights, cards side by side in one slot and an owned Account card, and GET reads each back', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'layout-alice');
    const own = await accountIn(server, alice, 'layout-own');
    const sideBySide: Layout = {
      cards: [
        { id: 'transactions', type: 'transactions', x: 5, y: 0, w: 5, step: 2 },
        { id: 'spending-charts', type: 'spendingCharts', x: 0, y: 0, w: 5, step: 0 },
      ],
      narrow: ['transactions', 'spending-charts'],
    };
    const accepted: [string, object, unknown][] = [
      ['dashboard', dashboard, null],
      ['dashboard', dashboard, { cards: [], narrow: [] }],
      ['dashboard', dashboard, dashboardLayout],
      // Heights are optional per card: a layout may set some, and 1.1 saved none.
      ['dashboard', dashboard, changedCard(changedCard(dashboardLayout, 'cash-balance', { h: 1 }), 'banks', { h: 300 })],
      ['categories', categories, sideBySide],
      ['forecast', forecast, forecastLayout],
    ];
    for (const [page, options, layout] of accepted) {
      await putOptions(server, page, alice, { ...options, layout });
      expect(await readOptions(server, page, alice)).toEqual({ ...options, layout });
    }
    const card = { id: 'account-1', type: 'account', x: 1, y: 0, w: 9, step: 2 };
    const sent = { cards: [{ ...card, account: own.toUpperCase() }], narrow: ['account-1'] };
    const saved = { cards: [{ ...card, account: own }], narrow: ['account-1'] };
    await putOptions(server, 'dashboard', alice, { ...dashboard, layout: sent }, { ...dashboard, layout: saved });
    expect(await readOptions(server, 'dashboard', alice)).toEqual({ ...dashboard, layout: saved });
    await putOptions(server, 'dashboard', alice, { ...dashboard, panelOpen: true, layout: null });
    expect(await readAnswer(server, 'dashboard', alice)).toEqual({
      options: { ...dashboard, panelOpen: true, layout: null },
      defaultLayout: dashboardLayout,
    });
  });

  test('GET maps the 1.0 sections only while no layout is stored and serves the page default layout regardless', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'legacy-alice');
    const legacy = without(dashboard, 'layout');
    const read = async (stored: unknown, layout: unknown) => {
      await storeRaw(server, alice, 'dashboard', stored);
      expect(await readAnswer(server, 'dashboard', alice)).toEqual({ options: { ...dashboard, layout }, defaultLayout: dashboardLayout });
    };
    await read({ ...legacy, sections: { recentTransactions: false, comingUp: true } }, dashboardWithout('recentTransactions'));
    await read({ ...legacy, sections: { recentTransactions: true, comingUp: false } }, dashboardWithout('comingUp'));
    await read({ ...legacy, sections: { recentTransactions: false, comingUp: false } }, dashboardWithout('comingUp', 'recentTransactions'));
    await read({ ...legacy, sections: { comingUp: false } }, dashboardWithout('comingUp'));
    await read({ ...legacy, sections: { recentTransactions: true, comingUp: true } }, null);
    await read({ ...legacy, sections: {} }, null);
    await read(legacy, null);
    await read({ ...legacy, layout: null, sections: { recentTransactions: false, comingUp: false } }, null);
    await read({ ...legacy, layout: forecastLayout, sections: { recentTransactions: false, comingUp: true } }, { cards: [], narrow: [] });
    await read({ ...legacy, layout: dashboardLayout, sections: { recentTransactions: false, comingUp: false } }, dashboardLayout);
  });

  test('GET reads a stored layout that fails the schema as null and drops cards it cannot show, narrow following', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'dropped-alice');
    const bob = await seedReader(server.app, server.sql, 'dropped-bob');
    const kept = await accountIn(server, alice, 'dropped-kept');
    const gone = await accountIn(server, alice, 'dropped-gone');
    const keptCard = accountCard('kept', kept, 4);
    const goneCard = accountCard('gone', gone, 5);
    await putOptions(server, 'dashboard', alice, { ...dashboard, layout: withCard(withCard(dashboardLayout, keptCard), goneCard) });
    await server.sql`update account_access set role = 'viewer' where account_id = ${gone} and user_id = ${alice.userId}`;
    expect(await readOptions(server, 'dashboard', alice)).toEqual({ ...dashboard, layout: withCard(dashboardLayout, keptCard) });
    await server.sql`delete from account_access where account_id = ${kept} and user_id = ${alice.userId}`;
    await grantViewer(server.sql, bob.userId, { accountId: kept });
    expect(await readOptions(server, 'dashboard', alice)).toEqual({ ...dashboard, layout: dashboardLayout });
    const read = async (page: string, options: object, layout: unknown, expected: unknown) => {
      await storeRaw(server, alice, page, { ...options, layout });
      expect(await readOptions(server, page, alice)).toEqual({ ...options, layout: expected });
    };
    const oldCard = { id: 'old', type: 'depotChart', x: 0, y: 4, w: 10, step: 1 };
    await read('dashboard', dashboard, withCard(dashboardLayout, oldCard), dashboardLayout);
    await read(
      'dashboard',
      dashboard,
      { ...withCard(dashboardLayout, oldCard), cards: [...dashboardLayout.cards, { ...oldCard, type: 7 }] },
      dashboardLayout,
    );
    await read('categories', categories, withCard(categoriesLayout, accountCard('account', kept, 2)), categoriesLayout);
    await read('dashboard', dashboard, { cards: [goneCard], narrow: ['gone'] }, { cards: [], narrow: [] });
    const broken: unknown[] = [
      'wide',
      7,
      [],
      { cards: [] },
      { cards: dashboardLayout.cards, narrow: [] },
      changedCard(dashboardLayout, 'coming-up', { y: 1 }),
      changedCard(dashboardLayout, 'coming-up', { step: 3 }),
      changedCard(dashboardLayout, 'coming-up', { h: 301 }),
      changedCard(dashboardLayout, 'banks', { w: 7 }),
      withCard(dashboardLayout, { id: 'net-worth-2', type: 'netWorth', x: 0, y: 4, w: 4, step: 1 }),
      { cards: [null], narrow: [] },
    ];
    for (const layout of broken) await read('dashboard', dashboard, layout, null);
  });

  test('an unknown page answers notFound on every view route', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'pages-alice');
    for (const page of ['Forecast', 'Dashboard', 'settings']) {
      await expectAnswer(await call(server, 'GET', `/api/preferences/views/${page}`, alice.cookie), 404, 'notFound');
      await expectAnswer(await call(server, 'PUT', `/api/preferences/views/${page}`, alice.cookie, categories), 404, 'notFound');
      await expectAnswer(await call(server, 'DELETE', `/api/preferences/views/${page}`, alice.cookie), 404, 'notFound');
    }
    expect(await storedPages(server, alice)).toEqual([]);
  });

  test('DELETE resets only that page to its defaults and answers 204 also without a stored object', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'reset-alice');
    await putOptions(server, 'categories', alice, categories);
    await putOptions(server, 'dashboard', alice, dashboard);
    await expectAnswer(await call(server, 'DELETE', '/api/preferences/views/categories', alice.cookie), 204);
    expect(await storedPages(server, alice)).toEqual(['dashboard']);
    expect(await readOptions(server, 'categories', alice)).toEqual(categoriesDefaults);
    expect(await readOptions(server, 'dashboard', alice)).toEqual(dashboard);
    await expectAnswer(await call(server, 'DELETE', '/api/preferences/views/categories', alice.cookie), 204);
  });

  test('view options and preferences of one user stay apart from another user', async () => {
    const server = shared();
    const alice = await seedReader(server.app, server.sql, 'apart-alice');
    const bob = await seedReader(server.app, server.sql, 'apart-bob');
    await putOptions(server, 'categories', alice, categories);
    expect(await changed(server, alice, { theme: 'light', startPage: 'categories' })).toEqual({
      ...defaults,
      theme: 'light',
      startPage: 'categories',
    });
    expect(await readOptions(server, 'categories', bob)).toEqual(categoriesDefaults);
    expect(await shownOnMe(server, bob.cookie)).toEqual(defaults);
    await expectAnswer(await call(server, 'DELETE', '/api/preferences/views/categories', bob.cookie), 204);
    expect(await readOptions(server, 'categories', alice)).toEqual(categories);
  });

  test('a user deleted during a PATCH or PUT answers signInRequired', async () => {
    const server = shared();
    const alice = await bareMember(server, 'deleted-alice');
    const bob = await bareMember(server, 'deleted-bob');
    const { preferences, viewOptions } = server.app;
    const change = preferences.change;
    const replace = viewOptions.replace;
    preferences.change = async (userId, values, at) => {
      await server.sql`delete from users where id = ${userId}`;
      return change.call(preferences, userId, values, at);
    };
    viewOptions.replace = async (userId, page, options, at) => {
      await server.sql`delete from users where id = ${userId}`;
      return replace.call(viewOptions, userId, page, options, at);
    };
    try {
      await expectAnswer(await call(server, 'PATCH', '/api/preferences', alice.cookie, { theme: 'dark' }), 401, 'signInRequired');
      await expectAnswer(await call(server, 'PUT', '/api/preferences/views/categories', bob.cookie, categories), 401, 'signInRequired');
    } finally {
      preferences.change = change;
      viewOptions.replace = replace;
    }
    expect(await preferenceRows(server, alice)).toEqual([]);
    expect(await storedPages(server, bob)).toEqual([]);
  });
});
