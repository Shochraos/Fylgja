import { defineConfig, devices } from '@playwright/test';

// The dev shell sets this when its Playwright browsers do not fit the pinned
// `@playwright/test`; the suite then refuses to run instead of failing obscurely.
const mismatch = process.env.FINANCE_TRACKER_PLAYWRIGHT_MISMATCH;
if (mismatch !== undefined && mismatch !== '') throw new Error(`Playwright version mismatch: ${mismatch}`);

const port = 4173;

// The Nix dev shell's Chromium has no fonts of its own; the shell names a font
// configuration for the test browser only. CI and other hosts use system fonts.
const fontconfig = process.env.FINANCE_TRACKER_PLAYWRIGHT_FONTCONFIG;
const launchOptions = fontconfig ? { env: { ...process.env, FONTCONFIG_FILE: fontconfig } } : {};

export default defineConfig({
  testDir: 'tests',
  forbidOnly: process.env.CI !== undefined,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}`, launchOptions },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'bun run --no-env-file tests/support/serve-built.ts',
    port,
    reuseExistingServer: false,
    env: { PORT: String(port) },
  },
});
