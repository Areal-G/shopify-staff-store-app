// Helpers for integration tests that use the database. Each test starts from empty tables and a fresh in-memory
// Shopify, with the shop row already created the way the app creates it on first open.
import prisma from '../../app/db.server';
import { ensureShop, demoAdminClient } from '../../app/services/context.server';
import { DEMO_SHOP_DOMAIN, resetDemoAdminApi } from '../../app/services/demo.server';
import { MemoryAdminApi } from '../../app/services/memory-admin';

export { prisma };

export async function resetDatabase(): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map(({ tablename }) => `"public"."${tablename}"`).join(', ');
  if (list) await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} CASCADE`);
}

/**
 * Empty tables, a new sample shop, and the shop row. Retries are fast so throttling tests stay quick.
 * The demo shop's customers come pre-tagged (staff, b2b-gold); tests start from a shop where nobody is
 * tagged yet unless they ask for the tags.
 */
export async function freshShop(options: { keepTags?: boolean } = {}) {
  await resetDatabase();
  const shopify = resetDemoAdminApi(new MemoryAdminApi());
  if (!options.keepTags) for (const customer of shopify.state.customers.values()) customer.tags = [];
  const admin = demoAdminClient();
  const shop = await ensureShop(DEMO_SHOP_DOMAIN, admin);
  return { shopify, admin, shop };
}

export const ACTOR = 'admin:test';
