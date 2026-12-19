import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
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
  expect(await htmlTag(request, 'a=1; fylgja_scheme=nord; b=2')).toContain('data-scheme="nord"');
  expect(await htmlTag(request, 'fylgja_scheme=rose-pine')).toContain('data-scheme="rose-pine"');
});

test('an unknown or malformed scheme cookie renders no scheme', async ({ request }) => {
  for (const cookie of [
    'fylgja_scheme=evil',
    'fylgja_scheme="nord"',
    'fylgja_scheme=nord%20',
    'fylgja_scheme=',
    'fylgja_scheme=Nord',
    'xfylgja_scheme=nord',
    'fylgja_scheme=evil; fylgja_scheme=nord',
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
  return (await page.context().cookies()).find((cookie) => cookie.name === 'fylgja_scheme')?.value;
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
      // The first save answers late; the second must not overtake it.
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

async function openSiteSettings(page: Page) {
  await page.goto('/settings/site');
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
}

const themeChoice = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name });
const schemeChoice = (page: Page, name: string) =>
  page.getByRole('radiogroup', { name: 'Colour scheme' }).getByRole('radio', { name: new RegExp(`^${name}\\b`) });

test('site settings show the saved theme and scheme', async ({ page }) => {
  await mockApi(page, signedIn({ theme: 'dark', colourScheme: 'gruvbox' }));
  await openSiteSettings(page);
  await expect(themeChoice(page, 'Dark')).toBeChecked();
  await expect(themeChoice(page, 'Light')).not.toBeChecked();
  await expect(schemeChoice(page, 'Gruvbox')).toBeChecked();
  await expect(page.getByRole('radiogroup', { name: 'Colour scheme' }).getByRole('radio')).toHaveCount(7);
  // An unchecked radio's ring is drawn in `muted-foreground`, which the contrast check holds at 3:1 on a card.
  const [ring, mutedForeground] = await themeChoice(page, 'Light').evaluate((radio) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--muted-foreground)';
    radio.append(probe);
    const colours = [getComputedStyle(radio).borderTopColor, getComputedStyle(probe).color];
    probe.remove();
    return colours;
  });
  expect(ring).toBe(mutedForeground);
});

test('choosing a scheme applies and saves it', async ({ page }) => {
  const api = await mockApi(page);
  await openSiteSettings(page);
  await schemeChoice(page, 'Nord').click();
  await expect(schemeChoice(page, 'Nord')).toBeChecked();
  await expect(html(page)).toHaveAttribute('data-scheme', 'nord');
  await expect.poll(() => schemeCookie(page)).toBe('nord');
  await expect.poll(() => api.writes.map(({ path, body }) => [path, body])).toEqual([['/api/preferences', { colourScheme: 'nord' }]]);
});

test('choosing a theme applies and saves it', async ({ page }) => {
  const api = await mockApi(page);
  await openSiteSettings(page);
  await expect(themeChoice(page, 'Same as device')).toBeChecked();
  await themeChoice(page, 'Dark').click();
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await expect.poll(() => api.writes.map(({ body }) => body)).toEqual([{ theme: 'dark' }]);
});

test('a failed save in site settings shows the message and goes back', async ({ page }) => {
  await mockApi(page, { 'PATCH /api/preferences': () => ({ status: 500, json: { error: 'internal' } }) });
  await openSiteSettings(page);
  await schemeChoice(page, 'Petrol').click();
  await expect(page.getByRole('alert')).toHaveText(messageFor('unknown'));
  await expect(schemeChoice(page, 'Mono')).toBeChecked();
  await expect(html(page)).toHaveAttribute('data-scheme', 'mono');
});

test('each scheme preview shows its own colours', async ({ page }) => {
  await mockApi(page);
  await openSiteSettings(page);
  const previews = page.locator('[data-slot="scheme-preview"]');
  await expect(previews).toHaveCount(7);
  const backgrounds = await previews.evaluateAll((elements) =>
    elements.map((element) => [element.getAttribute('data-scheme'), getComputedStyle(element).backgroundColor]),
  );
  expect(new Set(backgrounds.map(([scheme]) => scheme)).size).toBe(7);
  expect(new Set(backgrounds.map(([, colour]) => colour)).size).toBe(7);
});

test('a pending later change keeps the page on it while an earlier save answers', async ({ page }) => {
  let calls = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockApi(page, {
    ...signedIn({ theme: 'light' }),
    'PATCH /api/preferences': async ({ body }) => {
      calls += 1;
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 300));
      else await held;
      return { status: 200, json: { preferences: { ...fixturePreferences, theme: 'light', ...(body as object) } } };
    },
  });
  await openDashboard(page);
  await themeToggle(page).click();
  await themeToggle(page).click();
  // The first save has answered `dark` and the second is under way: the page stays on the second choice.
  await expect.poll(() => calls, { timeout: 5000 }).toBe(2);
  await page.waitForTimeout(200);
  expect((await html(page).getAttribute('class')) ?? '').not.toMatch(/\bdark\b/);
  release();
  await expect(themeToggle(page)).toHaveAccessibleName('Switch to dark theme');
});

test('two failed quick changes go back to the saved choice', async ({ page }) => {
  let calls = 0;
  let reads = 0;
  await mockApi(page, {
    // The server is gone after the first read: a reread of the account never answers.
    'GET /api/auth/me': async () => {
      reads += 1;
      if (reads > 1) await new Promise(() => {});
      return { status: 200, json: fixtureMe };
    },
    'PATCH /api/preferences': async () => {
      calls += 1;
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 300));
      return { status: 500, json: { error: 'internal' } };
    },
  });
  await openSiteSettings(page);
  await schemeChoice(page, 'Nord').click();
  await schemeChoice(page, 'Petrol').click();
  await expect.poll(() => calls, { timeout: 5000 }).toBe(2);
  await expect(page.getByRole('alert')).toHaveText(messageFor('unknown'));
  await expect(schemeChoice(page, 'Mono')).toBeChecked();
  await expect(html(page)).toHaveAttribute('data-scheme', 'mono');
  await expect.poll(() => schemeCookie(page)).toBe('mono');
});
