import { defineConfig, devices } from '@playwright/test';

// End-to-end tests and screenshots run against the app in demo mode: a production build, the fake Admin
// API and the local Postgres. Nothing talks to Shopify. Polaris and the fonts come from Shopify's CDN the
// first time and are then served from e2e/.cache (see e2e/fixtures.ts), so later runs work offline.
const port = Number(process.env.E2E_PORT ?? 3100);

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
    baseURL: `http://localhost:${String(port)}`,
    viewport: { width: 1280, height: 860 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'e2e',
      testMatch: /.*\.spec\.ts/,
      testIgnore: /screenshots\.spec\.ts/,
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
    url: `http://localhost:${String(port)}/app`,
    env: { PORT: String(port), SHOPIFY_APP_URL: `http://localhost:${String(port)}` },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
