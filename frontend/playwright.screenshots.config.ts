import { defineConfig } from '@playwright/test';
import suite from './playwright.config';

// `bun run screenshots`: draws docs/screenshots with the test suite's browser,
// fonts and served production build, in one time zone on every machine.
export default defineConfig(suite, { testDir: 'tests/screenshots', testMatch: 'pages.ts', use: { timezoneId: 'Europe/Berlin' } });
