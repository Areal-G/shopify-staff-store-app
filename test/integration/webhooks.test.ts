import { beforeEach, describe, expect, it } from 'vitest';
import { action as ordersCreate } from '../../app/routes/webhooks.orders.create';
import { action as ordersCancelled } from '../../app/routes/webhooks.orders.cancelled';
import { action as refundsCreate } from '../../app/routes/webhooks.refunds.create';
import { action as customersUpdate } from '../../app/routes/webhooks.customers.update';
import { action as appUninstalled } from '../../app/routes/webhooks.app.uninstalled';
import { action as customersCreate } from '../../app/routes/webhooks.customers.create';
import { action as shopUpdate } from '../../app/routes/webhooks.shop.update';
import { readAllowanceSnapshot } from '../../shared/function-config';
import { balanceFor } from '../../app/services/allowances.server';
import { DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import type { MemoryAdminApi } from '../../app/services/memory-admin';
import { freshShop, prisma } from '../support/db';
import { deliver } from '../support/webhooks';

const SHOP = DEMO_SHOP_DOMAIN;
const ANA = 'gid://shopify/Customer/7001';
const BEN = 'gid://shopify/Customer/7002';

let shopify: MemoryAdminApi;

async function seed() {
  const ctx = await freshShop();
  shopify = ctx.shopify;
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

  it('rejects an HMAC that was not computed over this body', async () => {
    const status = await deliver(ordersCreate, {
      topic: 'orders/create',
      shop: SHOP,
      payload: order(1001, '120.00'),
      hmac: 'dGhpcyBpcyBub3QgdGhlIHJpZ2h0IGhtYWM=',
    });
    expect(status).toBe(401);
    expect(await prisma.webhookDelivery.count()).toBe(0);
  });

  it('rejects a signed body sent to a route for another topic', async () => {
    // The HMAC covers the body only; the topic header must match the route.
    const status = await deliver(ordersCreate, { topic: 'orders/cancelled', shop: SHOP, payload: order(1001, '1.00') });
    expect(status).toBe(400);
    expect(await prisma.ledgerEntry.count()).toBe(0);
  });

  it('refuses a body larger than 5 MB before reading it', async () => {
    const big = { ...order(1001, '120.00'), note: 'x'.repeat(5 * 1024 * 1024) };
    expect(await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: big })).toBe(413);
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
    expect(shopify.metafield(ANA, 'allowance')).toMatchObject({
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
    expect(await prisma.webhookDelivery.findMany()).toMatchObject([
      { id: 'orders/create:ev-1', topic: 'orders/create' },
    ]);
  });

  it('does not mistake another topic with the same event id for a duplicate', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1004, '10.00'), eventId: 'ev-2' });
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: { id: 7002, email: 'ben@x.example', tags: 'staff', updated_at: '2026-12-10T10:00:00Z' },
      eventId: 'ev-2',
    });
    expect(await prisma.webhookDelivery.count()).toBe(2);
    expect(await prisma.employee.count({ where: { customerId: BEN } })).toBe(1);
  });

  it('ignores customers who are not employees, and guests', async () => {
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1005, '99.00', 7016) });
    await deliver(ordersCreate, {
      topic: 'orders/create',
      shop: SHOP,
      payload: order(1006, '99.00', 7001, { customer: null }),
    });
    expect(await prisma.ledgerEntry.count()).toBe(0);
  });

  it('counts a free order as an order, so a 100% discount does not get round the order limit', async () => {
    await prisma.group.update({ where: { id: ctx.staff.id }, data: { maxOrdersPerPeriod: 1 } });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(1007, '0.00') });
    expect(await prisma.ledgerEntry.findFirstOrThrow()).toMatchObject({ kind: 'SPEND', amountCents: 0 });
    expect(readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'))).toMatchObject({
      orders: 1,
      remainingCents: 50000,
    });
  });

  it('counts an order in another currency as an order but not against the allowance, and says so', async () => {
    await prisma.group.update({ where: { id: ctx.staff.id }, data: { maxOrdersPerPeriod: 1 } });
    const payload = order(1008, '100.00', 7001, {
      current_subtotal_price_set: { shop_money: { amount: '100.00', currency_code: 'EUR' } },
    });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload });
    expect(await prisma.ledgerEntry.findFirstOrThrow()).toMatchObject({
      kind: 'SPEND',
      amountCents: 0,
      currency: 'USD',
      note: 'Paid in EUR: counted as an order, not against the allowance',
    });
    expect(readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'))).toMatchObject({
      orders: 1,
      remainingCents: 50000,
    });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'order.recorded' } })).toMatchObject({
      summary: 'Order #1008 is in EUR, not USD: counted as an order for Q4 2026, not against the allowance',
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
    expect(shopify.metafield(ANA, 'allowance')).toMatchObject({ remainingCents: 50000 });
  });

  it('ignores a cancellation for an order it never counted', async () => {
    await deliver(ordersCancelled, { topic: 'orders/cancelled', shop: SHOP, payload: order(2002, '10.00') });
    expect(await prisma.ledgerEntry.count()).toBe(0);
  });
});

describe('refunds/create', () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    ctx = await seed();
    await prisma.group.update({ where: { id: ctx.staff.id }, data: { maxOrdersPerPeriod: 3 } });
    await deliver(ordersCreate, { topic: 'orders/create', shop: SHOP, payload: order(3001, '120.00') });
  });

  const refund = (id: number, amount: string) => ({
    topic: 'refunds/create',
    shop: SHOP,
    payload: {
      id,
      order_id: 3001,
      refund_line_items: [{ subtotal: amount, subtotal_set: { shop_money: { amount, currency_code: 'USD' } } }],
    },
  });
  const snapshot = () => readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'));

  it('gives a returned item back to the allowance once; the order still counts', async () => {
    await deliver(refundsCreate, refund(1, '30.00'));
    await deliver(refundsCreate, refund(1, '30.00'));
    expect(snapshot()).toMatchObject({ remainingCents: 41000, orders: 1 });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'order.refunded' } })).toMatchObject({
      summary: 'Order #3001 partly refunded: $30.00 back to ana.silva@fernhill.example',
    });
  });

  it('never gives back more than the order took, whichever of refund and cancellation comes first', async () => {
    await deliver(refundsCreate, refund(1, '30.00'));
    await deliver(ordersCancelled, { topic: 'orders/cancelled', shop: SHOP, payload: order(3001, '120.00') });
    await deliver(refundsCreate, refund(2, '90.00'));
    const back = await prisma.ledgerEntry.findMany({ where: { kind: 'REFUND' }, orderBy: { createdAt: 'asc' } });
    expect(back.map((entry) => entry.amountCents)).toEqual([3000, 9000]);
    expect(snapshot()).toMatchObject({ remainingCents: 50000, orders: 0 });
  });

  it('records refunds but gives nothing back when the store does not count them', async () => {
    await prisma.shop.update({ where: { domain: SHOP }, data: { countRefunds: false } });
    await deliver(refundsCreate, refund(1, '30.00'));
    await deliver(ordersCancelled, { topic: 'orders/cancelled', shop: SHOP, payload: order(3001, '120.00') });
    expect(snapshot()).toMatchObject({ remainingCents: 38000, orders: 0 });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'order.refunded' } })).toMatchObject({
      summary: expect.stringMatching(/\(not given back: refunds are not counted\)$/),
    });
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
    verified_email: true,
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
    expect(shopify.metafield(BEN, 'allowance')).toMatchObject({ remainingCents: 50000 });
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

  it('does not link by an email the customer has not confirmed', async () => {
    // Anyone can sign up on the storefront with a colleague's address.
    const carla = await prisma.employee.create({
      data: { shopDomain: SHOP, email: 'carla@fernhill.example', groupId: ctx.staff.id },
    });
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: { ...customer(9101, 'staff', '2026-12-11T09:00:00Z', 'carla@fernhill.example'), verified_email: false },
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: carla.id } })).toMatchObject({ customerId: null });
    // The tagged customer still joins (checkout applies the group from the tag), without taking Carla's email.
    expect(
      await prisma.employee.findFirstOrThrow({ where: { customerId: 'gid://shopify/Customer/9101' } }),
    ).toMatchObject({ email: null, status: 'ACTIVE' });
  });

  it('leaves an email that belongs to another employee with them', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(9102, 'staff', '2026-12-11T09:00:00Z', 'ana.silva@fernhill.example'),
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } })).toMatchObject({
      email: 'ana.silva@fernhill.example',
      customerId: ANA,
    });
    expect(
      await prisma.employee.findFirstOrThrow({ where: { customerId: 'gid://shopify/Customer/9102' } }),
    ).toMatchObject({ email: null });
  });

  it('moves an employee to a group with a lower priority number when they gain its tag', async () => {
    // Checkout applies the first group by priority; the ledger must count against the same group.
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7001, 'staff, b2b-gold', '2026-12-11T10:00:00Z', 'ana.silva@fernhill.example'),
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } })).toMatchObject({
      groupId: ctx.gold.id,
      status: 'ACTIVE',
    });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'employee.group_changed' } })).toMatchObject({
      summary: 'ana.silva@fernhill.example moved from Staff to Trade gold',
    });
  });

  it('gives access back when the tag returns', async () => {
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7001, '', '2026-12-11T10:00:00Z', 'ana.silva@fernhill.example'),
    });
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: customer(7001, 'staff', '2026-12-11T11:00:00Z', 'ana.silva@fernhill.example'),
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } })).toMatchObject({
      groupId: ctx.staff.id,
      status: 'ACTIVE',
    });
  });

  it('handles customers/create the same way', async () => {
    expect(
      await deliver(customersCreate, {
        topic: 'customers/create',
        shop: SHOP,
        payload: customer(9103, 'staff', '2026-12-11T09:00:00Z'),
      }),
    ).toBe(200);
    expect(await prisma.employee.findFirst({ where: { customerId: 'gid://shopify/Customer/9103' } })).toMatchObject({
      groupId: ctx.staff.id,
      status: 'ACTIVE',
    });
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

describe('shop/update', () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    ctx = await seed();
  });

  it('follows a new currency or time zone and sends the rules again', async () => {
    const validationId = 'gid://shopify/Validation/1';
    shopify.state.validations.set(validationId, {
      id: validationId,
      functionHandle: 'staff-store-validation',
      title: 'x',
      enabled: true,
      blockOnFailure: true,
      metafields: new Map(),
    });
    await prisma.shop.update({ where: { domain: SHOP }, data: { validationId, validationEnabled: true } });
    const payload = { id: 1, currency: 'CAD', iana_timezone: 'America/Toronto' };
    expect(await deliver(shopUpdate, { topic: 'shop/update', shop: SHOP, payload })).toBe(200);
    expect(await prisma.shop.findUniqueOrThrow({ where: { domain: SHOP } })).toMatchObject({
      currency: 'CAD',
      timezone: 'America/Toronto',
      configVersion: ctx.shop.configVersion + 1,
    });
    expect(shopify.metafield(validationId, 'config')).toMatchObject({ currency: 'CAD' });
    expect(shopify.metafield(ANA, 'allowance')).toMatchObject({ currency: 'CAD' });
  });

  it('ignores an update that changes neither, and a time zone it does not know', async () => {
    const payload = { id: 1, currency: 'USD', iana_timezone: 'Mars/Olympus' };
    await deliver(shopUpdate, { topic: 'shop/update', shop: SHOP, payload });
    expect(await prisma.shop.findUniqueOrThrow({ where: { domain: SHOP } })).toMatchObject({
      currency: 'USD',
      timezone: 'America/New_York',
    });
    expect(await prisma.auditEvent.count({ where: { action: 'shop.updated' } })).toBe(0);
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
