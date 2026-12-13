import { beforeEach, describe, expect, it } from 'vitest';
import { action as ordersCreate } from '../../app/routes/webhooks.orders.create';
import { action as ordersCancelled } from '../../app/routes/webhooks.orders.cancelled';
import { action as customersUpdate } from '../../app/routes/webhooks.customers.update';
import { action as appUninstalled } from '../../app/routes/webhooks.app.uninstalled';
import { balanceFor } from '../../app/services/allowances.server';
import { DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import type { FakeAdminApi } from '../../app/services/fake-admin';
import { freshShop, prisma } from '../support/db';
import { deliver } from '../support/webhooks';

const SHOP = DEMO_SHOP_DOMAIN;
const ANA = 'gid://shopify/Customer/7001';
const BEN = 'gid://shopify/Customer/7002';

let fake: FakeAdminApi;

async function seed() {
  const ctx = await freshShop();
  fake = ctx.fake;
  const staff = await prisma.group.create({
    data: {
      shopDomain: SHOP,
      name: 'Staff',
      customerTag: 'staff',
      priority: 20,
      period: 'QUARTER',
      allowanceCents: 50000,
    },
  });
  const gold = await prisma.group.create({
    data: { shopDomain: SHOP, name: 'Trade gold', customerTag: 'b2b-gold', priority: 10, period: 'MONTH' },
  });
  const ana = await prisma.employee.create({
    data: {
      shopDomain: SHOP,
      email: 'ana.silva@fernhill.example',
      customerId: ANA,
      groupId: staff.id,
      tags: ['staff'],
    },
    include: { group: true },
  });
  return { ...ctx, staff, gold, ana };
}

function order(id: number, subtotal: string, customer = 7001, extra: Record<string, unknown> = {}) {
  return {
    id,
    admin_graphql_api_id: `gid://shopify/Order/${id}`,
    name: `#${id}`,
    created_at: '2026-12-10T15:00:00-05:00',
    currency: 'USD',
    current_subtotal_price: subtotal,
    current_subtotal_price_set: { shop_money: { amount: subtotal, currency_code: 'USD' } },
    customer: { id: customer, admin_graphql_api_id: `gid://shopify/Customer/${customer}` },
    ...extra,
  };
}

const NOW = new Date('2026-12-12T12:00:00Z');

describe('webhook authentication', () => {
  beforeEach(seed);

  it('rejects a delivery whose HMAC does not match with 401, and changes nothing', async () => {
    const status = await deliver(ordersCreate, {
      topic: 'orders/create',
      shop: SHOP,
      payload: order(1001, '120.00'),
      secret: 'someone-elses-secret',
    });
    expect(status).toBe(401);
    expect(await prisma.ledgerEntry.count()).toBe(0);
    expect(await prisma.webhookDelivery.count()).toBe(0);
  });

  it('rejects a body changed after signing', async () => {
    const status = await deliver(ordersCreate, {
      topic: 'orders/create',
      shop: SHOP,
      payload: order(1001, '120.00'),
      hmac: 'dGhpcyBpcyBub3QgdGhlIHJpZ2h0IGhtYWM=',
    });
    expect(status).toBe(401);
  });
});

describe('orders/create', () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    ctx = await seed();
  });

  it('records the order against the allowance of the period it was placed in', async () => {
    expect(await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1001, '120.00') })).toBe(
      200,
    );
    const entries = await prisma.ledgerEntry.findMany();
    expect(entries).toMatchObject([
      {
        kind: 'SPEND',
        amountCents: -12000,
        periodKey: '2026-Q4',
        orderId: 'gid://shopify/Order/1001',
        orderName: '#1001',
      },
    ]);
    const balance = await balanceFor(ctx.shop, ctx.ana, NOW);
    expect(balance?.summary.remainingCents).toBe(38000);
  });

  it('updates the allowance snapshot the checkout Function reads', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1001, '120.00') });
    expect(fake.metafield(ANA, 'allowance')).toMatchObject({
      groupTag: 'staff',
      remainingCents: 38000,
      currency: 'USD',
    });
  });

  it('applies a redelivered webhook once', async () => {
    const webhook = { topic: 'orders/create', shop: SHOP, payload: order(1001, '120.00'), webhookId: 'wh-1' };
    expect(await deliver(ordersCreate, webhook)).toBe(200);
    expect(await deliver(ordersCreate, webhook)).toBe(200);
    expect(await deliver(ordersCreate, webhook)).toBe(200);
    expect(await prisma.ledgerEntry.count()).toBe(1);
    expect(await prisma.auditEvent.count({ where: { action: 'order.recorded' } })).toBe(1);
  });

  it('applies concurrent duplicate deliveries once', async () => {
    const webhook = { topic: 'orders/create', shop: SHOP, payload: order(1002, '80.00'), webhookId: 'wh-2' };
    const statuses = await Promise.all([1, 2, 3, 4, 5].map(() => deliver(ordersCreate, webhook)));
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    expect(await prisma.ledgerEntry.count()).toBe(1);
  });

  it('counts an order once even when two different deliveries carry it', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1003, '50.00'), webhookId: 'a' });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1003, '50.00'), webhookId: 'b' });
    expect(await prisma.ledgerEntry.count()).toBe(1);
  });

  it('uses the event id when Shopify sends one', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1004, '10.00'), eventId: 'ev-1' });
    expect(await prisma.webhookDelivery.findMany()).toMatchObject([{ id: 'ev-1', topic: 'orders/create' }]);
  });

  it('ignores customers who are not employees, guests and zero orders', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1005, '99.00', 7016) });
    await deliver(ordersCreate, {
      topic: 'orders/create',
      shop: SHOP,
      payload: order(1006, '99.00', 7001, { customer: null }),
    });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1007, '0.00') });
    expect(await prisma.ledgerEntry.count()).toBe(0);
  });

  it('does not count an order in another currency, and says so in the audit log', async () => {
    const payload = order(1008, '100.00', 7001, {
      current_subtotal_price_set: { shop_money: { amount: '100.00', currency_code: 'EUR' } },
    });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload });
    expect(await prisma.ledgerEntry.count()).toBe(0);
    expect(await prisma.auditEvent.findFirst({ where: { action: 'order.skipped' } })).toMatchObject({
      summary: 'Order #1008 is in EUR, not USD; it was not counted',
    });
  });

  it('puts an order placed late on 31 March (New York) in Q1, not Q2', async () => {
    const payload = order(1009, '20.00', 7001, { created_at: '2026-03-31T23:30:00-04:00' });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload });
    expect(await prisma.ledgerEntry.findFirst()).toMatchObject({ periodKey: '2026-Q1' });
  });
});

describe('orders/cancelled', () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    ctx = await seed();
  });

  it('gives the amount back to the period of the order, once', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(2001, '200.00') });
    const cancel = { topic: 'orders/cancelled', shop: SHOP, payload: order(2001, '200.00') };
    await deliver(ordersCancelled, cancel);
    await deliver(ordersCancelled, cancel);
    const kinds = (await prisma.ledgerEntry.findMany({ orderBy: { createdAt: 'asc' } })).map((entry) => [
      entry.kind,
      entry.amountCents,
    ]);
    expect(kinds).toEqual([
      ['SPEND', -20000],
      ['REFUND', 20000],
    ]);
    expect((await balanceFor(ctx.shop, ctx.ana, NOW))?.summary.remainingCents).toBe(50000);
    expect(fake.metafield(ANA, 'allowance')).toMatchObject({ remainingCents: 50000 });
  });

  it('ignores a cancellation for an order it never counted', async () => {
    await deliver(ordersCancelled, { topic: 'orders/cancelled', shop: SHOP, payload: order(2002, '10.00') });
    expect(await prisma.ledgerEntry.count()).toBe(0);
  });
});

describe('customers/update', () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    ctx = await seed();
  });

  const customer = (id: number, tags: string, updatedAt: string, email = `c${id}@fernhill.example`) => ({
    id,
    admin_graphql_api_id: `gid://shopify/Customer/${id}`,
    email,
    first_name: 'Ben',
    last_name: 'Okafor',
    tags,
    updated_at: updatedAt,
  });

  it('adds a customer tagged in the Shopify admin to the matching group', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7002, 'VIP, Staff', '2026-12-10T10:00:00Z'),
    });
    const ben = await prisma.employee.findFirst({ where: { customerId: BEN } });
    expect(ben).toMatchObject({ groupId: ctx.staff.id, status: 'ACTIVE', tags: ['vip', 'staff'], firstName: 'Ben' });
    expect(fake.metafield(BEN, 'allowance')).toMatchObject({ remainingCents: 50000 });
  });

  it('picks the group with the lowest priority number when a customer has two group tags', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7002, 'staff, b2b-gold', '2026-12-10T10:00:00Z'),
    });
    expect(await prisma.employee.findFirst({ where: { customerId: BEN } })).toMatchObject({ groupId: ctx.gold.id });
  });

  it('takes access away when the tag is removed, and keeps the history', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7001, 'newsletter', '2026-12-11T10:00:00Z', 'ana.silva@fernhill.example'),
    });
    const ana = await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } });
    expect(ana).toMatchObject({ status: 'INACTIVE', groupId: ctx.staff.id, tags: ['newsletter'] });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'employee.access_lost' } })).not.toBeNull();
  });

  it('ignores an update older than the last one applied', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7001, 'staff, vip', '2026-12-11T12:00:00Z', 'ana.silva@fernhill.example'),
    });
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7001, 'newsletter', '2026-12-11T09:00:00Z', 'ana.silva@fernhill.example'),
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } })).toMatchObject({
      status: 'ACTIVE',
      tags: ['staff', 'vip'],
    });
  });

  it('links an employee imported without a customer when the customer appears', async () => {
    const carla = await prisma.employee.create({
      data: { shopDomain: SHOP, email: 'carla@fernhill.example', groupId: ctx.staff.id },
    });
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(9100, 'staff', '2026-12-11T09:00:00Z', 'Carla@Fernhill.example'),
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: carla.id } })).toMatchObject({
      customerId: 'gid://shopify/Customer/9100',
      status: 'ACTIVE',
    });
    expect(await prisma.employee.count()).toBe(2);
  });

  it('ignores customers without a group tag', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7016, 'newsletter', '2026-12-11T09:00:00Z'),
    });
    expect(await prisma.employee.count()).toBe(1);
  });
});

describe('app/uninstalled', () => {
  beforeEach(seed);

  it('deletes sessions, forgets the validation and keeps the data for a reinstall', async () => {
    await prisma.session.create({
      data: { id: `offline_${SHOP}`, shop: SHOP, state: 's', isOnline: false, accessToken: 'test-token' },
    });
    await prisma.shop.update({
      where: { domain: SHOP },
      data: { validationId: 'gid://shopify/Validation/1', validationEnabled: true },
    });
    expect(await deliver(appUninstalled, { topic: 'app/uninstalled', shop: SHOP, payload: { id: 1 } })).toBe(200);
    expect(await deliver(appUninstalled, { topic: 'app/uninstalled', shop: SHOP, payload: { id: 1 } })).toBe(200);
    expect(await prisma.session.count()).toBe(0);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: SHOP } });
    expect(shop).toMatchObject({ validationId: null, validationEnabled: false });
    expect(shop.uninstalledAt).toBeInstanceOf(Date);
    expect(await prisma.group.count()).toBe(2);
  });
});
