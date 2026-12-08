import { describe, expect, test } from 'bun:test';
import { createPreferenceRoutes } from '../../src/http/preference-routes';
import { createServerApp } from '../../src/http/server-app';
import { defaultPreferences } from '../../src/preferences/preference-values';
import { type DashboardOptions, defaultViewOptions } from '../../src/preferences/view-options';
import { PostgresReadableAccounts } from '../../src/storage/postgres-readable-accounts';
import { PostgresUserPreferences } from '../../src/storage/postgres-user-preferences';
import { PostgresViewOptions } from '../../src/storage/postgres-view-options';
import { routeKeys, withOfflineContext } from '../fixtures/api-routes';
import { type ApiServer, apiServerStart, withServer } from '../fixtures/api-server';
import { grantViewer, type Reader, seedAccount, seedReader, signedIn } from '../fixtures/read-api-data';
import { databaseAvailable } from '../fixtures/test-database';

type Method = 'GET' | 'PUT' | 'PATCH' | 'DELETE';

const unknownId = '00000000-0000-4000-8000-0000000000aa';

const dashboard: DashboardOptions = {
  panelOpen: false,
  trendAccounts: null,
  showProjection: false,
  compareLastMonth: true,
  shadeWeekends: false,
  countInvestments: true,
  subtractCreditCards: false,
  history: '24m',
  sections: { recentTransactions: false, comingUp: true },
};

const categories = { panelOpen: false, groupSmallShares: false, includePending: true };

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

async function expectOptions(response: Response, options: unknown): Promise<void> {
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ options });
}

async function readOptions(server: ApiServer, page: string, cookie: string): Promise<unknown> {
  const response = await call(server, 'GET', `/api/preferences/views/${page}`, cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { options: unknown }).options;
}

async function setCurrency(server: ApiServer, accountId: string, currency: string): Promise<void> {
  await server.sql`update accounts set currency = ${currency} where id = ${accountId}`;
}

class MissingUserPreferences extends PostgresUserPreferences {
  override async change(): Promise<'userMissing'> {
    return 'userMissing';
  }
}

class MissingUserViewOptions extends PostgresViewOptions {
  override async replace(): Promise<'userMissing'> {
    return 'userMissing';
  }
}

class UnreadableAccounts extends PostgresReadableAccounts {
  override async currencies(): Promise<never> {
    throw new Error('readable accounts queried');
  }
}

async function member(server: ApiServer, username: string): Promise<Reader> {
  return seedReader(server.app, server.sql, username);
}

test('serves the preference routes', async () => {
  await withOfflineContext((context) => {
    expect(routeKeys(createPreferenceRoutes(context))).toEqual(['PATCH /', 'GET /views/:page', 'PUT /views/:page', 'DELETE /views/:page']);
  });
});

const everyRoute: [Method, string, unknown][] = [
  ['PATCH', '/api/preferences', { theme: 'dark' }],
  ['GET', '/api/preferences/views/dashboard', undefined],
  ['PUT', '/api/preferences/views/categories', categories],
  ['DELETE', '/api/preferences/views/dashboard', undefined],
];

describe.skipIf(!databaseAvailable)('preference routes', () => {
  test('every preference route answers signInRequired without a session', async () => {
    await withServer(async (server) => {
      for (const [method, path, body] of everyRoute)
        await expectAnswer(await call(server, method, path, undefined, body), 401, 'signInRequired');
    });
  });

  test('during a forced password change every preference route answers passwordChangeRequired', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await server.app.users.setPassword(alice.userId, '$argon2id$x', true, apiServerStart);
      for (const [method, path, body] of everyRoute)
        await expectAnswer(await call(server, method, path, alice.cookie, body), 403, 'passwordChangeRequired');
      expect(await server.app.preferences.read(alice.userId)).toEqual(defaultPreferences);
      expect(await server.app.viewOptions.read(alice.userId, 'categories')).toBeUndefined();
    });
  });

  test('PATCH /api/preferences answers the full preferences and keeps the other fields', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const first = await call(server, 'PATCH', '/api/preferences', alice.cookie, { theme: 'dark', colourScheme: 'rose-pine' });
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ preferences: { ...defaultPreferences, theme: 'dark', colourScheme: 'rose-pine' } });
      const second = await call(server, 'PATCH', '/api/preferences', alice.cookie, { hideAmounts: true, locale: 'de-DE' });
      expect(await second.json()).toEqual({
        preferences: { ...defaultPreferences, theme: 'dark', colourScheme: 'rose-pine', hideAmounts: true, locale: 'de-DE' },
      });
    });
  });

  test('a change through one session shows on /me for another session of the same user', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const other = await signedIn(server.app, alice.userId);
      await expectAnswer(
        await call(server, 'PATCH', '/api/preferences', alice.cookie, { startPage: 'forecast', weekStart: 'sunday' }),
        200,
      );
      const me = await call(server, 'GET', '/api/auth/me', other);
      expect(((await me.json()) as { preferences: unknown }).preferences).toEqual({
        ...defaultPreferences,
        startPage: 'forecast',
        weekStart: 'sunday',
      });
    });
  });

  test('PATCH /api/preferences refuses each value outside its list, a non-boolean switch, an unknown key and an empty change', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const refused: unknown[] = [
        { locale: 'fr-FR' },
        { locale: 'en-de' },
        { weekStart: 'saturday' },
        { theme: 'Dark' },
        { colourScheme: 'solarized' },
        { startPage: 'settings' },
        { hideAmounts: 'true' },
        { compactTables: 1 },
        { theme: null },
        { theme: 'dark', fontSize: 'large' },
        {},
      ];
      for (const body of refused)
        await expectAnswer(await call(server, 'PATCH', '/api/preferences', alice.cookie, body), 400, 'preferencesInvalid');
      expect(await server.app.preferences.read(alice.userId)).toEqual(defaultPreferences);
    });
  });

  test('a fresh user reads the defaults of both pages', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      expect(await readOptions(server, 'dashboard', alice.cookie)).toEqual(defaultViewOptions('dashboard'));
      expect(await readOptions(server, 'categories', alice.cookie)).toEqual(defaultViewOptions('categories'));
      expect(await server.app.viewOptions.read(alice.userId, 'dashboard')).toBeUndefined();
    });
  });

  test('PUT stores the categories page and GET reads it back', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await expectOptions(await call(server, 'PUT', '/api/preferences/views/categories', alice.cookie, categories), categories);
      expect(await readOptions(server, 'categories', alice.cookie)).toEqual(categories);
      expect(await readOptions(server, 'dashboard', alice.cookie)).toEqual(defaultViewOptions('dashboard'));
    });
  });

  test('GET of the categories page does not query the readable accounts', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await expectAnswer(await call(server, 'PUT', '/api/preferences/views/categories', alice.cookie, categories), 200);
      const app = createServerApp(
        { ...server.app, readableAccounts: new UnreadableAccounts(server.app.db) },
        { accessLog: () => undefined },
      );
      const response = await app.request(`${server.origin}/api/preferences/views/categories`, {
        headers: { cookie: alice.cookie, host: new URL(server.origin).host },
      });
      await expectOptions(response, categories);
    });
  });

  test('PUT stores dashboard trend accounts lowercased and once each', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const first = await seedAccount(server.sql, alice, 'first');
      const second = await seedAccount(server.sql, alice, 'second');
      const sent = { ...dashboard, trendAccounts: [first.toUpperCase(), second, first, second.toUpperCase()] };
      const stored = { ...dashboard, trendAccounts: [first, second] };
      await expectOptions(await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, sent), stored);
      expect(await server.app.viewOptions.read(alice.userId, 'dashboard')).toEqual(stored);
      expect(await readOptions(server, 'dashboard', alice.cookie)).toEqual(stored);
    });
  });

  test('PUT accepts an account the user only views', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      const shared = await seedAccount(server.sql, alice, 'shared');
      await grantViewer(server.sql, bob.userId, { accountId: shared });
      const stored = { ...dashboard, trendAccounts: [shared] };
      await expectOptions(await call(server, 'PUT', '/api/preferences/views/dashboard', bob.cookie, stored), stored);
    });
  });

  test('PUT answers notFound for an account of another user or an unknown account and stores nothing', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      const own = await seedAccount(server.sql, alice, 'own');
      const foreign = await seedAccount(server.sql, bob, 'foreign');
      for (const ids of [[own, foreign], [foreign.toUpperCase()], [unknownId]])
        await expectAnswer(
          await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, { ...dashboard, trendAccounts: ids }),
          404,
          'notFound',
        );
      expect(await server.app.viewOptions.read(alice.userId, 'dashboard')).toBeUndefined();
    });
  });

  test('PUT checks readability before the currency, so an unreadable account in a mixed set answers notFound', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      const euro = await seedAccount(server.sql, alice, 'euro');
      const dollar = await seedAccount(server.sql, alice, 'dollar');
      await setCurrency(server, dollar, 'USD');
      const foreign = await seedAccount(server.sql, bob, 'foreign');
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, {
          ...dashboard,
          trendAccounts: [euro, dollar, foreign],
        }),
        404,
        'notFound',
      );
    });
  });

  test('PUT refuses two readable accounts in different currencies with viewOptionsInvalid', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      const euro = await seedAccount(server.sql, alice, 'euro');
      const dollar = await seedAccount(server.sql, bob, 'dollar');
      await setCurrency(server, dollar, 'USD');
      await grantViewer(server.sql, alice.userId, { accountId: dollar });
      await expectAnswer(
        await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, { ...dashboard, trendAccounts: [euro, dollar] }),
        400,
        'viewOptionsInvalid',
      );
      expect(await server.app.viewOptions.read(alice.userId, 'dashboard')).toBeUndefined();
    });
  });

  test('a revoked viewer share drops its account from the read, and none left reads null', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      const kept = await seedAccount(server.sql, alice, 'kept');
      const revoked = await seedAccount(server.sql, alice, 'revoked');
      for (const accountId of [kept, revoked]) await grantViewer(server.sql, bob.userId, { accountId });
      const sent = { ...dashboard, trendAccounts: [kept, revoked] };
      await expectOptions(await call(server, 'PUT', '/api/preferences/views/dashboard', bob.cookie, sent), sent);
      await server.sql`delete from account_access where account_id = ${revoked} and user_id = ${bob.userId}`;
      expect(await readOptions(server, 'dashboard', bob.cookie)).toEqual({ ...dashboard, trendAccounts: [kept] });
      await server.sql`delete from account_access where account_id = ${kept} and user_id = ${bob.userId}`;
      expect(await readOptions(server, 'dashboard', bob.cookie)).toEqual({ ...dashboard, trendAccounts: null });
      expect(await server.app.viewOptions.read(bob.userId, 'dashboard')).toEqual(sent);
    });
  });

  test('PUT refuses an unknown key, a missing field, a wrong type and an empty trend account list with viewOptionsInvalid', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const { includePending: _, ...missing } = categories;
      const refused: [string, unknown][] = [
        ['categories', { ...categories, colour: 'red' }],
        ['categories', missing],
        ['categories', { ...categories, panelOpen: 'yes' }],
        ['dashboard', { ...dashboard, sections: { ...dashboard.sections, footer: true } }],
        ['dashboard', { ...dashboard, history: '36m' }],
        ['dashboard', { ...dashboard, trendAccounts: [] }],
        ['dashboard', { ...dashboard, trendAccounts: ['not-a-uuid'] }],
        ['dashboard', categories],
      ];
      for (const [page, body] of refused)
        await expectAnswer(await call(server, 'PUT', `/api/preferences/views/${page}`, alice.cookie, body), 400, 'viewOptionsInvalid');
      expect(await server.app.viewOptions.read(alice.userId, 'categories')).toBeUndefined();
      expect(await server.app.viewOptions.read(alice.userId, 'dashboard')).toBeUndefined();
    });
  });

  test('an unknown page answers notFound on every view route', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      for (const page of ['forecast', 'Dashboard', 'settings']) {
        await expectAnswer(await call(server, 'GET', `/api/preferences/views/${page}`, alice.cookie), 404, 'notFound');
        await expectAnswer(await call(server, 'PUT', `/api/preferences/views/${page}`, alice.cookie, categories), 404, 'notFound');
        await expectAnswer(await call(server, 'DELETE', `/api/preferences/views/${page}`, alice.cookie), 404, 'notFound');
      }
    });
  });

  test('DELETE resets only that page to its defaults and answers 204 also without a stored object', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      await expectAnswer(await call(server, 'PUT', '/api/preferences/views/categories', alice.cookie, categories), 200);
      await expectAnswer(await call(server, 'PUT', '/api/preferences/views/dashboard', alice.cookie, dashboard), 200);
      await expectAnswer(await call(server, 'DELETE', '/api/preferences/views/categories', alice.cookie), 204);
      expect(await readOptions(server, 'categories', alice.cookie)).toEqual(defaultViewOptions('categories'));
      expect(await readOptions(server, 'dashboard', alice.cookie)).toEqual(dashboard);
      await expectAnswer(await call(server, 'DELETE', '/api/preferences/views/categories', alice.cookie), 204);
    });
  });

  test('view options and preferences of one user stay apart from another user', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const bob = await member(server, 'bob');
      await expectAnswer(await call(server, 'PUT', '/api/preferences/views/categories', alice.cookie, categories), 200);
      await expectAnswer(await call(server, 'PATCH', '/api/preferences', alice.cookie, { theme: 'light' }), 200);
      expect(await readOptions(server, 'categories', bob.cookie)).toEqual(defaultViewOptions('categories'));
      expect(await server.app.preferences.read(bob.userId)).toEqual(defaultPreferences);
      await expectAnswer(await call(server, 'DELETE', '/api/preferences/views/categories', bob.cookie), 204);
      expect(await readOptions(server, 'categories', alice.cookie)).toEqual(categories);
    });
  });

  test('a user deleted during PATCH or PUT answers signInRequired', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const app = createServerApp(
        { ...server.app, preferences: new MissingUserPreferences(server.app.db), viewOptions: new MissingUserViewOptions(server.app.db) },
        { accessLog: () => undefined },
      );
      const headers = {
        cookie: alice.cookie,
        origin: server.origin,
        host: new URL(server.origin).host,
        'content-type': 'application/json',
      };
      const writes: [string, string, unknown][] = [
        ['PATCH', '/api/preferences', { theme: 'dark' }],
        ['PUT', '/api/preferences/views/categories', categories],
      ];
      for (const [method, path, body] of writes)
        await expectAnswer(
          await app.request(`${server.origin}${path}`, { method, headers, body: JSON.stringify(body) }),
          401,
          'signInRequired',
        );
    });
  });

  test('GET merges a stored object field by field over the defaults', async () => {
    await withServer(async (server) => {
      const alice = await member(server, 'alice');
      const stored = { ...dashboard, history: '36m', sections: { recentTransactions: false, comingUp: 'no' }, footer: true };
      await server.sql`
        insert into user_view_options (user_id, page, options, updated_at)
        values (${alice.userId}, 'dashboard', (${JSON.stringify(stored)}::text)::jsonb, now())`;
      const [row] = await server.sql`select jsonb_typeof(options) as kind from user_view_options where user_id = ${alice.userId}`;
      expect(row?.kind).toBe('object');
      expect(await readOptions(server, 'dashboard', alice.cookie)).toEqual({
        ...dashboard,
        history: '12m',
        sections: { recentTransactions: false, comingUp: true },
      });
    });
  });
});
