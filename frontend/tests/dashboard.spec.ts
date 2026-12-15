import { expect, type Page, test } from '@playwright/test';
import { fixtureCodeGroup, fixtureEmptyOverview, fixtureLogin, fixtureOverview, type OverviewResponse } from './support/fixtures';
import { type MockReply, mockApi } from './support/mock-api';

// The dashboard against the mocked API: the page-level states (loading, first
// run) and how it follows bank runs. The cards' own behaviour is tested per card.

const ok = (json: unknown): MockReply => ({ status: 200, json });

const main = (page: Page) => page.getByRole('main');
const loadingCards = (page: Page) => main(page).getByRole('status', { name: /, loading$/ });
const firstRunHeading = (page: Page) => page.getByRole('heading', { name: 'No bank connected yet' });

/** Serves `overview` and counts how often the page reads it. */
function countedOverview(overview: OverviewResponse) {
  let reads = 0;
  return {
    reads: () => reads,
    handler: (): MockReply => {
      reads += 1;
      return ok(overview);
    },
  };
}

test.describe('first run', () => {
  test('the first run shows one empty state with Add bank', async ({ page }) => {
    await mockApi(page, {
      'GET /api/bank-logins': () => ok({ logins: [] }),
      'GET /api/overview': () => ok(fixtureEmptyOverview),
    });
    await page.goto('/');

    await expect(firstRunHeading(page)).toBeVisible();
    // The empty state stands in for every card: no card heading is left.
    await expect(main(page).getByRole('heading')).toHaveText(['No bank connected yet']);
    await expect(loadingCards(page)).toHaveCount(0);

    await main(page).getByRole('button', { name: 'Add bank' }).click();
    await expect(page.getByRole('dialog', { name: 'Add a bank' })).toBeVisible();
  });

  test('a co-owner without a login is not in the first run', async ({ page }) => {
    const overview = countedOverview({ ...fixtureEmptyOverview, banks: [fixtureCodeGroup] });
    await mockApi(page, { 'GET /api/bank-logins': () => ok({ logins: [] }), 'GET /api/overview': overview.handler });
    await page.goto('/');

    await expect.poll(() => overview.reads()).toBeGreaterThan(0);
    await expect(loadingCards(page)).toHaveCount(0);
    await expect(firstRunHeading(page)).toHaveCount(0);
  });
});

test('a finished run refreshes the dashboard', async ({ page }) => {
  const run = { ended: false, loginReads: 0 };
  const overview = countedOverview(fixtureOverview);
  await mockApi(page, {
    'GET /api/bank-logins': () => {
      run.loginReads += 1;
      return ok({ logins: [fixtureLogin(run.ended ? 'synced' : 'syncing')] });
    },
    'GET /api/overview': overview.handler,
  });
  await page.goto('/');
  await expect(loadingCards(page)).toHaveCount(0);

  // The list polls while the run goes; the figures stay as they are until it ends.
  await expect.poll(() => run.loginReads, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  expect(overview.reads()).toBe(1);

  run.ended = true;
  await expect.poll(() => overview.reads(), { timeout: 10_000 }).toBe(2);
});
