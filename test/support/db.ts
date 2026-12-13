// Helpers for integration tests that use the database. Each test starts from empty tables and a fresh fake
// Shopify, with the shop row already created the way the app creates it on first open.
import prisma from '../../app/db.server';
import { ensureShop, demoAdminClient } from '../../app/services/context.server';
import { DEMO_SHOP_DOMAIN, resetDemoAdminApi } from '../../app/services/demo.server';
import { FakeAdminApi } from '../../app/services/fake-admin';

export { prisma };

export async function resetDatabase(): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map(({ tablename }) => `"public"."${tablename}"`).join(', ');
  if (list) await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} CASCADE`);
}

/** Empty tables, a new fake shop, and the shop row. Retries are fast so throttling tests stay quick. */
export async function freshShop() {
  await resetDatabase();
  const fake = resetDemoAdminApi(new FakeAdminApi());
  const admin = demoAdminClient();
  const shop = await ensureShop(DEMO_SHOP_DOMAIN, admin);
  return { fake, admin, shop };
}

export const ACTOR = 'admin:test';
