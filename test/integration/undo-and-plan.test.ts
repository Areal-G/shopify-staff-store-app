// Undo, which moves money and tags back, and the import plan (New, Update, No change) shown before an
// import is saved. On a fresh shop with the in-memory Admin API.

import { beforeEach, describe, expect, it } from 'vitest';
import type { Shop } from '@prisma/client';
import { validateEmployeeCsv } from '../../app/lib/employee-csv';
import { parseGroupForm } from '../../app/lib/forms';
import type { AdminClient } from '../../app/services/admin-client.server';
import { addManualEntry, balanceFor, undoManualEntry } from '../../app/services/allowances.server';
import { auditLogView } from '../../app/services/audit-log.server';
import { importEmployees, planImport, undoImport } from '../../app/services/employees.server';
import { saveGroup } from '../../app/services/groups.server';
import type { MemoryAdminApi } from '../../app/services/memory-admin';
import { handleOrderCreated } from '../../app/services/webhooks.server';
import { ACTOR, freshShop, prisma } from '../support/db';

const ANA = 'gid://shopify/Customer/7001';
const TOM = 'gid://shopify/Customer/7002';
/** 12 Dec 2026, 7 am in New York: the fourth quarter. */
const NOW = new Date('2026-12-12T12:00:00Z');

let shopify: MemoryAdminApi;
let admin: AdminClient;
let shop: Shop;

async function createGroup(values: Record<string, string> = {}) {
  const data = new FormData();
  const fields = {
    name: 'Staff',
    customerTag: 'staff',
    priority: '20',
    period: 'QUARTER',
    allowance: '500.00',
    ...values,
  };
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  const parsed = parseGroupForm(data, 'USD');
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const saved = await saveGroup(shop, admin, ACTOR, null, parsed.data);
  if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
  return saved.value;
}

async function rows(csv: string) {
  const result = validateEmployeeCsv(csv, await prisma.group.findMany());
  expect(result.errors).toEqual([]);
  return result.rows;
}

async function importCsv(csv: string, createMissingCustomers = false) {
  return importEmployees(shop, admin, ACTOR, await rows(csv), { createMissingCustomers });
}

async function ana() {
  return prisma.employee.findFirstOrThrow({ where: { customerId: ANA }, include: { group: true } });
}

async function topUp(amountCents: number, kind: 'TOP_UP' | 'ADJUSTMENT' = 'TOP_UP') {
  const employee = await ana();
  const added = await addManualEntry(shop, admin, ACTOR, {
    employeeId: employee.id,
    kind,
    amountCents,
    note: '',
    idempotencyKey: `k-${String(amountCents)}-${kind}`,
  });
  if (!added.ok) throw new Error(added.message);
  return prisma.ledgerEntry.findFirstOrThrow({ where: { kind, amountCents }, orderBy: { createdAt: 'desc' } });
}

function order(id: number, amount: string) {
  return {
    id,
    admin_graphql_api_id: `gid://shopify/Order/${String(id)}`,
    name: `#${String(id)}`,
    created_at: '2026-12-10T15:00:00-05:00',
    current_subtotal_price_set: { shop_money: { amount, currency_code: 'USD' } },
    customer: { id: 7002 },
    line_items: [],
  };
}

beforeEach(async () => {
  ({ shopify, admin, shop } = await freshShop());
});

describe('undoing a top-up or an adjustment', () => {
  it('takes store credit back in Shopify for a store credit group', async () => {
    await createGroup({ issueStoreCredit: 'on' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const before = shopify.storeCreditBalance(ANA);
    const entry = await topUp(15000);
    expect(shopify.storeCreditBalance(ANA)).toBe(before + 15000);
    expect(await undoManualEntry(shop, admin, ACTOR, entry.id, NOW)).toMatchObject({ ok: true });
    expect(shopify.storeCreditBalance(ANA)).toBe(before);
    expect(await prisma.ledgerEntry.findFirstOrThrow({ where: { reversesId: entry.id } })).toMatchObject({
      storeCreditStatus: 'ISSUED',
    });
  });

  it('gives back an amount taken away', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const taken = await topUp(-2500, 'ADJUSTMENT');
    expect((await balanceFor(shop, await ana(), NOW))?.summary.remainingCents).toBe(47500);
    expect(await undoManualEntry(shop, admin, ACTOR, taken.id, NOW)).toMatchObject({ ok: true });
    expect(await prisma.ledgerEntry.findFirstOrThrow({ where: { reversesId: taken.id } })).toMatchObject({
      kind: 'ADJUSTMENT',
      amountCents: 2500,
    });
    expect((await balanceFor(shop, await ana(), NOW))?.summary.remainingCents).toBe(50000);
  });

  it('stays undoable to the last second of its period, in the shop’s time zone, and not after', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const entry = await topUp(4000);
    expect(await undoManualEntry(shop, admin, ACTOR, entry.id, new Date('2027-01-01T05:00:00Z'))).toEqual({
      ok: false,
      message: 'The period it was in has ended, so it stays',
    });
    expect(await undoManualEntry(shop, admin, ACTOR, entry.id, new Date('2027-01-01T04:59:59Z'))).toMatchObject({
      ok: true,
    });
  });

  it('refuses one that never happened in Shopify, and one from another shop', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const entry = await topUp(4000);
    const other = { ...shop, domain: 'other-shop.myshopify.com' };
    expect(await undoManualEntry(other, admin, ACTOR, entry.id, NOW)).toMatchObject({ ok: false });
    await prisma.ledgerEntry.update({ where: { id: entry.id }, data: { storeCreditStatus: 'FAILED' } });
    expect(await undoManualEntry(shop, admin, ACTOR, entry.id, NOW)).toEqual({
      ok: false,
      message: 'This one never happened in Shopify',
    });
    expect(await prisma.ledgerEntry.count({ where: { reversesId: entry.id } })).toBe(0);
  });

  it('offers Undo in the audit log only until it is used', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const entry = await topUp(4000);
    const undoFor = async () => {
      const view = await auditLogView(shop, new URLSearchParams(), NOW);
      return view.days.flatMap((day) => day.events).find((event) => event.summary.startsWith('Topped up'))?.undoEntryId;
    };
    expect(await undoFor()).toBe(entry.id);
    await undoManualEntry(shop, admin, ACTOR, entry.id, NOW);
    expect(await undoFor()).toBeNull();
  });
});

describe('undoing an import', () => {
  it('can be undone for exactly 24 hours', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const batch = await prisma.importBatch.findUniqueOrThrow({ where: { id: outcome.batchId ?? '' } });
    const tooLate = new Date(batch.createdAt.getTime() + 86_400_001);
    expect(await undoImport(shop, admin, ACTOR, batch.id, tooLate)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/24 hours/),
    });
    await importCsv('email,group\nben.okafor@fernhill.example,Staff');
    const second = await prisma.importBatch.findFirstOrThrow({
      where: { undoneAt: null },
      orderBy: { createdAt: 'desc' },
    });
    const lastMoment = new Date(second.createdAt.getTime() + 86_400_000);
    expect(await undoImport(shop, admin, ACTOR, second.id, lastMoment)).toMatchObject({ ok: true });
  });

  it('keeps someone who ordered since the import, with their orders, without access', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\ntom.becker@fernhill.example,Staff');
    await handleOrderCreated({ id: 'o-1', shop: shop.domain, topic: 'orders/create' }, order(2001, '40.00'), admin);
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '', new Date())).toMatchObject({ ok: true });
    const tom = await prisma.employee.findFirstOrThrow({ where: { customerId: TOM } });
    expect(tom.status).toBe('INACTIVE');
    expect(await prisma.ledgerEntry.count({ where: { employeeId: tom.id } })).toBe(1);
    expect(shopify.customer(TOM)?.tags).toEqual([]);
  });

  it('finds no import from another shop', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const other = { ...shop, domain: 'other-shop.myshopify.com' };
    expect(await undoImport(other, admin, ACTOR, outcome.batchId ?? '')).toEqual({
      ok: false,
      message: 'That import no longer exists',
    });
  });

  it('removes someone the import created a store account for, and leaves the account untagged', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nnew.starter@fernhill.example,Staff', true);
    const created = await prisma.employee.findFirstOrThrow({ where: { email: 'new.starter@fernhill.example' } });
    expect(created.customerId).not.toBeNull();
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '', new Date())).toMatchObject({
      ok: true,
      reverted: 1,
    });
    expect(await prisma.employee.count({ where: { email: 'new.starter@fernhill.example' } })).toBe(0);
    expect(shopify.customer(created.customerId ?? '')?.tags).toEqual([]);
  });
});

describe('the import plan', () => {
  it('says what each row would do, and writes nothing', async () => {
    const staff = await createGroup();
    await createGroup({ name: 'Managers', customerTag: 'managers', priority: '10', allowance: '1000.00' });
    await importCsv(
      'email,group,first_name,last_name\nana.silva@fernhill.example,Staff,Ana,Silva\nben.okafor@fernhill.example,Staff,Ben,Okafor',
    );
    await prisma.employee.updateMany({
      where: { email: 'ben.okafor@fernhill.example' },
      data: { status: 'INACTIVE', groupId: null },
    });
    await prisma.ledgerEntry.create({
      data: {
        shopDomain: shop.domain,
        employeeId: (await ana()).id,
        periodKey: '2026-Q4',
        kind: 'SPEND',
        amountCents: -12000,
        currency: 'USD',
        orderId: 'gid://shopify/Order/1',
        actor: 'test',
        idempotencyKey: 'spend:gid://shopify/Order/1',
      },
    });
    const counts = async () => [
      await prisma.employee.count(),
      await prisma.auditEvent.count(),
      shopify.customer(TOM)?.tags.join(','),
    ];
    const before = await counts();
    const csv = [
      'email,group,first_name,last_name',
      'ana.silva@fernhill.example,Managers,Ana,Silva',
      'tom.becker@fernhill.example,Staff,,',
      'no.account@fernhill.example,Staff,,',
      'ben.okafor@fernhill.example,Staff,Ben,Okafor',
    ].join('\n');
    const plan = await planImport(shop, admin, await rows(csv), { createMissingCustomers: false });
    expect(plan.map(({ kind, fromGroup, note }) => ({ kind, fromGroup, note }))).toEqual([
      { kind: 'UPDATE', fromGroup: 'Staff', note: 'Moves group. Spent $120.00 carries over.' },
      { kind: 'NEW', fromGroup: null, note: 'Existing customer, adds tag staff' },
      { kind: 'NEW', fromGroup: null, note: 'No store account yet: checkout sees them once they sign up' },
      { kind: 'UPDATE', fromGroup: null, note: `Gets access back in ${staff.name}` },
    ]);
    const creating = await planImport(shop, admin, await rows('email,group\nno.account@fernhill.example,Staff'), {
      createMissingCustomers: true,
    });
    expect(creating[0]?.note).toBe('New customer, tag staff, $500.00 this quarter');
    expect(await counts()).toEqual(before);
  });

  it('tells a name change from no change, and a blank name is no change', async () => {
    await createGroup();
    await importCsv('email,group,first_name\nana.silva@fernhill.example,Staff,Ana');
    const plan = async (firstName: string) =>
      (
        await planImport(
          shop,
          admin,
          await rows(`email,group,first_name\nana.silva@fernhill.example,Staff,${firstName}`),
          {
            createMissingCustomers: false,
          },
        )
      ).map(({ kind, note }) => [kind, note]);
    expect(await plan('Anabel')).toEqual([['UPDATE', 'Name changes']]);
    expect(await plan('')).toEqual([['UNCHANGED', 'Already in Staff']]);
  });

  it('looks up at most 60 new people in Shopify', async () => {
    await createGroup();
    const many = Array.from({ length: 61 }, (_, index) => `person${String(index)}@example.com,Staff`);
    const before = shopify.state.calls.length;
    const plan = await planImport(shop, admin, await rows(['email,group', ...many].join('\n')), {
      createMissingCustomers: false,
    });
    expect(shopify.state.calls.slice(before).filter((call) => call === 'CustomerByEmail')).toHaveLength(60);
    expect(plan[60]?.note).toBe('New person, tag staff, $500.00 this quarter');
  });
});
