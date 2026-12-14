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
  data-history="true" style="--ssa-accent: #2f5d4b;" hidden></section>`;
/** The account block as a compact "team store" card on the home page, linking to the staff collection. */
const TEAM_CARD = `<section class="ssa ssa-card ssa-card--compact" data-staff-allowance data-root="/" data-heading="Team store"
  data-history="false" data-layout="compact" data-link="/collections/staff" data-link-text="Shop the staff collection"
  style="--ssa-accent: #2f5d4b;" hidden></section>`;
const BAG_BLOCK = `<section class="ssa ssa-bag" data-staff-bag data-root="/" style="--ssa-accent: #2f5d4b;"
  hidden></section>`;

function embed(signedIn: boolean): string {
  const pill = signedIn ? 'bottom-left' : '';
  return `<div class="ssa ssa-embed" data-staff-embed data-root="/" data-account="/account" data-pill="${pill}"
  data-product="8001" data-title="Chef jacket" data-collections="4101"
  style="--ssa-accent: #2f5d4b;" hidden></div>`;
}

/** The bag drawer a theme draws around the bag block: its items and checkout button belong to the theme. */
const BAG_DRAWER = `<div class="drawer"><h2>Your bag · 2 items</h2>
  <div class="item"><span class="thumb"></span><div><b>Chef jacket</b><small>White · M · Qty 3</small></div><b>$135.00</b></div>
  <div class="item"><span class="thumb"></span><div><b>Wool scarf</b><small>Moss · Qty 1</small></div><b>$30.00</b></div>
  ${BAG_BLOCK}<button type="button" class="checkout">Check out · $165.00</button></div>`;

// A plain, neutral theme: white header and cards on a light grey page. The blocks bring only their own card.
function shopPage(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fernhill</title>
  <link rel="stylesheet" href="/staff-store.css">
  <style>body{font:15px/1.5 Inter,-apple-system,'Segoe UI',sans-serif;color:#1d2a22;background:#f4f4f2;margin:0}
  header{display:flex;align-items:center;gap:32px;padding:20px 48px;background:#fff;border-bottom:1px solid #e6e6e3}
  header strong{font-size:20px} header nav{display:flex;gap:24px;font-weight:500;font-size:14px}
  main{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:40px;max-width:1344px;margin:auto;padding:40px 48px}
  h1{font-size:30px;margin:0 0 20px} .eyebrow{margin:0;font-size:13px;font-weight:500;color:#5c6660}
  .ssa-card{background:#fff}
  .drawer{display:flex;flex-direction:column;gap:16px;padding:20px 22px;background:#fff;border-radius:14px;
    box-shadow:0 8px 30px rgb(0 0 0 / 8%)}
  .drawer h2{font-size:17px;margin:0;padding-bottom:12px;border-bottom:1px solid #ececea}
  .item{display:grid;grid-template-columns:60px 1fr auto;gap:14px;align-items:start;font-size:14px}
  .item small{display:block;color:#5c6660} .thumb{width:60px;height:60px;border-radius:8px;background:#efefec}
  .checkout{font:inherit;font-weight:600;padding:14px;border:0;border-radius:10px;background:#1d2a22;color:#fff}</style></head>
  <body><header><strong>Fernhill</strong><nav><span>Kitchen</span><span>Workwear</span><span>Staff Uniforms</span>
  <span>Samples</span></nav></header>${body}<script src="/staff-store.js" defer></script></body></html>`;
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
          `<main><div><p class="eyebrow">My account</p><h1>Hi Hana</h1>${ACCOUNT_BLOCK}</div><aside>${BAG_DRAWER}</aside></main>${embed(customer !== null)}`,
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
