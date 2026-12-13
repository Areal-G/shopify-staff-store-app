import { beforeEach, describe, expect, it } from 'vitest';
import { action as dataRequest } from '../../app/routes/webhooks.customers.data_request';
import { action as customerRedact } from '../../app/routes/webhooks.customers.redact';
import { action as shopRedact } from '../../app/routes/webhooks.shop.redact';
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
      customerId: null,
      tags: [],
      status: 'REDACTED',
    });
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
    });
    expect(everything).not.toMatch(/ana\.silva|Silva|boots/);
  });

  it('is a no-op the second time and for unknown customers', async () => {
    const webhook = { topic: 'customers/redact', shop: SHOP, payload: privacyPayload, webhookId: 'r1' };
    await deliver(customerRedact, webhook);
    expect(await deliver(customerRedact, webhook)).toBe(200);
    const unknown = { ...privacyPayload, customer: { id: 123, email: 'x@example.com' } };
    expect(await deliver(customerRedact, { topic: 'customers/redact', shop: SHOP, payload: unknown })).toBe(200);
  });
});

describe('shop/redact', () => {
  beforeEach(seed);

  it('deletes everything stored for the shop', async () => {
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
