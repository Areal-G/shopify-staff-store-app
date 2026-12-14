// A stand-in storefront for the theme blocks. Playwright plays the shop's domain: it serves pages with the
// markup the blocks' Liquid renders, the blocks' own script and stylesheet, a /cart.js, and forwards
// /apps/staff-store/* to the app's /proxy/* the way Shopify's app proxy does, adding the signed-in
// customer. The app runs in demo mode, which skips the proxy signature check.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

export const SHOP = 'http://fernhill.test';
const ASSETS = path.join(import.meta.dirname, '..', 'extensions', 'staff-store-theme', 'assets');
/** Hana Kim, in the Staff group of the demo store. */
export const HANA = '7004';
const BAG = { total_price: 16500, currency: 'USD', item_count: 2 };

const ACCOUNT_BLOCK = `<section class="ssa ssa-card" data-staff-allowance data-root="/" data-heading="My staff allowance"
  data-history="true" style="--ssa-accent: #2f5d4b;" aria-live="polite" hidden></section>`;
/** The account block as a compact "team store" card on the home page, linking to the staff collection. */
const TEAM_CARD = `<section class="ssa ssa-card ssa-card--compact" data-staff-allowance data-root="/" data-heading="Team store"
  data-history="false" data-layout="compact" data-link="/collections/staff" data-link-text="Shop the staff collection"
  style="--ssa-accent: #2f5d4b;" aria-live="polite" hidden></section>`;
const BAG_BLOCK = `<section class="ssa ssa-bag" data-staff-bag data-root="/" style="--ssa-accent: #2f5d4b;"
  aria-live="polite" hidden></section>`;

function embed(signedIn: boolean): string {
  const pill = signedIn ? 'bottom-left' : '';
  return `<div class="ssa ssa-embed" data-staff-embed data-root="/" data-account="/account" data-pill="${pill}"
  data-product="8001" data-title="Chef jacket" data-collections="4101"
  style="--ssa-accent: #2f5d4b;" hidden></div>`;
}

function shopPage(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fernhill</title>
  <link rel="stylesheet" href="/staff-store.css">
  <style>body{font:15px/1.5 system-ui,sans-serif;color:#1d2a22;background:#f6f1ea;margin:0;padding:32px}
  main{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:32px;max-width:1200px;margin:auto}
  h1{font-size:30px;margin:0 0 16px}</style></head>
  <body>${body}<script src="/staff-store.js" defer></script></body></html>`;
}

/**
 * Serves the stand-in shop. `customer` is the Shopify customer id the app proxy would sign in, or null for a
 * signed-out shopper.
 */
export async function serveShop(page: Page, appUrl: string, customer: string | null): Promise<void> {
  await page.route(`${SHOP}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/staff-store.js' || url.pathname === '/staff-store.css') {
      const file = path.basename(url.pathname);
      await route.fulfill({
        body: readFileSync(path.join(ASSETS, file)),
        contentType: file.endsWith('.js') ? 'text/javascript' : 'text/css',
      });
      return;
    }
    if (url.pathname === '/cart.js') {
      await route.fulfill({ json: BAG });
      return;
    }
    if (url.pathname.startsWith('/apps/staff-store/')) {
      const target = new URL(url.pathname.replace('/apps/staff-store/', '/proxy/') + url.search, appUrl);
      if (customer) target.searchParams.set('logged_in_customer_id', customer);
      await route.fulfill({ response: await route.fetch({ url: target.toString() }) });
      return;
    }
    if (url.pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: shopPage(`<main><div><h1>Fernhill Supply Co.</h1><p>Café and kitchen supplies.</p></div>
          <aside>${TEAM_CARD}</aside></main>`),
      });
      return;
    }
    if (url.pathname === '/account') {
      await route.fulfill({
        contentType: 'text/html',
        body: shopPage(
          `<main><div><p>My account</p><h1>Hi Hana</h1>${ACCOUNT_BLOCK}</div><aside>${BAG_BLOCK}</aside></main>`,
        ),
      });
      return;
    }
    if (url.pathname === '/products/chef-jacket') {
      await route.fulfill({
        contentType: 'text/html',
        body: shopPage(
          `<main><div><h1>Chef jacket</h1><form action="/cart/add" method="post">
          <button type="submit" name="add">Add to cart</button></form></div></main>${embed(customer !== null)}`,
        ),
      });
      return;
    }
    await route.fulfill({ status: 404, body: 'Not found' });
  });
}
