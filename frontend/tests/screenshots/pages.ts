import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import {
  fixtureCashBalance,
  fixtureCategories,
  fixtureCodeGroup,
  fixtureEntries,
  fixtureForecastDays,
  fixtureForecastUpcoming,
  fixtureLoginGroup,
  fixtureMe,
  fixtureOverview,
  fixtureUser,
  type OverviewResponse,
} from '../support/fixtures';
import { forecastModelApi } from '../support/forecast-model-api';
import { fixtureGoals } from '../support/goal-api';
import { type GoalTagFixture, taggingApi } from '../support/goal-tagging-api';
import { forecastApi, type MockApi, type MockReply, mockApi } from '../support/mock-api';
import { sortingApi } from '../support/sorting-api';

// Draws the pictures in docs/screenshots: every page against the mocked API on
// a fixed day, so a run changes a picture only when the page changed.
// `bun run screenshots` runs this file; the test suite does not. A new page
// belongs in `pages` and in docs/screenshots/README.md.

const folder = fileURLToPath(new URL('../../../docs/screenshots/', import.meta.url));

// Monday 14 December 2026, 10:00 in Berlin: the day the fixtures' balances, history and newest entries are from.
const now = new Date('2026-12-14T10:00:00+01:00');
const today = '2026-12-14';
const thisMonth = today.slice(0, 7);

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

const ok = (json: unknown): MockReply => ({ status: 200, json });

const loginGroup = fixtureLoginGroup();
const everyday = loginGroup.items.find((item) => item.kind === 'account');

/** The fixture overview with the joint account read together with the login's, so no card warns about missing days. */
const syncedOverview: OverviewResponse = {
  ...fixtureOverview,
  banks: [
    loginGroup,
    {
      ...fixtureCodeGroup,
      lastCompleteSync: loginGroup.lastCompleteSync,
      items: fixtureCodeGroup.items.map((item) => {
        if (item.kind !== 'account' || item.balance === null || !everyday?.balance) return item;
        const { through, lastCompleteSync } = everyday;
        return { ...item, through, lastCompleteSync, balance: { ...item.balance, observedAt: everyday.balance.observedAt } };
      }),
    },
  ],
};

/** This month's bookings called `description` under `value`, by ID. */
const bookingsCalled = <T>(description: string, value: T): Record<string, T> =>
  Object.fromEntries(
    fixtureEntries({ from: `${thisMonth}-01`, to: `${thisMonth}-31` }, today).flatMap((entry) =>
      entry.kind === 'booked' && entry.description === description ? [[entry.id, value]] : [],
    ),
  );

/** The interest on the savings account, tagged to the goal on it, so the transactions table shows a goal. */
const bicycle = fixtureGoals.find(({ name }) => name === 'Bicycle');
const interestTag: Record<string, GoalTagFixture> =
  bicycle === undefined ? {} : bookingsCalled('Interest Alpha Savings Account', { id: bicycle.id, source: 'user' });

/** The reads whose default answers follow the real date, held to the fixed day, and the synced overview. */
const onFixedDay: MockApi = {
  'GET /api/overview': () => ok(syncedOverview),
  ...forecastApi({ today }).handlers,
  ...taggingApi({ today, goals: fixtureGoals, tags: interestTag }).handlers,
  'GET /api/cash-balance': ({ query }) => ok(fixtureCashBalance(query.month ?? thisMonth, today)),
  'GET /api/forecast/days': ({ query }) => ok(fixtureForecastDays(query.month ?? thisMonth, today)),
  'GET /api/forecast/upcoming': () => ok(fixtureForecastUpcoming(today)),
};

const categoryId = (name: string) => fixtureCategories.categories.find((category) => category.name === name)?.id ?? '';

/** The Categories page after a sorting run: one category set for a known payee, and one suggested. */
const sorting = sortingApi({
  today,
  sorted: {
    set: bookingsCalled('Rent December', { categoryId: categoryId('Housing'), source: 'payee' as const }),
    suggested: bookingsCalled('Testkino Ticket', categoryId('Eating out')),
  },
});
const sortedCategories: MockApi = {
  ...sorting.handlers,
  ...taggingApi({ today, goals: fixtureGoals, tags: interestTag, categories: sorting.categories }).handlers,
};

const signedOut: MockApi = { 'GET /api/auth/me': () => ({ status: 401, json: { error: 'signInRequired' } }) };

interface PageShot {
  /** The picture's file name without `.png`. */
  readonly file: string;
  readonly path: string;
  /** The page's `h1`. */
  readonly title: string;
  /** Answers that differ from the signed-in fixture admin's. */
  readonly api?: MockApi;
}

const pages: readonly PageShot[] = [
  { file: 'sign-in', path: '/sign-in', title: 'Sign in', api: signedOut },
  {
    file: 'setup',
    path: '/setup',
    title: 'Create the first admin account',
    api: { ...signedOut, 'GET /api/setup': () => ok({ needed: true }) },
  },
  {
    file: 'register',
    path: '/register',
    title: 'Create an account',
    api: { ...signedOut, 'GET /api/auth/options': () => ok({ registration: true, oidc: null }) },
  },
  {
    file: 'change-password',
    path: '/change-password',
    title: 'Change password',
    api: { 'GET /api/auth/me': () => ok({ ...fixtureMe, user: { ...fixtureUser, mustChangePassword: true } }) },
  },
  { file: 'dashboard', path: '/', title: 'Dashboard' },
  { file: 'categories', path: '/categories', title: 'Categories', api: sortedCategories },
  // With several monthly payments; the default fixture lists only the salary.
  { file: 'forecast', path: '/forecast', title: 'Forecast', api: forecastModelApi({ today }).handlers },
  { file: 'goals', path: '/goals', title: 'Goals' },
  { file: 'settings-profile', path: '/settings/profile', title: 'Settings' },
  { file: 'settings-site', path: '/settings/site', title: 'Settings' },
  { file: 'settings-banks', path: '/settings/banks', title: 'Settings' },
  { file: 'admin-instance', path: '/admin/instance', title: 'Administration' },
  { file: 'admin-users', path: '/admin/users', title: 'Administration' },
];

/** Opens the page and waits until it has loaded its data and fonts and the card grid has placed its cards. */
async function open(page: Page, { path, title, api }: PageShot) {
  await page.clock.setFixedTime(now);
  await mockApi(page, { ...onFixedDay, ...api });
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await page.waitForLoadState('networkidle');
  await settled(page);
}

async function settled(page: Page) {
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await expect(page.locator('.react-grid-layout.invisible')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** The height that shows the whole page and, beside it, the whole docked panel, which scrolls on its own. */
function fullHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const panel = document.querySelector('#page-panel');
    const panelBottom = panel === null ? 0 : panel.getBoundingClientRect().top + window.scrollY + panel.scrollHeight;
    return Math.ceil(Math.max(document.documentElement.scrollHeight, panelBottom));
  });
}

const save = (page: Page, file: string) => page.screenshot({ path: `${folder}${file}.png` });

/** Saves the whole page at desktop width. */
async function saveWhole(page: Page, shot: PageShot) {
  await open(page, shot);
  // A viewport as high as the page instead of `fullPage`: the sidebar and the docked panel then reach the bottom.
  await page.setViewportSize({ width: desktop.width, height: await fullHeight(page) });
  await settled(page);
  await save(page, shot.file);
}

test.describe('at desktop width', () => {
  test.use({ viewport: desktop });

  for (const shot of pages) test(shot.file, ({ page }) => saveWhole(page, shot));
});

test.describe('in dark mode', () => {
  // The fixture account's theme is "Same as device".
  test.use({ viewport: desktop, colorScheme: 'dark' });

  test('dashboard-dark', ({ page }) => saveWhole(page, { file: 'dashboard-dark', path: '/', title: 'Dashboard' }));
});

test.describe('at phone width', () => {
  test.use({ viewport: phone, deviceScaleFactor: 2 });

  test('dashboard-phone', async ({ page }) => {
    await open(page, { file: 'dashboard-phone', path: '/', title: 'Dashboard' });
    await save(page, 'dashboard-phone');
  });
});
