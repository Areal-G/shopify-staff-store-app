// Shared setup for the browser tests: Shopify CDN files are cached on disk after the first download, and each
// test can start from the demo data or from an empty shop.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

const CACHE_DIR = path.join(import.meta.dirname, '.cache');

interface CachedResponse {
  status: number;
  contentType: string;
}

async function serveFromCache(page: Page): Promise<void> {
  mkdirSync(CACHE_DIR, { recursive: true });
  await page.route('https://cdn.shopify.com/**', async (route) => {
    const url = route.request().url();
    const key = createHash('sha256').update(url).digest('hex').slice(0, 24);
    const body = path.join(CACHE_DIR, key);
    const meta = `${body}.json`;
    if (existsSync(body) && existsSync(meta)) {
      const { status, contentType } = JSON.parse(readFileSync(meta, 'utf8')) as CachedResponse;
      await route.fulfill({
        status,
        contentType,
        body: readFileSync(body),
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
      return;
    }
    const response = await route.fetch();
    if (response.ok()) {
      writeFileSync(body, await response.body());
      const cached: CachedResponse = {
        status: response.status(),
        contentType: response.headers()['content-type'] ?? '',
      };
      writeFileSync(meta, JSON.stringify(cached));
    }
    await route.fulfill({ response });
  });
}

export const test = base.extend<{ demo: { reset: (mode?: 'seeded' | 'empty') => Promise<void> } }>({
  page: async ({ page }, use) => {
    await serveFromCache(page);
    await use(page);
    // Icons can still be loading when a test ends; drop those requests instead of failing the test.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  },
  demo: async ({ page }, use) => {
    await use({
      reset: async (mode = 'seeded') => {
        const response = await page.request.post('/app/demo/reset', { form: { mode }, maxRedirects: 0 });
        expect(response.status()).toBe(302);
      },
    });
  },
});

export { expect };

/** Waits until the Polaris web components have rendered (they upgrade after polaris-2.js loads). */
export async function polarisReady(page: Page): Promise<void> {
  await page.waitForFunction(() => customElements.get('s-page') !== undefined);
}

/** The input inside a Polaris text, number or search field (Playwright's CSS reaches into shadow roots). */
export function field(page: Page, name: string) {
  return page.locator(
    `s-text-field[name="${name}"] input, s-number-field[name="${name}"] input, s-search-field[name="${name}"] input, s-text-area[name="${name}"] textarea`,
  );
}

export function select(page: Page, name: string) {
  return page.locator(`s-select[name="${name}"] select`);
}

export function checkbox(page: Page, label: string) {
  return page.locator(`s-checkbox[label="${label}"] input`);
}

export function button(page: Page, text: string | RegExp) {
  return page.locator('s-button', { hasText: text });
}
