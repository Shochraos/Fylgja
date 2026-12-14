import { defineConfig, devices } from '@playwright/test';

// The dev shell sets this when its Playwright browsers do not fit the pinned
// `@playwright/test`; the suite then refuses to run instead of failing obscurely.
const mismatch = process.env.FINANCE_TRACKER_PLAYWRIGHT_MISMATCH;
if (mismatch !== undefined && mismatch !== '') throw new Error(`Playwright version mismatch: ${mismatch}`);

const port = 4173;

export default defineConfig({
  testDir: 'tests',
  forbidOnly: process.env.CI !== undefined,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}` },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'bun run --no-env-file tests/support/serve-built.ts',
    port,
    reuseExistingServer: false,
    env: { PORT: String(port) },
  },
});
