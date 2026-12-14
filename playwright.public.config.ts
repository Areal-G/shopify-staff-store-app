import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { OUTBOUND_LOG } from './e2e/outbound-log';

// The public demo as it runs when hosted: the production build with DEMO_PUBLIC=true on a public address, its
// database in memory, and no Postgres, Shopify keys or database URL anywhere. The server writes every connection it
// opens to OUTBOUND_LOG (e2e/outbound-watch.mjs), and the tests check that nothing left it.
const port = Number(process.env.E2E_PUBLIC_PORT ?? 3101);

// Each run starts with an empty log. Test workers load this file too; only the main process clears it.
if (!process.env.TEST_WORKER_INDEX) {
  mkdirSync(path.dirname(OUTBOUND_LOG), { recursive: true });
  rmSync(OUTBOUND_LOG, { force: true });
}

export default defineConfig({
  testDir: './e2e',
  testMatch: /public-demo\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-public' }]] : 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${String(port)}`,
    viewport: { width: 1280, height: 860 },
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'public-demo', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node scripts/demo.mjs public',
    url: `http://127.0.0.1:${String(port)}/app`,
    env: {
      PORT: String(port),
      // A public address: demo mode refuses it unless DEMO_PUBLIC=true.
      SHOPIFY_APP_URL: 'http://demo.example.test',
      // Empty is unset: the public demo refuses to start next to any of these.
      DATABASE_URL: '',
      SHOPIFY_API_KEY: '',
      SHOPIFY_API_SECRET: '',
      DEMO_MODE: '',
      NODE_OPTIONS: '--import ./e2e/outbound-watch.mjs',
      OUTBOUND_LOG,
    },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
