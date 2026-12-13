// Demo data for Fernhill Supply Co., the fake shop. It is written through the same services the admin
// pages use (and the webhook handlers, for orders), so the database and the fake Shopify agree.

import prisma from '../db.server';
import type { GroupInput, RuleInput } from '../lib/forms';
import { addManualEntry, issueGroupStoreCredit } from './allowances.server';
import { ensureShop, demoAdminClient } from './context.server';
import { DEMO_SHOP_DOMAIN, resetDemoAdminApi } from './demo.server';
import { importEmployees } from './employees.server';
import { saveGroup, saveRule } from './groups.server';
import { enableCheckoutRules } from './sync.server';
import { handleCustomerUpdated, handleOrderCancelled, handleOrderCreated } from './webhooks.server';

const ACTOR = 'admin:demo';

const GROUPS: GroupInput[] = [
  {
    name: 'Managers',
    customerTag: 'managers',
    priority: 10,
    period: 'QUARTER',
    allowanceCents: 100000,
    issueStoreCredit: true,
    maxQuantityPerProduct: 5,
    maxOrderValueCents: 80000,
  },
  {
    name: 'Staff',
    customerTag: 'staff',
    priority: 20,
    period: 'QUARTER',
    allowanceCents: 50000,
    issueStoreCredit: false,
    maxQuantityPerProduct: 3,
    maxOrderValueCents: 30000,
  },
  {
    name: 'Trade gold',
    customerTag: 'b2b-gold',
    priority: 30,
    period: 'MONTH',
    allowanceCents: null,
    issueStoreCredit: false,
    maxQuantityPerProduct: 50,
    maxOrderValueCents: 500000,
  },
];

const RULES: RuleInput[] = [
  {
    name: 'Staff uniforms',
    collectionIds: ['gid://shopify/Collection/4101'],
    collections: [{ id: 'gid://shopify/Collection/4101', title: 'Staff Uniforms' }],
    allowedTags: ['staff', 'managers'],
    message: null,
    enabled: true,
  },
  {
    name: 'Trade packs',
    collectionIds: ['gid://shopify/Collection/4102'],
    collections: [{ id: 'gid://shopify/Collection/4102', title: 'Wholesale Packs' }],
    allowedTags: ['b2b-gold'],
    message: '{product} is sold to trade accounts only. Ask your account manager about opening one.',
    enabled: true,
  },
  {
    name: 'Samples',
    collectionIds: ['gid://shopify/Collection/4103'],
    collections: [{ id: 'gid://shopify/Collection/4103', title: 'Staff Samples' }],
    allowedTags: ['managers'],
    message: null,
    enabled: true,
  },
];

const EMPLOYEES_CSV_ROWS: [string, string, string, string][] = [
  ['ana.silva@fernhill.example', 'Ana', 'Silva', 'Managers'],
  ['ben.okafor@fernhill.example', 'Ben', 'Okafor', 'Staff'],
  ['chloe.martin@fernhill.example', 'Chloe', 'Martin', 'Staff'],
  ['dev.patel@fernhill.example', 'Dev', 'Patel', 'Managers'],
  ['elena.rossi@fernhill.example', 'Elena', 'Rossi', 'Staff'],
  ['farah.haddad@fernhill.example', 'Farah', 'Haddad', 'Staff'],
  ['gus.lindqvist@fernhill.example', 'Gus', 'Lindqvist', 'Staff'],
  ['hana.kim@fernhill.example', 'Hana', 'Kim', 'Staff'],
  ['ivan.novak@fernhill.example', 'Ivan', 'Novak', 'Staff'],
  ['jade.moreau@fernhill.example', 'Jade', 'Moreau', 'Staff'],
  ['marco@bianchicafe.example', 'Marco', 'Bianchi', 'Trade gold'],
  ['nora@walshdaughters.example', 'Nora', 'Walsh', 'Trade gold'],
];

const ORDERS: { customer: number; subtotal: string; daysAgo: number }[] = [
  { customer: 7002, subtotal: '184.00', daysAgo: 9 },
  { customer: 7002, subtotal: '96.50', daysAgo: 2 },
  { customer: 7003, subtotal: '240.00', daysAgo: 6 },
  { customer: 7005, subtotal: '62.00', daysAgo: 4 },
  { customer: 7001, subtotal: '415.00', daysAgo: 5 },
  { customer: 7008, subtotal: '298.00', daysAgo: 3 },
  { customer: 7008, subtotal: '175.00', daysAgo: 1 },
  { customer: 7013, subtotal: '1860.00', daysAgo: 7 },
];

function delivery(topic: string, id: string) {
  return { id: `demo-${id}`, shop: DEMO_SHOP_DOMAIN, topic };
}

export async function seedDemoData(mode: 'seeded' | 'empty', now = new Date()): Promise<void> {
  await prisma.shop.deleteMany({ where: { domain: DEMO_SHOP_DOMAIN } });
  await prisma.webhookDelivery.deleteMany({ where: { shopDomain: DEMO_SHOP_DOMAIN } });
  resetDemoAdminApi();
  const admin = demoAdminClient();
  let shop = await ensureShop(DEMO_SHOP_DOMAIN, admin);
  if (mode === 'empty') return;

  shop = await enableCheckoutRules(shop, admin, ACTOR);
  const groups = new Map<string, string>();
  for (const input of GROUPS) {
    const saved = await saveGroup(shop, admin, ACTOR, null, input);
    if (!saved.ok) throw new Error(`Demo group ${input.name}: ${JSON.stringify(saved.errors)}`);
    groups.set(input.name, saved.value.id);
  }
  for (const input of RULES) await saveRule(shop, admin, ACTOR, null, input);

  await importEmployees(
    shop,
    admin,
    ACTOR,
    EMPLOYEES_CSV_ROWS.map(([email, firstName, lastName, group], index) => ({
      line: index + 2,
      email,
      firstName,
      lastName,
      groupId: groups.get(group) ?? '',
      groupName: group,
      customerId: null,
    })),
    { createMissingCustomers: false },
  );

  // Orders arrive as they would from Shopify: through the orders/create handler.
  for (const [index, order] of ORDERS.entries()) {
    const id = 5001 + index;
    const placed = new Date(now.getTime() - order.daysAgo * 86_400_000);
    await handleOrderCreated(
      delivery('orders/create', `order-${String(id)}`),
      {
        id,
        admin_graphql_api_id: `gid://shopify/Order/${String(id)}`,
        name: `#${String(id)}`,
        created_at: placed.toISOString(),
        current_subtotal_price_set: { shop_money: { amount: order.subtotal, currency_code: 'USD' } },
        customer: { id: order.customer },
      },
      admin,
    );
  }
  await handleOrderCancelled(
    delivery('orders/cancelled', 'cancel-5002'),
    { id: 5002, admin_graphql_api_id: 'gid://shopify/Order/5002' },
    admin,
  );

  // A retail customer tagged "staff" in the Shopify admin joins the Staff group on their own.
  await handleCustomerUpdated(
    delivery('customers/update', 'customer-7016'),
    {
      id: 7016,
      email: 'priya.shah@mail.example',
      first_name: 'Priya',
      last_name: 'Shah',
      tags: 'staff',
      updated_at: now.toISOString(),
    },
    admin,
  );

  const hana = await prisma.employee.findFirst({
    where: { shopDomain: shop.domain, email: 'hana.kim@fernhill.example' },
  });
  if (hana) {
    await addManualEntry(
      shop,
      admin,
      ACTOR,
      { employeeId: hana.id, kind: 'TOP_UP', amountCents: 15000, note: 'Safety boots', idempotencyKey: 'demo-topup-1' },
      now,
    );
  }
  const managers = groups.get('Managers');
  if (managers) await issueGroupStoreCredit(shop, admin, ACTOR, managers, now);
}

declare global {
  var demoSeeded: Promise<void> | undefined;
}

/** In demo mode the fake Shopify lives in memory, so each server start begins from fresh demo data. */
export function ensureDemoSeeded(): Promise<void> {
  globalThis.demoSeeded ??= seedDemoData('seeded').catch((error: unknown) => {
    globalThis.demoSeeded = undefined;
    throw error;
  });
  return globalThis.demoSeeded;
}
