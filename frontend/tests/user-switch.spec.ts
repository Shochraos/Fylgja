import { expect, type Page, test } from '@playwright/test';
import { fixtureMe, fixtureUser, type MeResponse } from './support/fixtures';
import { fixtureGoal, goalApi } from './support/goal-api';
import { categoryApi, defaultMockApi, type MockApi, type MockHandler, type MockReply, mockApi } from './support/mock-api';

// Two people take turns in one browser: nothing that a tab holds of the first one shows or acts for the second.

const goalName = 'Goal of the first user';
const ok = (json: unknown): MockReply => ({ status: 200, json });
const signedOut: MockReply = { status: 401, json: { error: 'signInRequired' } };
const serverError: MockReply = { status: 500, json: { error: 'internalError' } };

const first = fixtureUser;
const second: MeResponse['user'] = {
  ...fixtureUser,
  id: '5a1c0d7e-2b34-4c56-8d78-9e0f1a2b3c4d',
  username: 'testperson.beta',
  displayName: 'Testperson Beta',
};

interface Session {
  user: MeResponse['user'] | null;
}

const goalsOf = {
  [first.id]: goalApi({ goals: [fixtureGoal({ id: '1d000000-0000-4000-8000-0000000000aa', name: goalName })] }).handlers,
  [second.id]: goalApi({ goals: [] }).handlers,
};

/** The API of a browser whose cookie belongs to `session.user`; signing in always signs in the second user. */
function apiOf(session: Session, overrides: MockApi = {}): MockApi {
  const base: MockApi = {
    ...defaultMockApi,
    'GET /api/goals': (request) => goalsOf[session.user?.id ?? '']?.['GET /api/goals']?.(request) ?? signedOut,
    'GET /api/auth/me': () => ok({ ...fixtureMe, user: session.user }),
    ...overrides,
  };
  const isPublic = (key: string) => key === 'GET /api/setup' || key === 'GET /api/auth/options';
  const guarded = Object.entries(base).map(([key, handler]): [string, MockHandler] => [
    key,
    isPublic(key) || !key.startsWith('GET ') ? handler : (request) => (session.user === null ? signedOut : handler(request)),
  ]);
  return {
    ...Object.fromEntries(guarded),
    'POST /api/auth/logout': () => {
      session.user = null;
      return { status: 204 };
    },
    'POST /api/auth/login': () => {
      session.user = second;
      return ok({ user: second });
    },
  };
}

function heldAnswer() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, release: () => resolve() };
}

const menuOf = (page: Page, { displayName }: MeResponse['user']) => page.getByRole('button', { name: `Account menu for ${displayName}` });
const views = (page: Page) => page.getByRole('navigation', { name: 'Views' });
const cards = (page: Page) => page.locator('[data-card-id]');

async function switchUser(page: Page) {
  await menuOf(page, first).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
  await page.getByLabel('Username', { exact: true }).fill(second.username);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(menuOf(page, second)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
});

test('a message that names a goal of the first user is gone', async ({ page }) => {
  await mockApi(page, apiOf({ user: first }, { 'PATCH /api/goals/:id': () => serverError }));
  await page.goto('/goals');
  await page.getByRole('button', { name: `Actions for ${goalName}` }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  const messages = page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
  await expect(messages).toContainText(goalName);
  await switchUser(page);
  expect(await messages.count()).toBe(0);
});

test('a late answer to a save of the first user does not become the layout of the second', async ({ page }) => {
  const session: Session = { user: first };
  const late = heldAnswer();
  const answered = heldAnswer();
  const layout = { cards: [{ id: 'net-worth', type: 'netWorth', x: 0, y: 0, w: 4, step: 1 }], narrow: ['net-worth'] };
  const read = defaultMockApi['GET /api/preferences/views/:page'];
  await mockApi(
    page,
    apiOf(session, {
      'GET /api/preferences/views/:page': async (request) => {
        const reply = (await read?.(request)) ?? serverError;
        if (request.params.page !== 'dashboard' || session.user !== first) return reply;
        const answer = reply.json as { options: object };
        return ok({ ...answer, options: { ...answer.options, layout } });
      },
      'PUT /api/preferences/views/:page': async ({ body }) => {
        await late.opened;
        answered.release();
        return ok({ options: body });
      },
    }),
  );
  await page.goto('/');
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole('switch', { name: 'Compare with last month' }).click();
  await switchUser(page);
  await expect(cards(page)).toHaveCount(5);
  late.release();
  await answered.opened;
  await page.waitForTimeout(500);
  expect(await cards(page).count()).toBe(5);
});

test('a sorting run that the first user asked for tells the second one nothing', async ({ page }) => {
  const session: Session = { user: first };
  let asked = false;
  const sorting = defaultMockApi['GET /api/categories/sorting'];
  await mockApi(
    page,
    apiOf(session, {
      ...categoryApi().handlers,
      'GET /api/categories/sorting': async (request) => {
        const reply = (await sorting?.(request)) ?? serverError;
        return ok({ ...(reply.json as object), running: asked && session.user === first, set: 3 });
      },
      'POST /api/categories/sorting/run': () => {
        asked = true;
        return { status: 202 };
      },
    }),
  );
  await page.goto('/categories');
  const section = page.getByRole('complementary', { name: 'Page settings' }).getByRole('region', { name: 'Automatic categories' });
  await section.getByRole('button', { name: 'Sort older bookings' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sort', exact: true }).click();
  await expect(section.getByRole('button', { name: 'Sorting older bookings' })).toBeVisible();
  await switchUser(page);
  await views(page).getByRole('link', { name: 'Categories' }).click();
  await expect(section.getByRole('button', { name: 'Sort older bookings' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(
    await page
      .getByRole('region', { name: /^Notifications/ })
      .getByRole('listitem')
      .count(),
  ).toBe(0);
});

test('a tab that stayed open shows no goal of the first user while those of the second load', async ({ context, page: old }) => {
  const session: Session = { user: first };
  const held = heldAnswer();
  const api = apiOf(session, {
    'GET /api/goals': async (request) => {
      if (session.user === second) await held.opened;
      return goalsOf[session.user?.id ?? '']?.['GET /api/goals']?.(request) ?? signedOut;
    },
  });
  await mockApi(old, api);
  await old.goto('/goals');
  const goal = old.getByRole('main').getByRole('listitem').filter({ hasText: goalName });
  await expect(goal).toHaveCount(1);
  await views(old).getByRole('link', { name: 'Dashboard' }).click();
  await expect(old.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 1200 });
  await mockApi(other, api);
  await other.goto('/');
  await switchUser(other);
  await old.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(menuOf(old, second)).toBeVisible();
  await views(old).getByRole('link', { name: 'Goals' }).click();
  await expect(old.getByRole('heading', { level: 1 })).toHaveText('Goals');
  expect(await goal.count()).toBe(0);
  held.release();
});

test('reading the same user again keeps an unsaved form', async ({ page }) => {
  let reads = 0;
  await mockApi(
    page,
    apiOf(
      { user: first },
      {
        'GET /api/auth/me': () => {
          reads += 1;
          return ok(fixtureMe);
        },
      },
    ),
  );
  await page.goto('/goals');
  await page.getByRole('button', { name: 'Add goal' }).click();
  const name = page.getByRole('dialog').getByRole('textbox', { name: 'Name' });
  await name.fill('Unsaved');
  const before = reads;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => reads).toBeGreaterThan(before);
  await expect(name).toHaveValue('Unsaved');
});
