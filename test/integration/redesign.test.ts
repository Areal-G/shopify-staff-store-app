// The rules added with the redesign: Warn only, store credit groups, orders per period, edited checkout
// messages, quarters that start in another month, undoing a top-up and a whole import, and the email outbox.

import { beforeEach, describe, expect, it } from 'vitest';
import type { Shop } from '@prisma/client';
import { readAllowanceSnapshot, readFunctionConfig } from '../../shared/function-config';
import { validateEmployeeCsv } from '../../app/lib/employee-csv';
import { parseGroupForm, parseRuleForm, parseSettingsForm } from '../../app/lib/forms';
import { DEFAULT_MESSAGES, MESSAGE_KEYS } from '../../shared/messages';
import { AdminApiError, type AdminClient } from '../../app/services/admin-client.server';
import { addManualEntry, balanceFor, canUndo, undoManualEntry } from '../../app/services/allowances.server';
import { auditEventsForExport, listAuditEvents } from '../../app/services/audit.server';
import { queueEmail, setEmailSender } from '../../app/services/email.server';
import { importEmployees, undoImport } from '../../app/services/employees.server';
import { handleCustomerRedact } from '../../app/services/privacy.server';
import type { MemoryAdminApi } from '../../app/services/memory-admin';
import { saveGroup, saveRule } from '../../app/services/groups.server';
import { runSettingsAction, settingsView } from '../../app/services/settings-page.server';
import { currentMode, saveSettings, setupSteps, showSetupGuide } from '../../app/services/settings.server';
import { enableCheckoutRules } from '../../app/services/sync.server';
import { handleCheckoutUpdated, handleOrderCancelled, handleOrderCreated } from '../../app/services/webhooks.server';
import { ACTOR, freshShop, prisma } from '../support/db';

const ANA = 'gid://shopify/Customer/7001';
const NOW = new Date('2026-12-12T12:00:00Z');

let shopify: MemoryAdminApi;
let admin: AdminClient;
let shop: Shop;

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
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

const UNIFORMS = 'gid://shopify/Collection/4101';
const WHOLESALE = 'gid://shopify/Collection/4102';
const CHEF_JACKET = 8001;
const COFFEE = 8005;

async function createRule(values: Record<string, string>, collectionId = UNIFORMS) {
  const data = form({ collectionIds: collectionId, ...values });
  const parsed = parseRuleForm(
    data,
    new Map([
      [UNIFORMS, 'Staff Uniforms'],
      [WHOLESALE, 'Wholesale'],
    ]),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const saved = await saveRule(shop, admin, ACTOR, null, parsed.data);
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  return saved.value.id;
}

async function importCsv(csv: string, options: { fileName?: string; emailNewPeople?: boolean } = {}) {
  const result = validateEmployeeCsv(csv, await prisma.group.findMany());
  expect(result.errors).toEqual([]);
  return importEmployees(shop, admin, ACTOR, result.rows, { createMissingCustomers: false, ...options });
}

async function settings(values: Record<string, string>) {
  const parsed = parseSettingsForm(
    form({
      enforcementMode: shop.enforcementMode,
      lowBalanceEmail: 'on',
      countRefunds: 'on',
      accountBlockEnabled: 'on',
      ...values,
    }),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const saved = await saveSettings(shop, admin, ACTOR, parsed.data);
  if (saved.ok) shop = saved.shop;
  return saved;
}

function config() {
  return readFunctionConfig(shopify.metafield(shop.validationId ?? '', 'config'));
}

const delivery = (id: string) => ({ id, shop: shop.domain, topic: 'orders/create' });

function orderPayload(
  id: number,
  amount: string,
  lines: { quantity: number; product_id: number; title: string }[],
  customer: { id: number; tags?: string } | null = { id: 7001 },
) {
  return {
    id,
    admin_graphql_api_id: `gid://shopify/Order/${String(id)}`,
    name: `#${String(id)}`,
    created_at: '2026-12-10T15:00:00-05:00',
    current_subtotal_price_set: { shop_money: { amount, currency_code: 'USD' } },
    customer,
    line_items: lines,
  };
}

function checkoutPayload(
  token: string,
  amount: string,
  lines: { quantity: number; product_id: number; title: string }[],
  customer: { id: number; tags?: string } | null = null,
) {
  return {
    token,
    currency: 'USD',
    subtotal_price: amount,
    updated_at: '2026-12-12T10:00:00-05:00',
    completed_at: null,
    customer,
    line_items: lines,
  };
}

beforeEach(async () => {
  ({ shopify, admin, shop } = await freshShop());
  shop = await enableCheckoutRules(shop, admin, ACTOR);
});

describe('what checkout does when a cart breaks a rule', () => {
  it('Warn only keeps the rules in the Function config but tells it not to stop carts', async () => {
    await createGroup({ maxOrderValue: '300.00' });
    expect(config()?.mode).toBe('BLOCK');
    await settings({ enforcementMode: 'WARN' });
    expect(shop.enforcementMode).toBe('WARN');
    expect(config()).toMatchObject({ mode: 'WARN', groups: [{ maxOrderValueCents: 30000 }] });
    expect(shopify.state.validations.get(shop.validationId ?? '')?.enabled).toBe(true);
    expect(await prisma.auditEvent.findFirst({ where: { action: 'checkout_rules.mode_changed' } })).toBeTruthy();
  });

  it('Off turns the validation off; balances still count orders', async () => {
    const staff = await createGroup();
    await settings({ enforcementMode: 'OFF' });
    expect(shop.validationEnabled).toBe(false);
    expect(shopify.state.validations.get(shop.validationId ?? '')?.enabled).toBe(false);
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-1'), orderPayload(1001, '120.00', []), admin);
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA }, include: { group: true } });
    expect(ana.groupId).toBe(staff.id);
    expect((await balanceFor(shop, ana))?.summary.remainingCents).toBe(38000);
  });

  it('logs an order that broke a rule in Warn only (checkout let it through)', async () => {
    await createGroup({ maxOrderValue: '300.00', maxQuantityPerProduct: '3' });
    await settings({ enforcementMode: 'WARN' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(
      delivery('o-2'),
      orderPayload(1002, '330.00', [{ quantity: 4, product_id: 1, title: 'Chef jacket' }]),
      admin,
    );
    const logged = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'checkout.let_through' } });
    expect(logged.summary).toBe(
      'Order #1002 by Ana Silva broke a Staff rule (Warn only let it through): 4 of Chef jacket, over the limit of 3; over the $300.00 order cap',
    );
    expect(await prisma.ledgerEntry.findFirst({ where: { kind: 'SPEND' } })).toMatchObject({ itemCount: 4 });
  });

  it('logs a locked product bought in Warn only by a customer outside the groups', async () => {
    await createGroup();
    await createRule({ allowedTags: 'staff', mode: 'BLOCK' });
    await settings({ enforcementMode: 'WARN' });
    await handleOrderCreated(
      delivery('o-3'),
      orderPayload(1003, '45.00', [{ quantity: 1, product_id: CHEF_JACKET, title: 'Chef jacket' }], {
        id: 7009,
        tags: 'vip',
      }),
      admin,
    );
    const logged = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'checkout.let_through' } });
    expect(logged).toMatchObject({
      subjectType: 'order',
      subjectId: 'gid://shopify/Order/1003',
      summary:
        'Order #1003 by a customer outside the groups broke an access rule (Warn only let it through): Chef jacket from Staff Uniforms, which their tags do not open',
    });
  });

  it('logs a staff order over a collection’s per-order limit in Warn only', async () => {
    await createGroup();
    await createRule({ allowedTags: 'staff', verb: 'some', maxPerOrder: '2' }, WHOLESALE);
    await settings({ enforcementMode: 'WARN' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(
      delivery('o-4'),
      orderPayload(1004, '200.00', [{ quantity: 6, product_id: COFFEE, title: 'Coffee beans 5 kg' }]),
      admin,
    );
    const logged = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'checkout.let_through' } });
    expect(logged.summary).toBe(
      'Order #1004 by Ana Silva broke a Staff rule (Warn only let it through): 6 items from Wholesale, over the limit of 2 an order',
    );
  });

  it('says checkout rules were off when an order broke a rule with checkout Off', async () => {
    await createGroup({ maxOrderValue: '300.00' });
    await settings({ enforcementMode: 'OFF' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-5'), orderPayload(1005, '330.00', []), admin);
    const logged = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'checkout.let_through' } });
    expect(logged.summary).toBe(
      'Order #1005 by Ana Silva broke a Staff rule (checkout rules were off): over the $300.00 order cap',
    );
  });

  it('checks the order against the balance before it, so an order that fits logs nothing', async () => {
    await createGroup({ maxOrderValue: '300.00' });
    await settings({ enforcementMode: 'WARN' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-6'), orderPayload(1006, '500.00', []), admin);
    expect(await prisma.auditEvent.findFirst({ where: { action: 'checkout.let_through' } })).toMatchObject({
      summary: expect.stringMatching(/over the \$300\.00 order cap$/),
    });
  });
});

describe('what checkout stopped', () => {
  it('logs each rule a checkout breaks once, under the rule, in Block mode', async () => {
    await createGroup();
    const rule = await createRule({ allowedTags: 'staff' });
    const cart = [{ quantity: 1, product_id: CHEF_JACKET, title: 'Chef jacket' }];
    const update = (id: string) => ({ id, shop: shop.domain, topic: 'checkouts/update' });
    await handleCheckoutUpdated(update('c-1'), checkoutPayload('tok-1', '45.00', cart), admin);
    await handleCheckoutUpdated(update('c-2'), checkoutPayload('tok-1', '45.00', cart), admin);
    await handleCheckoutUpdated(update('c-3'), checkoutPayload('tok-2', '45.00', cart, { id: 7009 }), admin);
    const stopped = await prisma.auditEvent.findMany({
      where: { action: 'checkout.stopped' },
      orderBy: { createdAt: 'asc' },
    });
    expect(stopped.map((event) => [event.subjectType, event.subjectId, event.summary])).toEqual([
      [
        'rule',
        rule,
        'Checkout stopped a cart for a shopper who was not signed in: Chef jacket from Staff Uniforms, which their tags do not open',
      ],
      [
        'rule',
        rule,
        'Checkout stopped a cart for a signed-in customer without a group tag: Chef jacket from Staff Uniforms, which their tags do not open',
      ],
    ]);
  });

  it('logs a staff limit under the person, and nothing in Warn only or for a finished checkout', async () => {
    await createGroup({ maxOrderValue: '300.00' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const update = (id: string) => ({ id, shop: shop.domain, topic: 'checkouts/update' });
    await handleCheckoutUpdated(
      update('c-4'),
      { ...checkoutPayload('tok-3', '330.00', [], { id: 7001 }), completed_at: '2026-12-12T10:05:00-05:00' },
      admin,
    );
    expect(await prisma.auditEvent.count({ where: { action: 'checkout.stopped' } })).toBe(0);
    await handleCheckoutUpdated(update('c-5'), checkoutPayload('tok-3', '330.00', [], { id: 7001 }), admin);
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA } });
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { action: 'checkout.stopped' } })).toMatchObject({
      subjectType: 'employee',
      subjectId: ana.id,
      summary: 'Checkout stopped a cart for Ana Silva: over the $300.00 order cap',
    });
    await settings({ enforcementMode: 'WARN' });
    await handleCheckoutUpdated(update('c-6'), checkoutPayload('tok-4', '330.00', [], { id: 7001 }), admin);
    expect(await prisma.auditEvent.count({ where: { action: 'checkout.stopped' } })).toBe(1);
  });
});

describe('store credit groups', () => {
  it('leave the balance out of checkout (staff pay above it by card) but keep the limits', async () => {
    await createGroup({ allowanceMode: 'credit', maxQuantityPerProduct: '3' });
    expect(config()?.groups[0]).toMatchObject({ tag: 'staff', allowanceCents: null, maxQuantityPerProduct: 3 });
  });
});

describe('orders per period', () => {
  it('counts orders in the snapshot the Function reads, and cancelled orders come off', async () => {
    await createGroup({ maxOrdersPerPeriod: '2' });
    expect(config()?.groups[0]).toMatchObject({ maxOrdersPerPeriod: 2 });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-3'), orderPayload(1003, '20.00', []), admin);
    await handleOrderCreated(delivery('o-4'), orderPayload(1004, '20.00', []), admin);
    expect(readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'))).toMatchObject({
      orders: 2,
      remainingCents: 46000,
    });
    await handleOrderCancelled(
      { id: 'c-3', shop: shop.domain, topic: 'orders/cancelled' },
      orderPayload(1003, '20.00', []),
      admin,
    );
    expect(readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'))).toMatchObject({
      orders: 1,
      remainingCents: 48000,
    });
  });

  it('also covers a group without an allowance', async () => {
    await createGroup({ allowance: '', maxOrdersPerPeriod: '1' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-5'), orderPayload(1005, '20.00', []), admin);
    expect(readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'))).toMatchObject({
      orders: 1,
      remainingCents: null,
    });
  });
});

describe('settings', () => {
  it('pushes edited checkout messages to the Function and keeps only the changed ones', async () => {
    await createGroup();
    await settings({ 'message.orderCap': 'Staff orders: {limit} max.', 'message.quantity': 'x' });
    await settings({ 'message.orderCap': 'Staff orders: {limit} max.' });
    expect(config()?.messages).toEqual({ orderCap: 'Staff orders: {limit} max.', quantity: 'x' });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'settings.updated' } })).toMatchObject({
      summary: 'Changed settings: reworded 2 checkout messages',
    });
  });

  it('moves the quarter start only while the quarter has no orders or top-ups', async () => {
    await createGroup();
    expect(await settings({ quarterStartMonth: '2' })).toMatchObject({ ok: true });
    expect(config()?.quarterStartMonth).toBe(2);
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-6'), orderPayload(1006, '20.00', []), admin);
    expect(readAllowanceSnapshot(shopify.metafield(ANA, 'allowance'))).toMatchObject({ periodKey: '2026-11-Q' });
    const refused = await settings({ quarterStartMonth: '1' });
    expect(refused.ok).toBe(false);
  });

  it('turns the validation back on when Block is chosen while it is off, even if Block was the stored mode', async () => {
    shop = await prisma.shop.update({
      where: { domain: shop.domain },
      data: { validationEnabled: false, enforcementMode: 'BLOCK' },
    });
    expect(currentMode(shop)).toBe('OFF');
    await settings({ enforcementMode: 'BLOCK' });
    expect(shop).toMatchObject({ validationEnabled: true, enforcementMode: 'BLOCK' });
    expect(shopify.state.validations.get(shop.validationId ?? '')?.enabled).toBe(true);
  });

  it('shows the theme block status, and leaves it unknown when the theme cannot be read', async () => {
    expect((await settingsView(shop, admin, false)).accountBlockInTheme).toBe(true);
    shopify.state.themeFiles = [];
    expect((await settingsView(shop, admin, false)).accountBlockInTheme).toBe(false);
    const noThemeAccess: AdminClient = {
      request: () => Promise.reject(new AdminApiError('Access denied for themes field', 'graphql', 1)),
    };
    expect((await settingsView(shop, noThemeAccess, false)).accountBlockInTheme).toBeNull();
  });

  it('lists every checkout message with its saved wording or the default', async () => {
    await settings({ 'message.orderCap': 'Staff orders: {limit} max.' });
    const { messages } = await settingsView(shop, admin, false);
    expect(messages).toHaveLength(MESSAGE_KEYS.length);
    expect(messages[0]).toMatchObject({ key: 'orderCap', value: 'Staff orders: {limit} max.' });
    expect(messages[1]).toMatchObject({ key: 'quantity', value: DEFAULT_MESSAGES.quantity });
  });

  it('answers the page buttons: save errors by field, sync with a count, and unknown buttons', async () => {
    const bad = await runSettingsAction(
      shop,
      admin,
      ACTOR,
      form({ intent: 'save', enforcementMode: 'BLOCK', 'message.orderCap': 'Up to {limt}' }),
    );
    expect(bad).toMatchObject({
      ok: false,
      status: 400,
      errors: { 'message.orderCap': expect.stringContaining('{limt}') },
    });
    expect(await runSettingsAction(shop, admin, ACTOR, form({ intent: 'sync' }))).toEqual({
      ok: true,
      toast: 'Rules and 0 allowance balances sent to your store',
    });
    expect(await runSettingsAction(shop, admin, ACTOR, form({ intent: 'other' }))).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it('ticks off the setup guide from real data', async () => {
    expect((await setupSteps(shop)).filter((step) => step.done).map((step) => step.key)).toEqual(['checkout']);
    await createGroup();
    expect((await setupSteps(shop)).filter((step) => step.done).map((step) => step.key)).toEqual(['group', 'checkout']);
  });

  it('keeps the guide away once every step was done, even after checkout rules are turned off', async () => {
    await createGroup();
    await prisma.accessRule.create({
      data: { shopDomain: shop.domain, name: 'Uniforms', collections: [], allowedTags: ['staff'] },
    });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    shop = await prisma.shop.update({ where: { domain: shop.domain }, data: { previewTriedAt: NOW } });
    expect((await showSetupGuide(shop)).show).toBe(false);

    shop = await prisma.shop.update({ where: { domain: shop.domain }, data: { validationEnabled: false } });
    expect(shop.setupDismissedAt).not.toBeNull();
    expect((await showSetupGuide(shop)).show).toBe(false);
  });
});

describe('undo', () => {
  it('undoes a top-up once, with an opposite entry, and logs it', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA }, include: { group: true } });
    await addManualEntry(shop, admin, ACTOR, {
      employeeId: ana.id,
      kind: 'TOP_UP',
      amountCents: 15000,
      note: 'Safety boots',
      idempotencyKey: 'k1',
    });
    const topUp = await prisma.ledgerEntry.findFirstOrThrow({ where: { kind: 'TOP_UP' } });
    expect((await balanceFor(shop, ana))?.summary.remainingCents).toBe(65000);
    expect(await undoManualEntry(shop, admin, ACTOR, topUp.id, NOW)).toMatchObject({ ok: true });
    expect(await undoManualEntry(shop, admin, ACTOR, topUp.id, NOW)).toMatchObject({ ok: true, duplicate: true });
    expect((await balanceFor(shop, ana))?.summary.remainingCents).toBe(50000);
    expect(await prisma.ledgerEntry.findFirstOrThrow({ where: { reversesId: topUp.id } })).toMatchObject({
      kind: 'ADJUSTMENT',
      amountCents: -15000,
    });
    expect(canUndo(topUp, new Set([topUp.id]), topUp.periodKey, topUp.id)).toBe(false);
    const logged = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'employee.topped_up' } });
    expect(logged.detail).toMatchObject({ entryId: topUp.id, amountCents: 15000 });
    expect(await prisma.auditEvent.findFirst({ where: { action: 'employee.entry_undone' } })).toMatchObject({
      summary: 'Undid the $150.00 top-up for Ana Silva',
    });
  });

  it('undoes a whole import within 24 hours: new people go, moved people go back, tags follow', async () => {
    await createGroup();
    await createGroup({ name: 'Managers', customerTag: 'managers', priority: '10', allowance: '1000.00' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const outcome = await importCsv(
      'email,group\nana.silva@fernhill.example,Managers\ntom.becker@fernhill.example,Staff',
      { fileName: 'move.csv' },
    );
    expect(outcome).toMatchObject({ created: 1, updated: 1 });
    expect(shopify.customer(ANA)?.tags).toEqual(['managers']);

    const undone = await undoImport(shop, admin, ACTOR, outcome.batchId ?? '');
    expect(undone).toEqual({ ok: true, reverted: 2, kept: [], failed: [] });
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA }, include: { group: true } });
    expect(ana.group?.name).toBe('Staff');
    expect(shopify.customer(ANA)?.tags).toEqual(['staff']);
    expect(await prisma.employee.count({ where: { email: 'tom.becker@fernhill.example' } })).toBe(0);
    expect(shopify.customer('gid://shopify/Customer/7002')?.tags).toEqual([]);
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '')).toMatchObject({ ok: false });
  });

  it('deletes an import’s saved changes once it can no longer be undone', async () => {
    await createGroup();
    const old = await importCsv('email,group\nana.silva@fernhill.example,Staff', { fileName: 'old.csv' });
    await prisma.importBatch.update({
      where: { id: old.batchId ?? '' },
      data: { createdAt: new Date(Date.now() - 25 * 3_600_000) },
    });
    expect(await undoImport(shop, admin, ACTOR, old.batchId ?? '')).toMatchObject({ ok: false });
    expect(await prisma.importBatch.count({ where: { fileName: 'old.csv' } })).toBe(0);

    const older = await importCsv('email,group\nben.okafor@fernhill.example,Staff', { fileName: 'older.csv' });
    await prisma.importBatch.update({
      where: { id: older.batchId ?? '' },
      data: { createdAt: new Date(Date.now() - 25 * 3_600_000) },
    });
    await importCsv('email,group\ntom.becker@fernhill.example,Staff', { fileName: 'new.csv' });
    expect((await prisma.importBatch.findMany()).map((batch) => batch.fileName)).toEqual(['new.csv']);
  });

  it('leaves alone anyone changed since the import, and keeps later changes', async () => {
    await createGroup();
    await createGroup({ name: 'Managers', customerTag: 'managers', priority: '10', allowance: '1000.00' });
    await importCsv('email,group\nana.silva@fernhill.example,Staff\nben.okafor@fernhill.example,Staff');
    const outcome = await importCsv(
      'email,group\nana.silva@fernhill.example,Managers\nben.okafor@fernhill.example,Managers',
    );
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA } });
    await prisma.employee.update({ where: { id: ana.id }, data: { firstName: 'Anabel' } });

    const undone = await undoImport(shop, admin, ACTOR, outcome.batchId ?? '');
    expect(undone).toEqual({ ok: true, reverted: 1, kept: ['Anabel Silva'], failed: [] });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ana.id }, include: { group: true } })).toMatchObject({
      firstName: 'Anabel',
      group: { name: 'Managers' },
    });
    expect(shopify.customer(ANA)?.tags).toEqual(['managers']);
    const ben = await prisma.employee.findFirstOrThrow({
      where: { email: 'ben.okafor@fernhill.example' },
      include: { group: true },
    });
    expect(ben.group?.name).toBe('Staff');
  });

  it('reports rows Shopify refused and lets the undo be tried again for just those', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff\nben.okafor@fernhill.example,Staff');
    // The undo goes through the rows last first: Ben's tag removal fails every retry.
    shopify.failNext('http-500', 'http-500', 'http-500', 'http-500', 'http-500');
    const first = await undoImport(shop, admin, ACTOR, outcome.batchId ?? '');
    expect(first).toEqual({ ok: true, reverted: 1, kept: [], failed: ['Ben Okafor'] });
    expect(await prisma.importBatch.findUniqueOrThrow({ where: { id: outcome.batchId ?? '' } })).toMatchObject({
      undoneAt: null,
    });
    expect(await prisma.employee.findFirst({ where: { email: 'ben.okafor@fernhill.example' } })).not.toBeNull();

    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '')).toEqual({
      ok: true,
      reverted: 1,
      kept: [],
      failed: [],
    });
    expect(shopify.customer('gid://shopify/Customer/7002')?.tags).toEqual([]);
    expect(await prisma.employee.count()).toBe(0);
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '')).toEqual({
      ok: false,
      message: 'This import was already undone',
    });
  });

  it('never brings back someone whose details were erased at their request', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const outcome = await importCsv('email,first_name,group\nana.silva@fernhill.example,Ana,Staff');
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA } });
    await handleCustomerRedact(
      { id: 'redact-1', shop: shop.domain, topic: 'customers/redact' },
      { customer: { id: 7001, email: 'ana.silva@fernhill.example' } },
    );
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '')).toEqual({
      ok: true,
      reverted: 0,
      kept: [],
      failed: [],
    });
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ana.id } })).toMatchObject({
      status: 'REDACTED',
      firstName: null,
      email: null,
    });
  });

  it('refuses a batch whose saved changes cannot be read', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await prisma.importBatch.update({ where: { id: outcome.batchId ?? '' }, data: { changes: [{ employeeId: 5 }] } });
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '')).toEqual({
      ok: false,
      message: 'This import was saved in a form that cannot be undone',
    });
  });

  it('refuses to undo an import after 24 hours', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const batch = await prisma.importBatch.findUniqueOrThrow({ where: { id: outcome.batchId ?? '' } });
    const later = new Date(batch.createdAt.getTime() + 25 * 3_600_000);
    expect(await undoImport(shop, admin, ACTOR, outcome.batchId ?? '', later)).toMatchObject({ ok: false });
  });
});

describe('emails', () => {
  it('queues each email once in the outbox and logs it, without sending in demo', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA } });
    const content = { subject: 'Hi', body: 'Hello' };
    expect(await queueEmail(shop, ana, 'LOW_BALANCE', 'low:1', content)).toBe(true);
    expect(await queueEmail(shop, ana, 'LOW_BALANCE', 'low:1', content)).toBe(false);
    expect(await prisma.emailMessage.findMany()).toMatchObject([
      { status: 'QUEUED', to: 'ana.silva@fernhill.example' },
    ]);
    expect(await prisma.auditEvent.findFirst({ where: { action: 'email.queued' } })).toMatchObject({
      summary: 'Email queued (not sent in demo): low-balance email to Ana Silva',
    });
  });

  it('never hands an email to a sender in demo mode, even when one is set up', async () => {
    const sent: string[] = [];
    setEmailSender({
      name: 'Test sender',
      send: (email) => {
        sent.push(email.to);
        return Promise.resolve();
      },
    });
    try {
      await createGroup();
      await importCsv('email,group\nana.silva@fernhill.example,Staff');
      const ana = await prisma.employee.findFirstOrThrow({ where: { customerId: ANA } });
      expect(await queueEmail(shop, ana, 'WELCOME', 'welcome:1', { subject: 'Hi', body: 'Hello' })).toBe(true);
    } finally {
      setEmailSender(null);
    }
    expect(sent).toEqual([]);
    expect(await prisma.emailMessage.findMany()).toMatchObject([{ status: 'QUEUED', sentAt: null }]);
    expect(await prisma.auditEvent.findFirst({ where: { action: 'email.queued' } })).toMatchObject({
      summary: 'Email queued (not sent in demo): welcome email to Ana Silva',
    });
  });

  it('queues a low-balance email once an order leaves less than 10%, and only once', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-7'), orderPayload(1007, '450.00', []), admin);
    expect(await prisma.emailMessage.count({ where: { kind: 'LOW_BALANCE' } })).toBe(0);
    await handleOrderCreated(delivery('o-8'), orderPayload(1008, '0.01', []), admin);
    await handleOrderCreated(delivery('o-9'), orderPayload(1009, '10.00', []), admin);
    expect(await prisma.emailMessage.count({ where: { kind: 'LOW_BALANCE' } })).toBe(1);
  });

  it('queues no low-balance email when the switch is off', async () => {
    await settings({ lowBalanceEmail: '' });
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    await handleOrderCreated(delivery('o-7'), orderPayload(1007, '460.00', []), admin);
    expect(await prisma.emailMessage.count({ where: { kind: 'LOW_BALANCE' } })).toBe(0);
  });

  it('emails new people from an import when asked', async () => {
    await createGroup();
    const outcome = await importCsv('email,group\nana.silva@fernhill.example,Staff', { emailNewPeople: true });
    expect(outcome.emailsQueued).toBe(1);
    expect(await prisma.emailMessage.findFirst()).toMatchObject({ kind: 'WELCOME' });
  });
});

describe('audit log', () => {
  it('filters by kind, person and date, and exports what the filter shows', async () => {
    await createGroup();
    await importCsv('email,group\nana.silva@fernhill.example,Staff');
    const imports = await listAuditEvents(shop.domain, { category: 'imports' });
    expect(imports.events.map((event) => event.action)).toEqual(['employees.imported']);
    const setup = await listAuditEvents(shop.domain, { category: 'setup' });
    expect(setup.events.map((event) => event.action)).toContain('group.created');
    expect((await listAuditEvents(shop.domain, { actor: 'nobody' })).events).toEqual([]);
    const exported = await auditEventsForExport(shop.domain, { sinceDays: 30 });
    expect(exported.truncated).toBe(false);
    expect(exported.events.length).toBeGreaterThan(2);
  });
});
