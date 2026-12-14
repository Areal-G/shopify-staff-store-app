// Every admin page and action starts here: authenticate (or, in demo mode, skip Shopify), make sure the
// shop row exists, and hand back an Admin API client with retries.

import type { Shop } from '@prisma/client';
import { redirect as routerRedirect } from 'react-router';
import prisma from '../db.server';
import { authenticate } from '../shopify.server';
import { isValidTimeZone } from '../lib/time-zones';
import { createAdminClient, shopifyTransport, type AdminClient } from './admin-client.server';
import { fetchShopInfo } from './admin-operations.server';
import { DEMO_SHOP_DOMAIN, demoAdminApi, isDemoMode } from './demo.server';
import { ensureDemoSeeded } from './demo-seed.server';

export interface AppContext {
  shop: Shop;
  admin: AdminClient;
  /** Written to the audit log: "admin:<Shopify user id>" or "admin:demo". */
  actor: string;
  demo: boolean;
  /** Redirect inside the app. In the Shopify admin this keeps the embedded app's context. */
  redirect: (url: string) => Response;
}

function logRetry(event: { attempt: number; delayMs: number; reason: string; operation: string }) {
  console.warn(`[admin-api] ${event.operation} ${event.reason}; retry ${event.attempt} in ${event.delayMs} ms`);
}

export function demoAdminClient(): AdminClient {
  return createAdminClient(demoAdminApi().transport, { baseDelayMs: 50, onRetry: logRetry });
}

/** Creates the shop row on first use, and again after a reinstall, with currency and time zone from Shopify. */
export async function ensureShop(domain: string, admin: AdminClient): Promise<Shop> {
  const existing = await prisma.shop.findUnique({ where: { domain } });
  if (existing && !existing.uninstalledAt && existing.name) return existing;
  const info = await fetchShopInfo(admin);
  const timezone = isValidTimeZone(info.ianaTimezone) ? info.ianaTimezone : 'UTC';
  if (existing && !existing.uninstalledAt) {
    // Stores installed before the name was kept get it on their next visit.
    return prisma.shop.update({ where: { domain }, data: { name: info.name } });
  }
  return prisma.shop.upsert({
    where: { domain },
    create: { domain, name: info.name, currency: info.currencyCode, timezone },
    update: { name: info.name, currency: info.currencyCode, timezone, uninstalledAt: null, installedAt: new Date() },
  });
}

export async function requireAdmin(request: Request): Promise<AppContext> {
  if (isDemoMode()) {
    await ensureDemoSeeded();
    const admin = demoAdminClient();
    return {
      shop: await ensureShop(DEMO_SHOP_DOMAIN, admin),
      admin,
      actor: 'admin:demo',
      demo: true,
      redirect: (url) => routerRedirect(url),
    };
  }
  const { admin, session, sessionToken, redirect } = await authenticate.admin(request);
  const client = createAdminClient(shopifyTransport(admin.graphql), { onRetry: logRetry });
  const user = sessionToken.sub ? `user-${sessionToken.sub}` : 'staff';
  return {
    shop: await ensureShop(session.shop, client),
    admin: client,
    actor: `admin:${user}`,
    demo: false,
    redirect: (url) => redirect(url),
  };
}

/**
 * The Admin API for work that follows a webhook: the in-memory one in demo mode, otherwise the offline session that
 * authenticate.webhook found (none after an uninstall, and then nothing is pushed to Shopify).
 */
export function adminForWebhook(webhookAdmin: { graphql: Parameters<typeof shopifyTransport>[0] } | undefined) {
  if (isDemoMode()) return demoAdminClient();
  return webhookAdmin ? createAdminClient(shopifyTransport(webhookAdmin.graphql), { onRetry: logRetry }) : null;
}
