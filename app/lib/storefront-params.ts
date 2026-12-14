// Reads the query strings the theme blocks send through the app proxy. Shopify adds the signed
// logged_in_customer_id; the rest comes from the shopper's browser, so every value is checked here and
// anything odd is dropped. The answers only change what the page shows: checkout still checks every cart.

import { MAX_INPUT_LIST } from '../../shared/function-config';

const NUMERIC_ID = /^\d{1,20}$/;
const MAX_TAGS = 250;
const MAX_TEXT = 255;
/** One million in minor units of any currency is far past any bag the blocks would check. */
const MAX_BAG_CENTS = 100_000_000_000;

function numericId(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return NUMERIC_ID.test(trimmed) ? trimmed : null;
}

function list(value: string | null, limit: number): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= MAX_TEXT)
    .slice(0, limit);
}

/** Shopify's signed customer id, as the gid the rest of the app uses. Null when signed out. */
export function proxyCustomerId(params: URLSearchParams): string | null {
  const id = numericId(params.get('logged_in_customer_id'));
  return id ? `gid://shopify/Customer/${id}` : null;
}

export interface BagQuery {
  totalCents: number;
  currency: string;
}

/** The bag block's total and currency, from /cart.js. Null when either is missing or malformed. */
export function bagQuery(params: URLSearchParams): BagQuery | null {
  const total = params.get('bag_total')?.trim() ?? '';
  const currency = params.get('bag_currency')?.trim() ?? '';
  if (!/^\d{1,15}$/.test(total) || !/^[A-Z]{3}$/.test(currency)) return null;
  const totalCents = Number(total);
  return totalCents <= MAX_BAG_CENTS ? { totalCents, currency } : null;
}

export interface ProductQuery {
  product: { id: string; title: string; collectionIds: string[] };
  tags: string[];
}

/** The product page's product, its collections and the shopper's tags. Null without a valid product id. */
export function productQuery(params: URLSearchParams): ProductQuery | null {
  const id = numericId(params.get('product'));
  if (!id) return null;
  const title = (params.get('title') ?? '').trim().slice(0, MAX_TEXT) || 'This product';
  const collectionIds = list(params.get('collections'), MAX_INPUT_LIST)
    .filter((item) => NUMERIC_ID.test(item))
    .map((item) => `gid://shopify/Collection/${item}`);
  return {
    product: { id: `gid://shopify/Product/${id}`, title, collectionIds },
    tags: list(params.get('tags'), MAX_TAGS).map((tag) => tag.toLowerCase()),
  };
}
