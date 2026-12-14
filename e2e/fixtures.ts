// Shared setup for the browser tests: Shopify CDN files (the Inter font) are cached on disk after the first
// download, and each test can start from the demo data or from an empty shop.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

const CACHE_DIR = path.join(import.meta.dirname, '.cache');

interface CachedResponse {
  status: number;
  contentType: string;
  fetchedAt?: number;
}

/** CDN files are not always versioned in their URL, so a cached copy is fetched again after a week. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function serveFromCache(page: Page): Promise<void> {
  mkdirSync(CACHE_DIR, { recursive: true });
  await page.route('https://cdn.shopify.com/**', async (route) => {
    const url = route.request().url();
    const key = createHash('sha256').update(url).digest('hex').slice(0, 24);
    const body = path.join(CACHE_DIR, key);
    const meta = `${body}.json`;
    const cached =
      existsSync(body) && existsSync(meta) ? (JSON.parse(readFileSync(meta, 'utf8')) as CachedResponse) : null;
    const serveCached = (entry: CachedResponse) =>
      route.fulfill({
        status: entry.status,
        contentType: entry.contentType,
        body: readFileSync(body),
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    if (cached && Date.now() - (cached.fetchedAt ?? 0) < MAX_AGE_MS) {
      await serveCached(cached);
      return;
    }
    let response;
    try {
      response = await route.fetch();
    } catch (error) {
      // Offline: an old copy is better than none.
      if (cached) return serveCached(cached);
      throw error;
    }
    if (response.ok()) {
      writeFileSync(body, await response.body());
      const entry: CachedResponse = {
        status: response.status(),
        contentType: response.headers()['content-type'] ?? '',
        fetchedAt: Date.now(),
      };
      writeFileSync(meta, JSON.stringify(entry));
    }
    await route.fulfill({ response });
  });
}

export const test = base.extend<{ demo: { reset: (mode?: 'seeded' | 'empty' | 'fresh') => Promise<void> } }>({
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

/** Waits until React has hydrated the page, so a field filled now is not reset by hydration. */
async function pageReady(page: Page): Promise<void> {
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === 'true');
}

/** Opens an app page and waits for it to be interactive. */
export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await pageReady(page);
}
