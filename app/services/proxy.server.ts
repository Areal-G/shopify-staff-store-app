// The storefront side of the app: Shopify forwards /apps/staff-store/* from the shop's own domain to
// /proxy/* here, signed. authenticate.public.appProxy checks the signature before anything is read.

import type { Shop } from '@prisma/client';
import prisma from '../db.server';
import { authenticate } from '../shopify.server';
import { proxyCustomerId } from '../lib/storefront-params';
import { DEMO_SHOP_DOMAIN, isDemoMode } from './demo.server';
import { ensureDemoSeeded } from './demo-seed.server';

export interface ProxyContext {
  shop: Shop;
  /** Null when the shopper is signed out. */
  customerId: string | null;
  params: URLSearchParams;
}

/** Null when the request is not from a shop that has the app installed. */
export async function requireProxy(request: Request): Promise<ProxyContext | null> {
  const params = new URL(request.url).searchParams;
  let domain: string;
  if (isDemoMode()) {
    // The demo has no Shopify in front of it, so nothing signs the request. It answers for the sample shop
    // only: on localhost, or in the public demo, whose data is the sample data and nothing else.
    await ensureDemoSeeded();
    domain = DEMO_SHOP_DOMAIN;
  } else {
    const { session } = await authenticate.public.appProxy(request);
    if (!session) return null;
    domain = session.shop;
  }
  const shop = await prisma.shop.findUnique({ where: { domain } });
  if (!shop || shop.uninstalledAt) return null;
  return { shop, customerId: proxyCustomerId(params), params };
}

/** Answers are per shopper, so nothing between the shop and the browser may keep a copy. */
export function proxyJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
