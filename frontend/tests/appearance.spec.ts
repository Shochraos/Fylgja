import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { fixtureMe, fixturePreferences, type MeResponse } from './support/fixtures';
import { type MockApi, mockApi } from './support/mock-api';

// Theme and colour scheme: the page server renders the scheme cookie on the
// first paint, and the app keeps theme, scheme and cookie in line with the
// account's preferences.

async function htmlTag(request: APIRequestContext, cookie?: string): Promise<string> {
  const response = await request.get('/sign-in', cookie === undefined ? {} : { headers: { Cookie: cookie } });
  expect(response.status()).toBe(200);
  const tag = (await response.text()).match(/<html[^>]*>/)?.[0];
  if (tag === undefined) throw new Error('The page has no <html> tag.');
  return tag;
}

test("page HTML carries the cookie's scheme", async ({ request }) => {
  expect(await htmlTag(request, 'a=1; ft_scheme=nord; b=2')).toContain('data-scheme="nord"');
  expect(await htmlTag(request, 'ft_scheme=rose-pine')).toContain('data-scheme="rose-pine"');
});

test('an unknown or malformed scheme cookie renders no scheme', async ({ request }) => {
  for (const cookie of [
    'ft_scheme=evil',
    'ft_scheme="nord"',
    'ft_scheme=nord%20',
    'ft_scheme=',
    'ft_scheme=Nord',
    'xft_scheme=nord',
    'ft_scheme=evil; ft_scheme=nord',
  ]) {
    expect(await htmlTag(request, cookie), cookie).not.toContain('data-scheme');
  }
  expect(await htmlTag(request)).not.toContain('data-scheme');
});

const signedIn = (preferences: Partial<MeResponse['preferences']> = {}): Partial<MockApi> => ({
  'GET /api/auth/me': () => ({ status: 200, json: { ...fixtureMe, preferences: { ...fixturePreferences, ...preferences } } }),
});

const themeToggle = (page: Page) => page.getByRole('button', { name: /^Switch to (dark|light) theme$/ });
const html = (page: Page) => page.locator('html');

async function schemeCookie(page: Page): Promise<string | undefined> {
  return (await page.context().cookies()).find((cookie) => cookie.name === 'ft_scheme')?.value;
}

async function openDashboard(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
}

test('stored preferences apply on load', async ({ page }) => {
  await mockApi(page, signedIn({ theme: 'dark', colourScheme: 'nord' }));
  await openDashboard(page);
  await expect(html(page)).toHaveAttribute('data-scheme', 'nord');
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await expect.poll(() => schemeCookie(page)).toBe('nord');
});

test('header toggle switches to dark and saves the theme', async ({ page }) => {
  const api = await mockApi(page, signedIn({ theme: 'light' }));
  await openDashboard(page);
  await expect(themeToggle(page)).toHaveAccessibleName('Switch to dark theme');
  await themeToggle(page).click();
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await expect(themeToggle(page)).toHaveAccessibleName('Switch to light theme');
  await expect.poll(() => api.writes.map(({ path, body }) => [path, body])).toEqual([['/api/preferences', { theme: 'dark' }]]);
});

test('header toggle on a dark device that the account follows switches to light', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const api = await mockApi(page, signedIn({ theme: 'system' }));
  await openDashboard(page);
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await themeToggle(page).click();
  await expect(html(page)).not.toHaveClass(/\bdark\b/);
  await expect.poll(() => api.writes.map(({ body }) => body)).toEqual([{ theme: 'light' }]);
});

test('a failed header toggle goes back', async ({ page }) => {
  let release: () => void = () => {};
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockApi(page, {
    ...signedIn({ theme: 'light' }),
    'PATCH /api/preferences': async () => {
      await answered;
      return { status: 500, json: { error: 'internal' } };
    },
  });
  await openDashboard(page);
  await themeToggle(page).click();
  await expect(html(page)).toHaveClass(/\bdark\b/);
  release();
  await expect(html(page)).not.toHaveClass(/\bdark\b/);
  await expect(themeToggle(page)).toHaveAccessibleName('Switch to dark theme');
});

test('the later of two quick changes wins', async ({ page }) => {
  let calls = 0;
  let answered = 0;
  const api = await mockApi(page, {
    ...signedIn({ theme: 'light' }),
    'PATCH /api/preferences': async ({ body }) => {
      calls += 1;
      // The first save answers late, after the second one.
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 500));
      answered += 1;
      return { status: 200, json: { preferences: { ...fixturePreferences, theme: 'light', ...(body as object) } } };
    },
  });
  await openDashboard(page);
  await themeToggle(page).click();
  await expect(themeToggle(page)).toHaveAccessibleName('Switch to light theme');
  await themeToggle(page).click();
  await expect.poll(() => answered, { timeout: 5000 }).toBe(2);
  expect(api.writes.map(({ body }) => body)).toEqual([{ theme: 'dark' }, { theme: 'light' }]);
  // Let the page handle the last answer, then read its state once.
  await page.waitForTimeout(300);
  expect((await html(page).getAttribute('class')) ?? '').not.toMatch(/\bdark\b/);
  await expect(themeToggle(page)).toHaveAccessibleName('Switch to dark theme');
});

test('sign-out keeps the scheme on the sign-in page', async ({ page }) => {
  await mockApi(page, signedIn({ colourScheme: 'petrol' }));
  await openDashboard(page);
  await expect.poll(() => schemeCookie(page)).toBe('petrol');
  await page.getByRole('button', { name: /^Account menu for / }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await page.reload();
  await expect(html(page)).toHaveAttribute('data-scheme', 'petrol');
});
