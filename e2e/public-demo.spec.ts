// The public demo (DEMO_PUBLIC=true) in a browser, against the production build on a public address with its
// database in memory: every page opens, a change shows up, Settings' reset brings the sample shop back, and the
// server opens no connection to anything outside itself. Run with `npm run test:e2e:public`.
import { existsSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, open, test } from './fixtures';
import { OUTBOUND_LOG } from './outbound-log';

/** Words the demo's pages must never use about its own data. */
const BANNED = /\b(fake|mock|dummy|not real)\b|local data/i;

async function expectPlainWording(page: Page) {
  expect(await page.locator('body').innerText()).not.toMatch(BANNED);
}

interface OutboundEntry {
  pid: number;
  kind: 'watching' | 'lookup' | 'connect' | 'fetch' | 'blocked';
  host?: string;
  address?: string;
  origin?: string;
}

function outbound(): OutboundEntry[] {
  if (!existsSync(OUTBOUND_LOG)) return [];
  return readFileSync(OUTBOUND_LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OutboundEntry);
}

test.describe.configure({ mode: 'serial' });

test.describe('the public demo', () => {
  /** Hosts the browser asked for: the app, and Shopify's CDN for the Inter font (as in the Shopify admin). */
  const browserHosts = new Set<string>();

  test.beforeEach(({ page }) => {
    page.on('request', (request) => browserHosts.add(new URL(request.url()).host));
  });

  test('opens every page in its own frame, with headers for a public site', async ({ page }) => {
    const response = await page.goto('/app');
    expect(response?.status()).toBe(200);
    const headers = response?.headers() ?? {};
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');

    await open(page, '/app');
    await expect(page.getByText('Fernhill Supply Co.').first()).toBeVisible();
    await expect(page.getByText(/demo/i)).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'View store' })).toHaveAttribute(
      'href',
      'https://fernhill.arealjagema.com',
    );
    await expectPlainWording(page);

    await open(page, '/app/employees');
    await expect(page.getByRole('link', { name: 'Elena Rossi' })).toBeVisible();
    await expectPlainWording(page);
    await page.getByRole('link', { name: 'Elena Rossi' }).click();
    await expect(page.getByRole('heading', { name: 'Elena Rossi' })).toBeVisible();
    await expectPlainWording(page);

    await open(page, '/app/groups');
    await expect(page.getByRole('link', { name: 'Staff', exact: true })).toBeVisible();
    await expectPlainWording(page);

    await open(page, '/app/employees/import');
    await expect(page.getByLabel('Or paste the rows')).toBeVisible();
    await expectPlainWording(page);

    await open(page, '/app/settings');
    await expect(page.getByText('starts again from the same data every hour')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reset the sample data' })).toBeVisible();
    await expectPlainWording(page);
  });

  test('keeps a visitor’s changes until the data is reset, then shows the sample shop again', async ({ page }) => {
    await open(page, '/app/employees?q=elena');
    await page.getByRole('link', { name: 'Elena Rossi' }).click();
    await expect(page.getByRole('heading', { name: 'Elena Rossi' })).toBeVisible();
    const elena = new URL(page.url()).pathname;

    await open(page, '/app/groups/new');
    await page.getByLabel('Group name').fill('Night shift');
    await page.getByLabel('Customer tag').fill('night-shift');
    await page.getByRole('button', { name: 'Create group' }).click();
    await expect(page.getByRole('link', { name: 'Night shift' })).toBeVisible();

    await open(page, '/app/employees/import');
    await page
      .getByLabel('Or paste the rows')
      .fill('email,first_name,last_name,group\nsam.lee@mail.example,Sam,Lee,Staff');
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await page.getByRole('button', { name: 'Import 1 person' }).click();
    await expect(page.getByRole('heading', { name: /Imported pasted rows: 1 new/ })).toBeVisible();

    await open(page, '/app/settings');
    await page.getByRole('button', { name: 'Reset the sample data' }).click();
    await expect(page).toHaveURL(/\/app$/);

    await open(page, '/app/groups');
    await expect(page.getByRole('link', { name: 'Staff', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Night shift' })).toHaveCount(0);
    await open(page, '/app/employees?q=sam.lee');
    await expect(page.getByText('sam.lee@mail.example')).toHaveCount(0);

    // The sample shop is seeded with the same ids, so a link from before the reset still opens.
    await open(page, elena);
    await expect(page.getByRole('heading', { name: 'Elena Rossi' })).toBeVisible();
  });

  test('has no Shopify login and accepts no webhook', async ({ request }) => {
    expect((await request.get('/auth/login')).status()).toBe(404);
    expect((await request.get('/auth/callback?shop=fernhill-supply.myshopify.com')).status()).toBe(404);
    const webhook = await request.post('/webhooks/orders/create', {
      data: { id: 1 },
      headers: { 'X-Shopify-Topic': 'orders/create', 'X-Shopify-Hmac-Sha256': 'bm90IHNpZ25lZA==' },
    });
    expect(webhook.status()).toBeGreaterThanOrEqual(400);
  });

  test('reaches nothing outside the server, and the browser only the app and the font', () => {
    const entries = outbound();
    // The watcher was loaded into the server, so an empty list means something.
    expect(entries.some((entry) => entry.kind === 'watching')).toBe(true);
    expect(entries.filter((entry) => entry.kind !== 'watching')).toEqual([]);
    expect([...browserHosts].filter((host) => !host.startsWith('127.0.0.1:') && host !== 'cdn.shopify.com')).toEqual(
      [],
    );
  });
});
