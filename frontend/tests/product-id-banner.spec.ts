import { expect, type Page, test } from '@playwright/test';
import { appRoutes } from './support/app-routes';
import { fixtureMemberMe, fixtureUser } from './support/fixtures';
import { adminSettingsApi, type MockApi, mockApi } from './support/mock-api';

// The shell's warning to admins while the instance has no FinTS product ID,
// against the mocked API: who sees it, where its link goes, how a save and a
// later read change it, and what the shell shows while the settings read waits
// or fails.

const text = 'Bank sync is not set up yet. Set the FinTS product ID.';
const phone = { width: 390, height: 900 };
const desktop = { width: 1440, height: 900 };

const banner = (page: Page) => page.getByRole('status').filter({ hasText: 'Bank sync is not set up yet.' });
const settingsLink = (page: Page) => page.getByRole('link', { name: 'Instance settings', exact: true });
const views = (page: Page) => page.getByRole('navigation', { name: 'Views' });
const accountMenu = (page: Page) => page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` });
const asMember: Partial<MockApi> = { 'GET /api/auth/me': () => ({ status: 200, json: fixtureMemberMe }) };

async function open(page: Page, path: string, title: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
}

/** The header's distance from the top of the page: 0 when nothing renders above it. */
async function headerTop(page: Page): Promise<number> {
  return page
    .locator('header')
    .first()
    .evaluate((header) => Math.round(header.getBoundingClientRect().top + window.scrollY));
}

/** Counts the page's reads of the instance settings. */
function countSettingsReads(page: Page): { readonly count: () => number } {
  let count = 0;
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/admin/settings') count += 1;
  });
  return { count: () => count };
}

/** Marks the document, so a later check can tell that no full page load happened in between. */
async function markDocument(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { productIdMark?: boolean }).productIdMark = true;
  });
}

const documentMarked = (page: Page) => page.evaluate(() => (window as unknown as { productIdMark?: boolean }).productIdMark === true);

test.describe('an admin on an instance without a product ID', () => {
  test('sees the banner on every page, with a link to the instance settings except there', async ({ page }) => {
    await mockApi(page, adminSettingsApi({ productId: null }).handlers);
    await page.setViewportSize(desktop);
    for (const { path, title } of appRoutes) {
      await open(page, path, title);
      await expect(banner(page), path).toHaveText(text);
      if (path === '/admin/instance') await expect(settingsLink(page), path).toHaveCount(0);
      else await expect(settingsLink(page), path).toHaveAttribute('href', '/admin/instance');
    }
  });

  test('the link opens the instance settings, where the banner stays without it', async ({ page }) => {
    await mockApi(page, adminSettingsApi({ productId: null }).handlers);
    await open(page, '/', 'Dashboard');
    await settingsLink(page).click();
    await expect(page).toHaveURL(/\/admin\/instance$/);
    await expect(page.getByRole('heading', { name: 'Bank access' })).toBeVisible();
    await expect(banner(page)).toHaveText(text);
    await expect(settingsLink(page)).toHaveCount(0);
  });

  test('saving an ID removes the banner without a reload, and a later read without one brings it back', async ({ page }) => {
    const settings = adminSettingsApi({ productId: null });
    await mockApi(page, settings.handlers);
    await page.setViewportSize(desktop);
    await open(page, '/admin/instance', 'Administration');
    await expect(banner(page)).toHaveText(text);
    await markDocument(page);

    const bank = page.getByRole('region', { name: 'Bank access' });
    await bank.getByLabel('FinTS product ID').fill('FT-Test_123');
    await bank.getByRole('button', { name: 'Save' }).click();
    await expect(banner(page)).toHaveCount(0);
    expect(await headerTop(page)).toBe(0);

    // The instance page cannot clear the ID; another admin's change reaches this page at its next read.
    await views(page).getByRole('link', { name: 'Dashboard' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
    settings.store({ productId: null });
    await accountMenu(page).click();
    await page.getByRole('menuitem', { name: 'Administration' }).click();
    await expect(page).toHaveURL(/\/admin\/instance$/);
    await expect(banner(page)).toHaveText(text);
    expect(await documentMarked(page)).toBe(true);
  });

  test('at 390 px the text wraps and the link stays on screen', async ({ page }) => {
    await mockApi(page, adminSettingsApi({ productId: null }).handlers);
    await page.setViewportSize(phone);
    await open(page, '/', 'Dashboard');
    await expect(banner(page)).toHaveText(text);
    await expect(settingsLink(page)).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('sits above the header and keeps one unchanged status across page changes', async ({ page }) => {
    await mockApi(page, adminSettingsApi({ productId: null }).handlers);
    await page.setViewportSize(desktop);
    await open(page, '/', 'Dashboard');
    await expect(banner(page)).toHaveText(text);
    const box = await banner(page).boundingBox();
    expect(box).not.toBeNull();
    expect(await headerTop(page)).toBeGreaterThan(box?.y ?? Number.POSITIVE_INFINITY);

    // Mark the region and count every change of its content: a page change must neither replace nor rewrite it.
    await banner(page).evaluate((region) => {
      const watched = window as unknown as { productIdChanges?: number };
      watched.productIdChanges = 0;
      region.setAttribute('data-test-mark', 'first');
      new MutationObserver((changes) => {
        watched.productIdChanges = (watched.productIdChanges ?? 0) + changes.length;
      }).observe(region, { childList: true, subtree: true, characterData: true });
    });
    await views(page).getByRole('link', { name: 'Categories' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Categories');
    await views(page).getByRole('link', { name: 'Forecast' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forecast');

    await expect(banner(page)).toHaveCount(1);
    await expect(banner(page)).toHaveText(text);
    await expect(banner(page)).toHaveAttribute('data-test-mark', 'first');
    expect(await page.evaluate(() => (window as unknown as { productIdChanges?: number }).productIdChanges)).toBe(0);
  });
});

test('a member never sees the banner and never reads the instance settings', async ({ page }) => {
  const reads = countSettingsReads(page);
  await mockApi(page, { ...asMember, ...adminSettingsApi({ productId: null }).handlers });
  for (const { path } of appRoutes) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }), path).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(banner(page), path).toHaveCount(0);
  }
  expect(reads.count()).toBe(0);
});

test('an admin on an instance with a product ID sees no banner', async ({ page }) => {
  await mockApi(page);
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/admin/settings');
  await open(page, '/', 'Dashboard');
  expect((await read).status()).toBe(200);
  await expect(banner(page)).toHaveCount(0);
  expect(await headerTop(page)).toBe(0);
});

test('nothing shows and no room is kept while the settings read waits', async ({ page }) => {
  let requested: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await mockApi(page, {
    'GET /api/admin/settings': () => {
      requested();
      return new Promise(() => {});
    },
  });
  await open(page, '/', 'Dashboard');
  await asked;
  await expect(banner(page)).toHaveCount(0);
  expect(await headerTop(page)).toBe(0);
});

test('nothing shows when the settings read fails', async ({ page }) => {
  await mockApi(page, { 'GET /api/admin/settings': () => ({ status: 500, json: { error: 'internalError' } }) });
  const read = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/admin/settings');
  await open(page, '/', 'Dashboard');
  expect((await read).status()).toBe(500);
  await expect(banner(page)).toHaveCount(0);
  expect(await headerTop(page)).toBe(0);
});
