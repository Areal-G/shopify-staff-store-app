import { defineConfig, devices } from '@playwright/test';

// End-to-end tests and screenshots run against the app in demo mode: a production build, the in-memory Admin
// API and their own database on the local Postgres (the demo resets it, so never the development one).
// Nothing talks to Shopify. The font comes from Shopify's CDN the first time and is then served from
// e2e/.cache (see e2e/fixtures.ts), so later runs work offline.
const port = Number(process.env.E2E_PORT ?? 3100);
const databaseUrl =
  process.env.E2E_DATABASE_URL ?? 'postgresql://staffstore:local-dev-only@127.0.0.1:5442/staffstore_e2e';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${String(port)}`,
    viewport: { width: 1280, height: 860 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'e2e',
      testMatch: /.*\.spec\.ts/,
      // The public demo has its own server and config: playwright.public.config.ts.
      testIgnore: [/screenshots\.spec\.ts/, /public-demo\.spec\.ts/],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'screenshots',
      testMatch: /screenshots\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
    },
  ],
  webServer: {
    command: 'node scripts/demo.mjs start',
    url: `http://127.0.0.1:${String(port)}/app`,
    env: { PORT: String(port), SHOPIFY_APP_URL: `http://127.0.0.1:${String(port)}`, DATABASE_URL: databaseUrl },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
