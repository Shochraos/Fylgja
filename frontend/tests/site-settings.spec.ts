import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { fixtureMe, fixturePreferences, type MeResponse } from './support/fixtures';
import { type MockApi, mockApi } from './support/mock-api';

// Site settings beyond the appearance: the Display switches and start page,
// each saved at once, the data export, and where a page load at `/` lands.

const signedIn = (preferences: Partial<MeResponse['preferences']> = {}): Partial<MockApi> => ({
  'GET /api/auth/me': () => ({ status: 200, json: { ...fixtureMe, preferences: { ...fixturePreferences, ...preferences } } }),
});

async function openSiteSettings(page: Page) {
  await page.goto('/settings/site');
  await expect(page.getByRole('heading', { name: 'Display' })).toBeVisible();
}

async function expectTitle(page: Page, title: string) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
}

const startPageSelect = (page: Page) => page.getByRole('combobox', { name: 'Start page' });

const switches = [
  { name: 'Hide amounts', key: 'hideAmounts' },
  { name: 'Compact tables', key: 'compactTables' },
] as const;

for (const { name, key } of switches) {
  test(`switching ${name} on saves it and the switch stays on`, async ({ page }) => {
    const api = await mockApi(page);
    await openSiteSettings(page);
    const control = page.getByRole('switch', { name });
    await expect(control).not.toBeChecked();
    // The unchecked track is drawn in `muted-foreground`, which the contrast check holds at 3:1 on a card.
    const [track, mutedForeground] = await control.evaluate((element) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--muted-foreground)';
      element.append(probe);
      const colours = [getComputedStyle(element).backgroundColor, getComputedStyle(probe).color];
      probe.remove();
      return colours;
    });
    expect(track).toBe(mutedForeground);
    await control.click();
    await expect(control).toBeChecked();
    await expect.poll(() => api.writes.map(({ path, body }) => [path, body])).toEqual([['/api/preferences', { [key]: true }]]);
    await page.waitForTimeout(200);
    await expect(control).toBeChecked();
  });

  test(`a failed ${name} save turns the switch back off and says why`, async ({ page }) => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mockApi(page, {
      'PATCH /api/preferences': async () => {
        await held;
        return { status: 400, json: { error: 'invalidRequest' } };
      },
    });
    await openSiteSettings(page);
    const control = page.getByRole('switch', { name });
    await control.click();
    await expect(control).toBeChecked();
    release();
    await expect(control).not.toBeChecked();
    await expect(page.getByRole('alert')).toHaveText(messageFor('invalidRequest'));
  });
}

test('saved display settings show on load', async ({ page }) => {
  await mockApi(page, signedIn({ hideAmounts: true, compactTables: true, startPage: 'forecast' }));
  await openSiteSettings(page);
  await expect(page.getByRole('switch', { name: 'Hide amounts' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Compact tables' })).toBeChecked();
  await expect(startPageSelect(page)).toHaveText('Forecast');
});

test('choosing Categories as the start page saves it', async ({ page }) => {
  const api = await mockApi(page);
  await openSiteSettings(page);
  await expect(startPageSelect(page)).toHaveText('Dashboard');
  await startPageSelect(page).click();
  await page.getByRole('option', { name: 'Categories' }).click();
  await expect(startPageSelect(page)).toHaveText('Categories');
  await expect.poll(() => api.writes.map(({ path, body }) => [path, body])).toEqual([['/api/preferences', { startPage: 'categories' }]]);
});

test('Export CSV downloads the bookings export', async ({ page }) => {
  await mockApi(page);
  await openSiteSettings(page);
  await expect(page.getByRole('heading', { name: 'Your data' })).toBeVisible();
  const link = page.getByRole('link', { name: 'Export CSV' });
  await expect(link).toHaveAttribute('href', '/api/export/bookings');
  await expect(link).toHaveAttribute('download');
});

test('a page load at / opens the start page; the Dashboard link stays on /', async ({ page }) => {
  await mockApi(page, signedIn({ startPage: 'categories' }));
  await page.goto('/');
  await expectTitle(page, 'Categories');
  await expect(page).toHaveURL((url) => url.pathname === '/categories');

  await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Dashboard' }).click();
  await expectTitle(page, 'Dashboard');
  await page.waitForTimeout(300);
  expect(new URL(page.url()).pathname).toBe('/');
  await expectTitle(page, 'Dashboard');
});

test('a page load elsewhere keeps its page, and the dashboard stays reachable', async ({ page }) => {
  await mockApi(page, signedIn({ startPage: 'forecast' }));
  await page.goto('/settings/site');
  await expectTitle(page, 'Settings');
  await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Dashboard' }).click();
  await expectTitle(page, 'Dashboard');
  await page.waitForTimeout(300);
  expect(new URL(page.url()).pathname).toBe('/');
});

test('a failed OIDC link at / stays on the dashboard to show why', async ({ page }) => {
  await mockApi(page, signedIn({ startPage: 'categories' }));
  await page.goto('/?error=identityInUse');
  await expectTitle(page, 'Dashboard');
  await expect(page.getByRole('alert')).toHaveText(messageFor('identityInUse'));
  await page.waitForTimeout(300);
  expect(new URL(page.url()).pathname).toBe('/');
});

test('the start page replaces / in the history', async ({ page }) => {
  await mockApi(page, signedIn({ startPage: 'forecast' }));
  await page.goto('/settings/site');
  await expectTitle(page, 'Settings');
  await page.goto('/');
  await expectTitle(page, 'Forecast');
  await page.goBack();
  await expectTitle(page, 'Settings');
  await expect(page).toHaveURL((url) => url.pathname === '/settings/site');
});
