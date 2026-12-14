import { beforeEach, describe, expect, it } from 'vitest';
import { action as dataRequest } from '../../app/routes/webhooks.customers.data_request';
import { action as customerRedact } from '../../app/routes/webhooks.customers.redact';
import { action as shopRedact } from '../../app/routes/webhooks.shop.redact';
import { action as customersUpdate } from '../../app/routes/webhooks.customers.update';
import { DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import { freshShop, prisma } from '../support/db';
import { deliver } from '../support/webhooks';

const SHOP = DEMO_SHOP_DOMAIN;
const ANA = 'gid://shopify/Customer/7001';

async function seed() {
  await freshShop();
  const staff = await prisma.group.create({
    data: { shopDomain: SHOP, name: 'Staff', customerTag: 'staff', period: 'QUARTER', allowanceCents: 50000 },
  });
  const ana = await prisma.employee.create({
    data: {
      shopDomain: SHOP,
      email: 'ana.silva@fernhill.example',
      firstName: 'Ana',
      lastName: 'Silva',
      customerId: ANA,
      groupId: staff.id,
      tags: ['staff'],
    },
  });
  await prisma.ledgerEntry.create({
    data: {
      shopDomain: SHOP,
      employeeId: ana.id,
      periodKey: '2026-Q4',
      kind: 'TOP_UP',
      amountCents: 2500,
      currency: 'USD',
      note: 'Ana asked for boots',
      actor: 'admin:test',
      idempotencyKey: 'manual:1',
    },
  });
  await prisma.auditEvent.create({
    data: {
      shopDomain: SHOP,
      actor: 'admin:test',
      action: 'employee.topped_up',
      subjectType: 'employee',
      subjectId: ana.id,
      summary: 'Topped up ana.silva@fernhill.example by $25.00',
      detail: { note: 'Ana asked for boots' },
    },
  });
  return { staff, ana };
}

const privacyPayload = { shop_id: 1, shop_domain: SHOP, customer: { id: 7001, email: 'ana.silva@fernhill.example' } };

describe('customers/data_request', () => {
  beforeEach(seed);

  it('keeps a copy of what the app holds on the customer for the store owner', async () => {
    const payload = { ...privacyPayload, orders_requested: [1], data_request: { id: 555 } };
    expect(await deliver(dataRequest, { topic: 'customers/data_request', shop: SHOP, payload })).toBe(200);
    expect(await deliver(dataRequest, { topic: 'customers/data_request', shop: SHOP, payload })).toBe(200);
    const requests = await prisma.dataRequest.findMany();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      requestId: '555',
      customerId: ANA,
      payload: {
        employee: { email: 'ana.silva@fernhill.example', firstName: 'Ana' },
        allowanceLedger: [{ kind: 'TOP_UP', amountCents: 2500, note: 'Ana asked for boots' }],
      },
    });
  });

  it('records that it holds nothing for an unknown customer', async () => {
    const payload = { ...privacyPayload, customer: { id: 9999, email: 'nobody@example.com' }, data_request: { id: 9 } };
    await deliver(dataRequest, { topic: 'customers/data_request', shop: SHOP, payload });
    expect((await prisma.dataRequest.findFirstOrThrow()).payload).toMatchObject({ employee: null });
  });
});

describe('customers/redact', () => {
  let ctx: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    ctx = await seed();
  });

  it('also erases them from the email outbox, stored imports and audit lines filed under a rule', async () => {
    await prisma.emailMessage.create({
      data: {
        shopDomain: SHOP,
        employeeId: ctx.ana.id,
        to: 'ana.silva@fernhill.example',
        kind: 'WELCOME',
        subject: 'Your staff store',
        body: 'Hi Ana',
        dedupeKey: `welcome:${ctx.ana.id}`,
      },
    });
    const other = { ...ctx.ana, id: 'someone-else' };
    const change = (employeeId: string) => ({
      employeeId,
      created: true,
      before: null,
      customerId: ANA,
      tagsAdded: ['staff'],
      tagsRemoved: [],
      customerCreated: false,
    });
    const batch = await prisma.importBatch.create({
      data: {
        shopDomain: SHOP,
        fileName: 'staff.csv',
        actor: 'admin:test',
        summary: {},
        changes: [change(ctx.ana.id), change(other.id)],
      },
    });
    await prisma.auditEvent.create({
      data: {
        shopDomain: SHOP,
        actor: 'checkout',
        action: 'checkout.stopped',
        subjectType: 'rule',
        subjectId: 'rule-1',
        summary: 'Checkout stopped a cart for Ana Silva: Chef jacket from Staff Uniforms',
        detail: { employeeId: ctx.ana.id },
      },
    });
    await deliver(customerRedact, { topic: 'customers/redact', shop: SHOP, payload: { ...privacyPayload } });

    expect(await prisma.emailMessage.count()).toBe(0);
    expect((await prisma.importBatch.findUniqueOrThrow({ where: { id: batch.id } })).changes).toEqual([
      change(other.id),
    ]);
    const stopped = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'checkout.stopped' } });
    expect(stopped).toMatchObject({ summary: 'Details removed at the customer’s request', detail: null });
  });

  it('removes personal data but keeps the amounts', async () => {
    expect(
      await deliver(customerRedact, {
        topic: 'customers/redact',
        shop: SHOP,
        payload: { ...privacyPayload, orders_to_redact: [] },
      }),
    ).toBe(200);
    const ana = await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } });
    expect(ana).toMatchObject({
      email: null,
      firstName: null,
      lastName: null,
      tags: [],
      status: 'REDACTED',
    });
    // Only a one-way hash of the customer id stays, so later webhooks for them are recognised.
    expect(ana.customerId).toMatch(/^redacted:[0-9a-f]{40}$/);
    expect(ana.customerId).not.toContain('7001');
    expect(await prisma.ledgerEntry.findFirstOrThrow()).toMatchObject({ amountCents: 2500, note: null });
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { subjectId: ctx.ana.id, subjectType: 'employee' },
    });
    expect(audit.summary).not.toContain('ana.silva');
    expect(audit.detail).toBeNull();
    const everything = JSON.stringify({
      employees: await prisma.employee.findMany(),
      ledger: await prisma.ledgerEntry.findMany(),
      audit: await prisma.auditEvent.findMany(),
      dataRequests: await prisma.dataRequest.findMany(),
    });
    expect(everything).not.toMatch(/ana\.silva|Silva|boots/);
  });

  it('deletes copies made for earlier data requests, also for a customer matched by email only', async () => {
    await prisma.employee.update({ where: { id: ctx.ana.id }, data: { customerId: null } });
    const request = { ...privacyPayload, data_request: { id: 77 } };
    await deliver(dataRequest, { topic: 'customers/data_request', shop: SHOP, payload: request });
    expect(await prisma.dataRequest.count()).toBe(1);
    await deliver(customerRedact, { topic: 'customers/redact', shop: SHOP, payload: privacyPayload });
    expect(await prisma.dataRequest.count()).toBe(0);
    expect(JSON.stringify(await prisma.employee.findMany())).not.toMatch(/ana|Silva/i);
  });

  it('does not bring a redacted customer back when Shopify sends an update for them', async () => {
    await deliver(customerRedact, { topic: 'customers/redact', shop: SHOP, payload: privacyPayload });
    await deliver(customersUpdate, {
      topic: 'customers/update',
      shop: SHOP,
      payload: {
        id: 7001,
        email: 'ana.silva@fernhill.example',
        verified_email: true,
        first_name: 'Ana',
        tags: 'staff',
        updated_at: '2026-12-13T10:00:00Z',
      },
    });
    expect(await prisma.employee.count()).toBe(1);
    expect(JSON.stringify(await prisma.employee.findMany())).not.toMatch(/ana|Silva/i);
  });

  it('refuses a privacy request whose body names another shop', async () => {
    const payload = { ...privacyPayload, shop_domain: 'someone-else.myshopify.com' };
    expect(await deliver(customerRedact, { topic: 'customers/redact', shop: SHOP, payload })).toBe(400);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ctx.ana.id } })).toMatchObject({
      email: 'ana.silva@fernhill.example',
    });
  });

  it('is a no-op the second time and for unknown customers', async () => {
    const webhook = { topic: 'customers/redact', shop: SHOP, payload: privacyPayload, webhookId: 'r1' };
    await deliver(customerRedact, webhook);
    expect(await deliver(customerRedact, webhook)).toBe(200);
    expect(await prisma.auditEvent.count({ where: { action: 'privacy.customer_redacted' } })).toBe(1);
    const unknown = { ...privacyPayload, customer: { id: 123, email: 'x@example.com' } };
    expect(await deliver(customerRedact, { topic: 'customers/redact', shop: SHOP, payload: unknown })).toBe(200);
    expect(await prisma.auditEvent.count({ where: { action: 'privacy.customer_redacted' } })).toBe(1);
  });
});

describe('shop/redact', () => {
  beforeEach(seed);

  it('never deletes a shop that is still installed', async () => {
    const payload = { shop_id: 1, shop_domain: SHOP };
    expect(await deliver(shopRedact, { topic: 'shop/redact', shop: SHOP, payload })).toBe(200);
    expect(await prisma.shop.count()).toBe(1);
    expect(await prisma.employee.count()).toBe(1);
  });

  it('deletes everything stored for the shop after it was uninstalled', async () => {
    await prisma.shop.update({ where: { domain: SHOP }, data: { uninstalledAt: new Date() } });
    await prisma.session.create({
      data: { id: 'offline_x', shop: SHOP, state: 's', isOnline: false, accessToken: 't' },
    });
    expect(
      await deliver(shopRedact, { topic: 'shop/redact', shop: SHOP, payload: { shop_id: 1, shop_domain: SHOP } }),
    ).toBe(200);
    for (const count of await Promise.all([
      prisma.shop.count(),
      prisma.group.count(),
      prisma.employee.count(),
      prisma.ledgerEntry.count(),
      prisma.auditEvent.count(),
      prisma.session.count(),
    ])) {
      expect(count).toBe(0);
    }
    expect(await prisma.webhookDelivery.count()).toBe(1);
  });
});
