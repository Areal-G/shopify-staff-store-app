import { describe, expect, it } from 'vitest';
import { readFunctionConfig } from '../../shared/function-config';
import { demoAdminApi, DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import { seedDemoData } from '../../app/services/demo-seed.server';
import { action as demoReset } from '../../app/routes/app.demo.reset';
import { resetDatabase, prisma } from '../support/db';

describe('demo data', () => {
  it('seeds a consistent shop: database and fake Shopify agree', async () => {
    await resetDatabase();
    await seedDemoData('seeded', new Date('2026-12-12T12:00:00Z'));
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    expect(shop).toMatchObject({ validationEnabled: true, currency: 'USD', timezone: 'America/New_York' });
    expect(await prisma.group.count()).toBe(3);
    expect(await prisma.accessRule.count()).toBe(3);
    // 12 imported, Kofi and Lucia (already tagged staff) and Omar (b2b-gold) found when their groups were
    // created, and Priya tagged in Shopify.
    expect(await prisma.employee.count({ where: { status: 'ACTIVE' } })).toBe(16);
    expect(await prisma.employee.count({ where: { groupId: null } })).toBe(0);

    const fake = demoAdminApi();
    const config = readFunctionConfig(fake.metafield(shop.validationId ?? '', 'config'));
    expect(config?.groups.map((group) => group.tag)).toEqual(['managers', 'staff', 'b2b-gold']);
    // Ana moved from staff to managers in Shopify too.
    expect(fake.customer('gid://shopify/Customer/7001')?.tags).toEqual(['managers']);
    expect(fake.storeCreditBalance('gid://shopify/Customer/7001')).toBe(100000);
    expect(await prisma.ledgerEntry.count({ where: { storeCreditStatus: { not: 'ISSUED' } } })).toBe(0);
  });

  it('has no reset route outside demo mode', async () => {
    process.env.DEMO_MODE = '0';
    try {
      const request = new Request('http://127.0.0.1/app/demo/reset', { method: 'POST', body: new FormData() });
      const thrown = await demoReset({ request, params: {}, context: {} } as Parameters<typeof demoReset>[0]).catch(
        (error: unknown) => error,
      );
      expect(thrown).toBeInstanceOf(Response);
      expect((thrown as Response).status).toBe(404);
    } finally {
      process.env.DEMO_MODE = '1';
    }
  });

  it('can start from an empty shop', async () => {
    await seedDemoData('empty');
    expect(await prisma.group.count()).toBe(0);
    expect(await prisma.shop.count({ where: { domain: DEMO_SHOP_DOMAIN } })).toBe(1);
  });
});
