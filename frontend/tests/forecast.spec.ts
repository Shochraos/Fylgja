import { expect, type Page, test } from '@playwright/test';
import type { ForecastViewOptions } from '../src/lib/view-options';
import { defaultMockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The forecast page against the mocked API.

const ok = (json: unknown): MockReply => ({ status: 200, json });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const panelToggle = (page: Page) => page.getByRole('button', { name: 'Toggle page settings' });

/** Answers the forecast page's options the last write left, as the server does; other pages get the defaults. */
function storedForecastOptions(initial: ForecastViewOptions) {
  const store = { options: initial, reads: 0 };
  const defaultRead = defaultMockApi['GET /api/preferences/views/:page'];
  const defaultWrite = defaultMockApi['PUT /api/preferences/views/:page'];
  return {
    store,
    handlers: {
      'GET /api/preferences/views/:page': (request: MockRequest) => {
        if (request.params.page !== 'forecast') return defaultRead?.(request) ?? ok(null);
        store.reads += 1;
        return ok({ options: store.options });
      },
      'PUT /api/preferences/views/:page': (request: MockRequest) => {
        if (request.params.page !== 'forecast') return defaultWrite?.(request) ?? ok(null);
        store.options = request.body as ForecastViewOptions;
        return ok({ options: store.options });
      },
    },
  };
}

test('the panel toggle saves panelOpen in the forecast options, and a reload keeps the panel closed', async ({ page }) => {
  const stored = storedForecastOptions({ panelOpen: true, horizon: 12 });
  const api = await mockApi(page, stored.handlers);
  await page.goto('/forecast');
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => stored.store.reads).toBeGreaterThan(0);

  await panelToggle(page).click();
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(() => api.writes.map(({ method, path, body }) => ({ request: `${method} ${path}`, body })))
    .toEqual([{ request: 'PUT /api/preferences/views/forecast', body: { panelOpen: false, horizon: 12 } }]);

  const readsBefore = stored.store.reads;
  await page.reload();
  await expect.poll(() => stored.store.reads).toBeGreaterThan(readsBefore);
  await expect(panelToggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(panel(page)).toHaveCount(0);
});
