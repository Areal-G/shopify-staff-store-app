import { beforeEach, describe, expect, it } from 'vitest';
import type { Shop } from '@prisma/client';
import { parseGroupForm, parseRuleForm } from '../../app/lib/forms';
import { validateEmployeeCsv } from '../../app/lib/employee-csv';
import type { AdminClient } from '../../app/services/admin-client.server';
import {
  addManualEntry,
  balanceFor,
  issueGroupStoreCredit,
  pushAllowanceSnapshots,
  pushSnapshotsQuietly,
  resolveUnknownStoreCredit,
} from '../../app/services/allowances.server';
import { periodWindowAt } from '../../app/lib/time-zones';
import { importEmployees, removeAccess } from '../../app/services/employees.server';
import type { MemoryAdminApi } from '../../app/services/memory-admin';
import { deleteGroup, saveGroup, saveRule } from '../../app/services/groups.server';
import { disableCheckoutRules, enableCheckoutRules, pushFunctionConfig } from '../../app/services/sync.server';
import { ACTOR, freshShop, prisma } from '../support/db';

const ANA = 'gid://shopify/Customer/7001';
const BEN = 'gid://shopify/Customer/7009';
const NOW = new Date('2026-12-12T12:00:00Z');

let shopify: MemoryAdminApi;
let admin: AdminClient;
let shop: Shop;

function form(values: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  }
  return data;
}

async function createGroup(values: Record<string, string> = {}) {
  const parsed = parseGroupForm(
    form({ name: 'Staff', customerTag: 'staff', priority: '20', period: 'QUARTER', allowance: '500.00', ...values }),
    'USD',
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const saved = await saveGroup(shop, admin, ACTOR, null, parsed.data);
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  return saved.value;
}

async function importCsv(csv: string, createMissingCustomers = false) {
  const groups = await prisma.group.findMany();
  const result = validateEmployeeCsv(csv, groups);
  expect(result.errors).toEqual([]);
  return importEmployees(shop, admin, ACTOR, result.rows, { createMissingCustomers });
}

beforeEach(async () => {
  ({ shopify, admin, shop } = await freshShop());
});

const periodKeyNow = () => periodWindowAt(new Date(), shop.timezone, 'QUARTER').key;

describe('groups and access rules', () => {
  it('creates a group, audits it and pushes the config once checkout rules are on', async () => {
    shop = await enableCheckoutRules(shop, admin, ACTOR);
    const group = await createGroup({ maxQuantityPerProduct: '3', maxOrderValue: '300' });
    expect(group).toMatchObject({ allowanceCents: 50000, maxQuantityPerProduct: 3, maxOrderValueCents: 30000 });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'group.created' } })).toMatchObject({
      summary: 'Created group Staff for customers tagged "staff" ($500.00 a quarter)',
    });
    const config = shopify.metafield(shop.validationId ?? '', 'config');
    expect(config).toMatchObject({ groups: [{ tag: 'staff', allowanceCents: 50000, maxOrderValueCents: 30000 }] });
    expect(shopify.metafield(shop.validationId ?? '', 'function-input')).toEqual({
      collectionIds: [],
      customerTags: ['staff'],
    });
  });

  it('refuses a second group with the same tag', async () => {
    await createGroup();
    const parsed = parseGroupForm(form({ name: 'Other', customerTag: 'STAFF', period: 'MONTH' }), 'USD');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(await saveGroup(shop, admin, ACTOR, null, parsed.data)).toEqual({
      ok: false,
      errors: { customerTag: 'Another group already uses this tag' },
    });
  });

  it('does not let the tag change while the group has employees', async () => {
    const group = await createGroup();
    await prisma.employee.create({ data: { shopDomain: shop.domain, email: 'a@x.example', groupId: group.id } });
    const parsed = parseGroupForm(form({ name: 'Staff', customerTag: 'team', period: 'QUARTER' }), 'USD');
    if (!parsed.ok) throw new Error('form');
    const result = await saveGroup(shop, admin, ACTOR, group.id, parsed.data);
    expect(result).toMatchObject({ ok: false, errors: { customerTag: expect.stringContaining('cannot change') } });
    expect((await prisma.group.findUniqueOrThrow({ where: { id: group.id } })).customerTag).toBe('staff');
  });

  it('reports form problems per field', () => {
    const parsed = parseGroupForm(
      form({ name: '', customerTag: '#staff', period: 'WEEK', allowance: '12.345' }),
      'USD',
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(Object.keys(parsed.errors).sort()).toEqual(['allowanceCents', 'customerTag', 'name', 'period']);
  });

  it('saves an access rule with collection titles and pushes the collection ids for the input query', async () => {
    shop = await enableCheckoutRules(shop, admin, ACTOR);
    await createGroup();
    const collections = new Map([['gid://shopify/Collection/4101', 'Staff Uniforms']]);
    const parsed = parseRuleForm(
      form({
        name: 'Uniforms',
        collectionIds: 'gid://shopify/Collection/4101',
        allowedTagsText: 'Staff, staff',
        enabled: 'on',
      }),
      collections,
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const saved = await saveRule(shop, admin, ACTOR, null, parsed.data);
    expect(saved.ok).toBe(true);
    expect(shopify.metafield(shop.validationId ?? '', 'function-input')).toEqual({
      collectionIds: ['gid://shopify/Collection/4101'],
      customerTags: ['staff'],
    });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'rule.created' } })).toMatchObject({
      summary: 'Created access rule Staff Uniforms only for staff',
    });
  });

  it('refuses collections the shop does not have', () => {
    const parsed = parseRuleForm(
      form({ name: 'X', collectionIds: 'gid://shopify/Collection/1', allowedTags: 'staff', enabled: 'on' }),
      new Map(),
    );
    expect(parsed).toMatchObject({ ok: false, errors: { collectionIds: 'One of the collections no longer exists' } });
  });

  it('adds customers who already carry the tag when a group is created', async () => {
    const tagged = await freshShop({ keepTags: true });
    ({ shopify, admin, shop } = tagged);
    await createGroup();
    // The demo shop has 8 customers tagged staff.
    expect(await prisma.employee.count({ where: { status: 'ACTIVE' } })).toBe(8);
    expect(shopify.metafield(ANA, 'allowance')).toMatchObject({ groupTag: 'staff', remainingCents: 50000 });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'group.customers_found' } })).toMatchObject({
      summary: 'Found 8 Shopify customers already tagged "staff"; 8 added as employees',
    });
  });

  it('moves employees when a priority change makes another group win', async () => {
    const staff = await createGroup({ priority: '20' });
    const gold = await createGroup({ name: 'Gold', customerTag: 'gold', priority: '30', allowance: '' });
    const ana = await prisma.employee.create({
      data: {
        shopDomain: shop.domain,
        email: 'a@x.example',
        customerId: ANA,
        groupId: staff.id,
        tags: ['staff', 'gold'],
      },
    });
    const parsed = parseGroupForm(
      form({ name: 'Gold', customerTag: 'gold', priority: '10', period: 'QUARTER' }),
      'USD',
    );
    if (!parsed.ok) throw new Error('form');
    await saveGroup(shop, admin, ACTOR, gold.id, parsed.data);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ana.id } })).toMatchObject({ groupId: gold.id });
  });

  it('does not change a group period in the middle of one that has spend', async () => {
    const group = await createGroup();
    const employee = await prisma.employee.create({
      data: { shopDomain: shop.domain, email: 'a@x.example', customerId: ANA, groupId: group.id, tags: ['staff'] },
    });
    await addManualEntry(
      shop,
      admin,
      ACTOR,
      { employeeId: employee.id, kind: 'TOP_UP', amountCents: 1000, note: 'Boots', idempotencyKey: 'k1' },
      new Date(),
    );
    const parsed = parseGroupForm(form({ name: 'Staff', customerTag: 'staff', period: 'MONTH' }), 'USD');
    if (!parsed.ok) throw new Error('form');
    const result = await saveGroup(shop, admin, ACTOR, group.id, parsed.data);
    expect(result).toMatchObject({ ok: false, errors: { period: expect.stringContaining('already has orders') } });
    expect((await prisma.group.findUniqueOrThrow({ where: { id: group.id } })).period).toBe('QUARTER');
  });

  it('deleting a group moves employees who carry another group tag, and keeps the rest without access', async () => {
    const staff = await createGroup();
    const gold = await createGroup({ name: 'Gold', customerTag: 'gold', priority: '30', allowance: '' });
    const both = await prisma.employee.create({
      data: {
        shopDomain: shop.domain,
        email: 'b@x.example',
        customerId: BEN,
        groupId: staff.id,
        tags: ['staff', 'gold'],
      },
    });
    await deleteGroup(shop, admin, ACTOR, staff.id);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: both.id } })).toMatchObject({
      groupId: gold.id,
      status: 'ACTIVE',
    });
  });

  it('deleting a group keeps its employees, without access', async () => {
    const group = await createGroup();
    const employee = await prisma.employee.create({
      data: { shopDomain: shop.domain, email: 'a@x.example', groupId: group.id },
    });
    expect(await deleteGroup(shop, admin, ACTOR, group.id)).toBe(true);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: employee.id } })).toMatchObject({
      groupId: null,
      status: 'INACTIVE',
    });
  });
});

describe('checkout rules', () => {
  it('creates the validation once, then turns it off and on again', async () => {
    shop = await enableCheckoutRules(shop, admin, ACTOR);
    const id = shop.validationId ?? '';
    expect(shopify.state.validations.get(id)).toMatchObject({ enabled: true, blockOnFailure: true });
    shop = await disableCheckoutRules(shop, admin, ACTOR);
    expect(shopify.state.validations.get(id)?.enabled).toBe(false);
    shop = await enableCheckoutRules(shop, admin, ACTOR);
    expect(shop.validationId).toBe(id);
    expect(shopify.state.validations.size).toBe(1);
    expect(shopify.state.calls.filter((call) => call === 'ValidationCreate')).toHaveLength(1);
  });

  it('creates the validation switched off and keeps its id when writing the rules fails', async () => {
    // ValidationCreate goes through; every attempt at MetafieldsSet then fails.
    shopify.failNext('pass', 'http-500', 'http-500', 'http-500', 'http-500', 'http-500');
    await expect(enableCheckoutRules(shop, admin, ACTOR)).rejects.toThrow('Shopify answered 500');
    const [validation] = [...shopify.state.validations.values()];
    expect(validation?.enabled).toBe(false);
    const stored = await prisma.shop.findUniqueOrThrow({ where: { domain: shop.domain } });
    expect(stored).toMatchObject({ validationId: validation?.id, validationEnabled: false });

    shop = await enableCheckoutRules(stored, admin, ACTOR);
    expect(shopify.state.validations.size).toBe(1);
    expect(shopify.state.validations.get(shop.validationId ?? '')?.enabled).toBe(true);
    expect(shopify.metafield(shop.validationId ?? '', 'config')).toMatchObject({ v: 1, groups: [] });
  });

  it('sends the rules again when they changed while being sent', async () => {
    shop = await enableCheckoutRules(shop, admin, ACTOR);
    await createGroup();
    // Another save bumps the version between this push's read and its write.
    let bumped = false;
    const racing: AdminClient = {
      request: async (query, variables, options) => {
        const data = await admin.request(query, variables, options);
        if (!bumped && query.includes('metafieldsSet')) {
          bumped = true;
          await prisma.group.updateMany({ data: { maxOrderValueCents: 12300 } });
          await prisma.shop.update({ where: { domain: shop.domain }, data: { configVersion: { increment: 1 } } });
        }
        return data as never;
      },
    };
    expect(await pushFunctionConfig(shop, racing)).toBe(true);
    expect(shopify.metafield(shop.validationId ?? '', 'config')).toMatchObject({
      groups: [{ tag: 'staff', maxOrderValueCents: 12300 }],
    });
    expect(shopify.state.calls.filter((call) => call === 'MetafieldsSet').length).toBeGreaterThanOrEqual(3);
  });
});

describe('employee import', () => {
  it('does not link a customer whose email was never confirmed', async () => {
    await createGroup();
    const ana = shopify.customer(ANA);
    if (ana) ana.verifiedEmail = false;
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff');
    expect(outcome.failed).toMatchObject([{ line: 2, message: expect.stringContaining('never confirmed') }]);
    expect(shopify.customer(ANA)?.tags).toEqual([]);
  });

  it('links existing customers by email, creates missing ones when asked, and tags them', async () => {
    await createGroup();
    const outcome = await importCsv(
      [
        'email,first_name,last_name,group',
        'ana.silva@fernhill.example,Ana,Silva,Staff',
        'priya.shah@mail.example,Priya,Shah,staff',
        'new.hire@fernhill.example,New,Hire,Staff',
      ].join('\n'),
      true,
    );
    expect(outcome).toMatchObject({ created: 3, customersLinked: 2, customersCreated: 1, failed: [] });
    expect(shopify.customer('gid://shopify/Customer/7016')?.tags).toContain('staff');
    const created = await prisma.employee.findFirstOrThrow({ where: { email: 'new.hire@fernhill.example' } });
    expect(shopify.customer(created.customerId ?? '')?.tags).toEqual(['staff']);
    expect(shopify.metafield(ANA, 'allowance')).toMatchObject({ remainingCents: 50000, periodKey: expect.any(String) });
  });

  it('saves employees without a customer when creating them was not asked for', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nnobody.yet@fernhill.example,Staff');
    expect(outcome).toMatchObject({ created: 1, withoutCustomer: 1 });
    expect(shopify.state.calls).not.toContain('CustomerCreate');
  });

  it('is safe to run twice, and moves people between groups with their tags', async () => {
    await createGroup();
    await createGroup({ name: 'Managers', customerTag: 'managers', priority: '5', allowance: '1000' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    expect(await importCsv('email,group\nana.silva@fernhill.example,Staff')).toMatchObject({
      created: 0,
      unchanged: 1,
    });
    expect(await importCsv('email,group\nana.silva@fernhill.example,Managers')).toMatchObject({ updated: 1 });
    expect(shopify.customer(ANA)?.tags).toEqual(['managers']);
  });

  it('reports rows Shopify refuses and carries on with the rest', async () => {
    await createGroup();
    const groups = await prisma.group.findMany();
    const { rows } = validateEmployeeCsv(
      'email,group,customer_id\nghost@fernhill.example,Staff,123456\nben.okafor@fernhill.example,Staff,',
      groups,
    );
    const outcome = await importEmployees(shop, admin, ACTOR, rows, { createMissingCustomers: false });
    expect(outcome.failed).toEqual([
      { line: 2, email: 'ghost@fernhill.example', message: 'Shopify has no customer gid://shopify/Customer/123456' },
    ]);
    expect(outcome.created).toBe(1);
  });

  it('keeps going through throttling on a large import', async () => {
    await createGroup();
    shopify.drainBucket();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff\nben.okafor@fernhill.example,Staff');
    expect(outcome.created).toBe(2);
    // The first lookup met an empty bucket and was sent again once it refilled.
    expect(shopify.state.calls.filter((call) => call === 'CustomerByEmail').length).toBeGreaterThan(2);
  });

  it('removing access takes the tag off the customer', async () => {
    await createGroup();
    await importCsv('email,group\nben.okafor@fernhill.example,Staff');
    const ben = await prisma.employee.findFirstOrThrow({ where: { customerId: BEN } });
    expect(await removeAccess(shop, admin, ACTOR, ben.id)).toBe(true);
    expect(shopify.customer(BEN)?.tags).toEqual([]);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ben.id } })).toMatchObject({ status: 'INACTIVE' });
  });
});

describe('allowance snapshots', () => {
  async function staffEmployee() {
    const group = await createGroup();
    return prisma.employee.create({
      data: { shopDomain: shop.domain, email: 'a@x.example', customerId: ANA, groupId: group.id, tags: ['staff'] },
    });
  }

  it('writes the balance again when an order lands while it is being sent', async () => {
    const employee = await staffEmployee();
    let raced = false;
    const racing: AdminClient = {
      request: async (query, variables, options) => {
        const data = await admin.request(query, variables, options);
        if (!raced && query.includes('metafieldsSet')) {
          raced = true;
          await prisma.ledgerEntry.create({
            data: {
              shopDomain: shop.domain,
              employeeId: employee.id,
              periodKey: periodKeyNow(),
              kind: 'SPEND',
              amountCents: -12000,
              currency: 'USD',
              actor: 'webhook:orders/create',
              idempotencyKey: 'spend:race',
            },
          });
        }
        return data as never;
      },
    };
    await pushAllowanceSnapshots(shop, racing, { id: employee.id });
    expect(shopify.metafield(ANA, 'allowance')).toMatchObject({ remainingCents: 38000 });
  });

  it('flags a balance that could not be sent, for Sync now', async () => {
    const employee = await staffEmployee();
    shopify.failNext('http-500', 'http-500', 'http-500', 'http-500', 'http-500');
    await pushSnapshotsQuietly(shop, admin, { id: employee.id });
    expect((await prisma.shop.findUniqueOrThrow({ where: { domain: shop.domain } })).snapshotsFailedAt).not.toBeNull();
  });
});

describe('allowances and store credit', () => {
  async function staffWithAna(values: Record<string, string> = {}) {
    await createGroup(values);
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    return prisma.employee.findFirstOrThrow({ where: { customerId: ANA }, include: { group: true } });
  }

  it('tops up once per form submission', async () => {
    const ana = await staffWithAna();
    const input = {
      employeeId: ana.id,
      kind: 'TOP_UP' as const,
      amountCents: 2500,
      note: 'Boots',
      idempotencyKey: 'k1',
    };
    expect(await addManualEntry(shop, admin, ACTOR, input, NOW)).toEqual({ ok: true, duplicate: false });
    expect(await addManualEntry(shop, admin, ACTOR, input, NOW)).toEqual({ ok: true, duplicate: true });
    expect((await balanceFor(shop, ana, NOW))?.summary).toMatchObject({ topUpsCents: 2500, remainingCents: 52500 });
  });

  it('refuses zero, negative top-ups and employees without an allowance', async () => {
    const ana = await staffWithAna();
    const topUp = (amountCents: number, idempotencyKey: string) =>
      addManualEntry(shop, admin, ACTOR, { employeeId: ana.id, kind: 'TOP_UP', amountCents, note: '', idempotencyKey });
    expect((await topUp(-100, 'k2')).ok).toBe(false);
    expect((await topUp(0, 'k3')).ok).toBe(false);
    await prisma.group.update({ where: { id: ana.groupId ?? '' }, data: { allowanceCents: null } });
    expect((await topUp(2500, 'k4')).ok).toBe(false);
    expect(await prisma.ledgerEntry.count()).toBe(0);
  });

  it('issues the period allowance as store credit once, expiring at the end of the period', async () => {
    const ana = await staffWithAna({ issueStoreCredit: 'on' });
    const first = await issueGroupStoreCredit(shop, admin, ACTOR, ana.groupId ?? '', NOW);
    expect(first).toMatchObject({ issued: 1, totalCents: 50000, failed: [] });
    const again = await issueGroupStoreCredit(shop, admin, ACTOR, ana.groupId ?? '', NOW);
    expect(again).toMatchObject({ issued: 0, skipped: 1 });
    expect(shopify.storeCreditBalance(ANA)).toBe(50000);
    const account = [...shopify.state.storeCredit.values()][0];
    expect(account?.transactions[0]?.expiresAt).toBe('2027-01-01T05:00:00.000Z');
    expect(await prisma.ledgerEntry.findFirst({ where: { kind: 'CREDIT_ISSUED' } })).toMatchObject({
      storeCreditStatus: 'ISSUED',
      amountCents: 50000,
    });
  });

  it('marks store credit as unknown after a timeout, and does not send it twice', async () => {
    const ana = await staffWithAna({ issueStoreCredit: 'on' });
    shopify.failNext('http-500');
    const result = await issueGroupStoreCredit(shop, admin, ACTOR, ana.groupId ?? '', NOW);
    expect(result.failed).toMatchObject([{ status: 'UNKNOWN' }]);
    expect(shopify.state.calls.filter((call) => call === 'StoreCreditCredit')).toHaveLength(1);
    // Until a person checks Shopify, running it again does not issue a second credit.
    expect(await issueGroupStoreCredit(shop, admin, ACTOR, ana.groupId ?? '', NOW)).toMatchObject({ issued: 0 });
    const entry = await prisma.ledgerEntry.findFirstOrThrow({ where: { storeCreditStatus: 'UNKNOWN' } });
    expect(await resolveUnknownStoreCredit(shop, admin, ACTOR, entry.id, 'FAILED')).toBe(true);
    // Settled once: a second press (or a second person) changes nothing.
    expect(await resolveUnknownStoreCredit(shop, admin, ACTOR, entry.id, 'ISSUED')).toBe(false);
    expect(await issueGroupStoreCredit(shop, admin, ACTOR, ana.groupId ?? '', NOW)).toMatchObject({ issued: 1 });
    expect(shopify.storeCreditBalance(ANA)).toBe(50000);
  });

  it('leaves a store credit entry that may still be waiting for Shopify alone', async () => {
    const ana = await staffWithAna({ issueStoreCredit: 'on' });
    const pending = await prisma.ledgerEntry.create({
      data: {
        shopDomain: shop.domain,
        employeeId: ana.id,
        periodKey: '2026-Q4',
        kind: 'CREDIT_ISSUED',
        amountCents: 50000,
        currency: 'USD',
        storeCreditStatus: 'PENDING',
        actor: ACTOR,
        idempotencyKey: 'credit:pending',
      },
    });
    const soon = new Date(pending.createdAt.getTime() + 60_000);
    expect(await resolveUnknownStoreCredit(shop, admin, ACTOR, pending.id, 'FAILED', soon)).toBe(false);
    const later = new Date(pending.createdAt.getTime() + 11 * 60_000);
    expect(await resolveUnknownStoreCredit(shop, admin, ACTOR, pending.id, 'FAILED', later)).toBe(true);
  });

  it('refuses to settle an entry from another shop', async () => {
    const ana = await staffWithAna({ issueStoreCredit: 'on' });
    shopify.failNext('http-500');
    await issueGroupStoreCredit(shop, admin, ACTOR, ana.groupId ?? '', NOW);
    const entry = await prisma.ledgerEntry.findFirstOrThrow({ where: { storeCreditStatus: 'UNKNOWN' } });
    const other = { ...shop, domain: 'other.myshopify.com' };
    expect(await resolveUnknownStoreCredit(other, admin, ACTOR, entry.id, 'FAILED')).toBe(false);
  });

  it('debits store credit for a negative adjustment, and records Shopify refusing it', async () => {
    const ana = await staffWithAna({ issueStoreCredit: 'on' });
    const result = await addManualEntry(shop, admin, ACTOR, {
      employeeId: ana.id,
      kind: 'ADJUSTMENT',
      amountCents: -1000,
      note: 'Correction',
      idempotencyKey: 'adj-1',
    });
    // No credit issued yet, so Shopify refuses the debit: the entry stays, marked FAILED, and does not count.
    expect(result).toMatchObject({ ok: true, storeCredit: 'FAILED' });
    expect((await balanceFor(shop, ana, NOW))?.summary.remainingCents).toBe(50000);
  });
});

describe('saving a group or rule that is not there', () => {
  it('says it was not found, and changes nothing', async () => {
    const group = await createGroup();
    const other = { ...shop, domain: 'other-shop.myshopify.com' };
    const parsed = parseGroupForm(
      form({ name: 'Renamed', customerTag: 'staff', priority: '20', period: 'QUARTER', allowance: '500.00' }),
      'USD',
    );
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(await saveGroup(other, admin, ACTOR, group.id, parsed.data)).toEqual({ ok: false, notFound: true });
    expect(await saveGroup(shop, admin, ACTOR, 'missing', parsed.data)).toEqual({ ok: false, notFound: true });
    expect((await prisma.group.findUniqueOrThrow({ where: { id: group.id } })).name).toBe('Staff');
  });
});
