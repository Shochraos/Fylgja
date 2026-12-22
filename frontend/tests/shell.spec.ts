import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { gridColumns, pageCardType } from '../src/lib/card-layout/card-types';
import type { CardLayout, ViewPage } from '../src/lib/view-options';
import { appRoutes } from './support/app-routes';
import { brandMarkPath } from './support/brand-mark';
import { fixtureBookingAccounts, fixtureLogin, fixtureLoginLabel, fixtureMe, fixtureUser } from './support/fixtures';
import { adminSettingsApi, fixtureDefaultLayouts, type MockApi, mockApi } from './support/mock-api';
import { type LayoutCard, storedViews } from './support/stored-views';

// The app shell against the mocked API: sidebar, header, page panel and routes
// at three viewport widths (docs/frontend.md), keyboard reach, and what any later
// call answering a session reason does to a signed-in user.

const phone = { width: 390, height: 900 };
const tablet = { width: 820, height: 900 };
const desktop = { width: 1440, height: 900 };

const routes = appRoutes;

const signedOut = { status: 401, json: { error: 'signInRequired' } } as const;

async function open(page: Page, path: string, title: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
}

const views = (page: Page) => page.getByRole('navigation', { name: 'Views' });
const navigationToggle = (page: Page) => page.getByRole('button', { name: 'Toggle navigation' });
const panelToggle = (page: Page) => page.getByRole('button', { name: 'Toggle page settings' });
const syncButton = (page: Page) => page.getByRole('button', { name: /^Sync: / });
const accountMenu = (page: Page) => page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` });

async function widthOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('The element has no box.');
  return Math.round(box.width);
}

async function hasFocusIndicator(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const outline = style.outlineStyle !== 'none' && style.outlineWidth !== '0px';
    return outline || style.boxShadow !== 'none';
  });
}

test('sidebar is a sheet below 768, a rail at 820, expanded at 1440', async ({ page }) => {
  await mockApi(page);

  await page.setViewportSize(phone);
  await open(page, '/', 'Dashboard');
  await expect(views(page)).toBeHidden();
  await navigationToggle(page).click();
  const sheet = page.getByRole('dialog', { name: 'Main navigation' });
  await expect(sheet.getByRole('link', { name: 'Dashboard' })).toBeVisible();
  expect(await widthOf(sheet)).toBe(288);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  await page.setViewportSize(tablet);
  await open(page, '/', 'Dashboard');
  await expect(views(page).getByRole('link', { name: 'Dashboard' })).toBeVisible();
  expect(await widthOf(page.locator('[data-slot="sidebar-container"]'))).toBe(56);
  expect(await widthOf(views(page).getByText('Dashboard', { exact: true }))).toBeLessThanOrEqual(1);

  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');
  expect(await widthOf(page.locator('[data-slot="sidebar-container"]'))).toBe(256);
  expect(await widthOf(views(page).getByText('Dashboard', { exact: true }))).toBeGreaterThan(20);
  await expect(views(page).getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
});

test('right panel is a sheet below 1280 and docked at 1440', async ({ page }) => {
  await mockApi(page);
  const docked = page.getByRole('complementary', { name: 'Page settings' });

  for (const size of [phone, tablet]) {
    await page.setViewportSize(size);
    await open(page, '/', 'Dashboard');
    await expect(docked).toBeHidden();
    await panelToggle(page).click();
    const sheet = page.getByRole('dialog', { name: 'Page settings' });
    await expect(sheet).toBeVisible();
    expect(await widthOf(sheet)).toBe(320);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  }

  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');
  await expect(docked).toBeVisible();
  expect(await widthOf(docked)).toBe(320);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await open(page, '/settings/profile', 'Settings');
  await expect(panelToggle(page)).toHaveCount(0);
  await expect(docked).toHaveCount(0);
});

test('header sync menu hidden at 390, visible at 820', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize(phone);
  await open(page, '/', 'Dashboard');
  await expect(syncButton(page)).toBeHidden();
  await page.setViewportSize(tablet);
  await expect(syncButton(page)).toBeVisible();
});

test('no horizontal overflow at 390', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize(phone);
  for (const { path, title } of routes) {
    await open(page, path, title);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('one h1 per route with the page title', async ({ page }) => {
  await mockApi(page);
  for (const { path, title } of routes) {
    await open(page, path, title);
    await expect(page.locator('h1'), path).toHaveCount(1);
  }
});

test('/settings redirects to /settings/profile and the active tab follows the URL', async ({ page }) => {
  await mockApi(page);
  await page.goto('/settings');
  await expect(page).toHaveURL((url) => url.pathname === '/settings/profile');
  await expect(page.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('tab', { name: 'Site settings' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/site');
  await expect(page.getByRole('tab', { name: 'Site settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'false');

  await open(page, '/settings/banks', 'Settings');
  await expect(page.getByRole('tab', { name: 'Banks and sync' })).toHaveAttribute('aria-selected', 'true');
});

test('keyboard reaches every header and sidebar control in order at 1440', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');
  await expect(syncButton(page)).toBeVisible();

  const controls = [
    page.getByRole('link', { name: 'Skip to content' }),
    views(page).getByRole('link', { name: 'Dashboard' }),
    views(page).getByRole('link', { name: 'Categories' }),
    views(page).getByRole('link', { name: 'Forecast' }),
    views(page).getByRole('link', { name: 'Goals' }),
    page.getByRole('link', { name: 'Settings', exact: true }),
    navigationToggle(page),
    syncButton(page),
    page.getByRole('button', { name: 'Switch to dark theme' }),
    panelToggle(page),
    accountMenu(page),
  ];
  for (const control of controls) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
    expect(await hasFocusIndicator(control)).toBe(true);
  }
});

for (const sheet of [
  { name: 'Main navigation', trigger: navigationToggle },
  { name: 'Page settings', trigger: panelToggle },
]) {
  test(`${sheet.name} sheet traps focus and returns it at 390`, async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize(phone);
    await open(page, '/', 'Dashboard');
    const trigger = sheet.trigger(page);
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: sheet.name });
    await expect(dialog).toBeVisible();
    for (let step = 0; step < 20; step += 1) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}

test('panel toggle on / writes panelOpen', async ({ page }) => {
  const api = await mockApi(page);
  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');
  const docked = page.getByRole('complementary', { name: 'Page settings' });
  await expect(docked).toBeVisible();

  await panelToggle(page).click();

  await expect(docked).toBeHidden();
  await expect.poll(() => api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['PUT /api/preferences/views/dashboard']);
  const [write] = api.writes;
  expect(write?.headers['content-type']).toBe('application/json');
  // A save that does not touch the layout keeps `null`, so the page keeps following the default layout.
  expect(write?.body).toMatchObject({ panelOpen: false, history: '12m', layout: null });
});

test('user menu links to the three settings tabs and signs out', async ({ page }) => {
  const session = { signedIn: true };
  const api = await mockApi(page, {
    'GET /api/auth/me': () => (session.signedIn ? { status: 200, json: fixtureMe } : signedOut),
    'POST /api/auth/logout': () => {
      session.signedIn = false;
      return { status: 204 };
    },
  });
  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');

  for (const [item, path] of [
    ['Profile', '/settings/profile'],
    ['Site settings', '/settings/site'],
    ['Banks and sync', '/settings/banks'],
  ] as const) {
    await accountMenu(page).click();
    await page.getByRole('menuitem', { name: item }).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(page.getByRole('tab', { name: item })).toHaveAttribute('aria-selected', 'true');
  }

  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/sign-in');
  const logout = api.writes.find(({ path }) => path === '/api/auth/logout');
  expect(logout?.method).toBe('POST');
  expect(logout?.headers['content-type']).toBe('application/json');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
});

// Registration and OIDC on, answered a moment late, so the read is still in
// flight while the session data is dropped.
const openSignInOptions: MockApi = {
  'GET /api/auth/options': async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { status: 200, json: { registration: true, oidc: { label: 'Example ID' } } };
  },
};

async function expectSignInOptions(page: Page) {
  await expect(page).toHaveURL((url) => url.pathname === '/sign-in');
  await expect(page.getByRole('link', { name: 'Sign in with Example ID' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create account' })).toBeVisible();
}

test('sign-out keeps the sign-in options', async ({ page }) => {
  const session = { signedIn: true };
  await mockApi(page, {
    ...openSignInOptions,
    'GET /api/auth/me': () => (session.signedIn ? { status: 200, json: fixtureMe } : signedOut),
    'POST /api/auth/logout': () => {
      session.signedIn = false;
      return { status: 204 };
    },
  });
  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');

  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();

  await expectSignInOptions(page);
});

test('signInRequired mid-session keeps the sign-in options', async ({ page }) => {
  await mockApi(page, { ...openSignInOptions, 'GET /api/bank-logins': () => signedOut });
  await page.goto('/');
  await expectSignInOptions(page);
});

test('a failed sign-out shows the fixed message and stays signed in', async ({ page }) => {
  const api = await mockApi(page, { 'POST /api/auth/logout': () => ({ status: 500, json: { error: 'internalError' } }) });
  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');

  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();

  await expect(page.getByRole('menu').getByRole('alert')).toHaveText(messageFor('internalError'));
  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['POST /api/auth/logout']);
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
  await expect(accountMenu(page)).toBeVisible();
});

test('passwordChangeRequired on a later call sends to /change-password', async ({ page }) => {
  await mockApi(page, { 'GET /api/bank-logins': () => ({ status: 403, json: { error: 'passwordChangeRequired' } }) });
  await page.goto('/');
  await expect(page).toHaveURL((url) => url.pathname === '/change-password');
});

test('signInRequired mid-session sends to /sign-in with redirect back', async ({ page }) => {
  const session = { signedIn: true, ended: false };
  const overrides: MockApi = {
    'GET /api/auth/me': () => (session.signedIn ? { status: 200, json: fixtureMe } : signedOut),
    // The session ends at the first bank-logins read; every call fails until the user signs in again.
    'GET /api/bank-logins': () => {
      if (!session.ended) {
        session.ended = true;
        session.signedIn = false;
      }
      return session.signedIn ? { status: 200, json: { logins: [fixtureLogin('synced')] } } : signedOut;
    },
    'POST /api/auth/login': () => {
      session.signedIn = true;
      return { status: 200, json: { user: fixtureUser } };
    },
  };
  await mockApi(page, overrides);
  await page.goto('/categories');
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === '/sign-in?redirect=%2Fcategories');

  await page.getByLabel('Username', { exact: true }).fill(fixtureUser.username);
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await expect(page).toHaveURL((url) => url.pathname === '/categories');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Categories');
});

test('SSR HTML of every route holds no fixture user data', async ({ request }) => {
  const [account] = fixtureLogin('synced').accounts;
  for (const { path } of routes) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    for (const secret of [fixtureUser.displayName, fixtureUser.username, fixtureLoginLabel, account?.displayName, account?.iban]) {
      if (secret !== undefined) expect(html, path).not.toContain(secret);
    }
  }
});

test('no CSP violation on every route', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  await mockApi(page);
  for (const { path, title } of routes) {
    await open(page, path, title);
    await page.waitForLoadState('networkidle');
  }
  expect(violations).toEqual([]);
});

test('the shell checks hold while the product ID banner shows', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  await mockApi(page, adminSettingsApi({ productId: null }).handlers);
  await page.setViewportSize(phone);
  for (const { path, title } of routes) {
    await open(page, path, title);
    await expect(page.getByRole('status').filter({ hasText: 'Bank sync is not set up yet.' }), path).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('h1'), path).toHaveCount(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  expect(violations).toEqual([]);
});

/** The default layout of `page` plus `extra`, each card at its type's narrowest width and smallest size, packed row by row. */
function narrowestLayout(page: ViewPage, extra: readonly LayoutCard[] = []): CardLayout {
  let x = 0;
  let y = 0;
  const cards = [...fixtureDefaultLayouts[page].cards, ...extra].map((card) => {
    const w = pageCardType(page, card.type)?.widths.min ?? gridColumns;
    if (x + w > gridColumns) {
      x = 0;
      y += 1;
    }
    const placed = { ...card, x, y, w, step: 0 };
    x += w;
    return placed;
  });
  return { cards, narrow: cards.map(({ id }) => id) } as CardLayout;
}

const [everyday] = fixtureBookingAccounts;
if (everyday === undefined) throw new Error('The fixture lists a booking account.');
const accountCard: LayoutCard = { id: 'account-1', type: 'account', x: 0, y: 0, w: 5, step: 1, account: everyday.id };

/** The card pages with their narrowest layouts, and a card each must show, so its checks cover it. */
const narrowestPages = [
  { path: '/', title: 'Dashboard', layout: narrowestLayout('dashboard', [accountCard]), shows: everyday.displayName },
  { path: '/categories', title: 'Categories', layout: narrowestLayout('categories'), shows: 'Transactions' },
  { path: '/forecast', title: 'Forecast', layout: narrowestLayout('forecast'), shows: 'Month by month' },
] as const;

test('the shell checks hold with every card at its narrowest width and smallest size', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  await mockApi(
    page,
    storedViews({ dashboard: narrowestPages[0].layout, categories: narrowestPages[1].layout, forecast: narrowestPages[2].layout }),
  );
  const main = page.getByRole('main');

  for (const size of [phone, desktop]) {
    await page.setViewportSize(size);
    for (const { path, title, layout, shows } of narrowestPages) {
      await open(page, path, title);
      await page.waitForLoadState('networkidle');
      await expect(main.getByRole('status', { name: /, loading$/ }), path).toHaveCount(0);
      await expect(main.locator('[data-card-id]'), path).toHaveCount(layout.cards.length);
      await expect(main.getByRole('region', { name: shows, exact: true }), path).toBeVisible();
      await expect(page.locator('h1'), path).toHaveCount(1);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} at ${size.width}`).toBeLessThanOrEqual(0);
      const overflowing = await main
        .locator('[data-card-id]')
        .evaluateAll((items) =>
          items.filter((item) => item.scrollWidth > item.clientWidth).map((item) => item.getAttribute('data-card-id')),
        );
      expect(overflowing, `${path} at ${size.width}`).toEqual([]);
    }
  }
  expect(violations).toEqual([]);
});

test('an unknown path shows the page-not-found screen', async ({ page }) => {
  await mockApi(page, { 'GET /api/auth/me': () => signedOut });
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
  await expect(page.getByRole('link', { name: 'Go to the dashboard' })).toHaveAttribute('href', '/');
});

test('the sidebar shows the brand mark beside the name', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize(desktop);
  await open(page, '/', 'Dashboard');
  const header = page.locator('[data-slot="sidebar-header"]');
  await expect(header.getByText('Fylgja', { exact: true })).toBeVisible();
  await expect(header.locator('[data-slot="brand-mark"]')).toBeVisible();
  await expect(header.locator('[data-slot="brand-mark"] path')).toHaveAttribute('d', brandMarkPath);
});
