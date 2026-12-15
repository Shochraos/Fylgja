import { expect, type Page, test } from '@playwright/test';
import { fixtureMemberMe, fixtureUser } from './support/fixtures';
import { type MockApi, type MockedApi, mockApi } from './support/mock-api';

// The admin pages: who reaches them, the instance settings and the user
// administration, against the mocked API.

const asMember: Partial<MockApi> = { 'GET /api/auth/me': () => ({ status: 200, json: fixtureMemberMe }) };

const accountMenu = (page: Page) => page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` });

async function expectNotFound(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
}

function adminRequests(api: MockedApi, requested: readonly string[]): readonly string[] {
  return [...api.writes.map(({ path }) => path), ...requested].filter((path) => path.startsWith('/api/admin/'));
}

/** Records the path of every API read the page makes. */
function recordReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) reads.push(pathname);
  });
  return reads;
}

test.describe('access', () => {
  test('a member has no Administration in the account menu', async ({ page }) => {
    await mockApi(page, asMember);
    await page.goto('/settings/profile');
    await accountMenu(page).click();
    await expect(page.getByRole('menuitem', { name: 'Site settings' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Administration' })).toHaveCount(0);
  });

  for (const path of ['/admin', '/admin/instance', '/admin/users']) {
    test(`a member opening ${path} gets the not-found page and no admin request`, async ({ page }) => {
      const reads = recordReads(page);
      const api = await mockApi(page, asMember);
      await page.goto(path);
      await expectNotFound(page);
      expect(adminRequests(api, reads)).toEqual([]);
    });
  }

  test('an admin opens Administration from the account menu on the instance settings', async ({ page }) => {
    await mockApi(page);
    await page.goto('/settings/profile');
    await accountMenu(page).click();
    await page.getByRole('menuitem', { name: 'Administration' }).click();
    await expect(page).toHaveURL(/\/admin\/instance$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Administration');
    await expect(page.getByRole('tab', { name: 'Instance settings' })).toHaveAttribute('aria-selected', 'true');
  });

  test('/admin opens the instance settings', async ({ page }) => {
    await mockApi(page);
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/admin\/instance$/);
  });

  test('an admin whose rights end mid-session gets the not-found page at the next admin answer', async ({ page }) => {
    let admin = true;
    await mockApi(page, {
      'GET /api/auth/me': () => ({ status: 200, json: admin ? { ...fixtureMemberMe, user: fixtureUser } : fixtureMemberMe }),
      'GET /api/admin/users': () => {
        admin = false;
        return { status: 403, json: { error: 'adminRequired' } };
      },
    });
    await page.goto('/admin/users');
    await expectNotFound(page);
  });
});
