// Demo data for Fernhill Supply Co., the sample shop. It is written through the same services the admin
// pages use (and the webhook handlers, for orders), so the database and the in-memory Admin API agree. Dates are
// placed inside the current quarter (Oct, Nov and Dec for the fourth), then the audit log is moved to the
// times those things happened, so the overview and the history read like a store mid-quarter.

import prisma, { demoDatabase } from '../db.server';
import type { GroupInput, RuleInput } from '../lib/forms';
import { localDateAt, periodWindowAt, startOfLocalDay } from '../lib/time-zones';
import { addManualEntry, issueGroupStoreCredit } from './allowances.server';
import { audit } from './audit.server';
import { ensureShop, demoAdminClient } from './context.server';
import { DEMO_SHOP_DOMAIN, resetDemoAdminApi } from './demo.server';
import { importEmployees, removeAccess } from './employees.server';
import { saveGroup, saveRule, setRuleEnabled } from './groups.server';
import { enableCheckoutRules } from './sync.server';
import { handleCustomerUpdated, handleOrderCancelled, handleOrderCreated } from './webhooks.server';

const ACTOR = 'admin:demo';

const COLLECTION = {
  uniforms: { id: 'gid://shopify/Collection/4101', title: 'Staff Uniforms' },
  wholesale: { id: 'gid://shopify/Collection/4102', title: 'Wholesale Packs' },
  samples: { id: 'gid://shopify/Collection/4103', title: 'Samples' },
  clearance: { id: 'gid://shopify/Collection/4104', title: 'Clearance' },
};

const GROUP_DEFAULTS = { maxOrdersPerPeriod: null } as const;

const GROUPS: GroupInput[] = [
  {
    ...GROUP_DEFAULTS,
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
    ...GROUP_DEFAULTS,
    name: 'Staff',
    customerTag: 'staff',
    priority: 20,
    period: 'QUARTER',
    allowanceCents: 50000,
    issueStoreCredit: false,
    maxQuantityPerProduct: 3,
    // Raised to $300 on the 13th (it shows in the audit log).
    maxOrderValueCents: 25000,
  },
  {
    ...GROUP_DEFAULTS,
    name: 'Trade gold',
    customerTag: 'b2b-gold',
    priority: 30,
    period: 'QUARTER',
    allowanceCents: null,
    issueStoreCredit: false,
    maxQuantityPerProduct: null,
    maxOrderValueCents: null,
  },
];

const RULES: (RuleInput & { key: string })[] = [
  {
    key: 'uniforms',
    name: COLLECTION.uniforms.title,
    collectionIds: [COLLECTION.uniforms.id],
    collections: [COLLECTION.uniforms],
    allowedTags: ['staff', 'managers'],
    anyGroup: false,
    maxPerOrder: null,
    mode: 'HIDE',
    message: null,
    enabled: true,
  },
  {
    key: 'wholesale',
    name: COLLECTION.wholesale.title,
    collectionIds: [COLLECTION.wholesale.id],
    collections: [COLLECTION.wholesale],
    allowedTags: ['b2b-gold'],
    anyGroup: false,
    maxPerOrder: null,
    mode: 'BLOCK',
    message: '{product} is only available to trade customers.',
    enabled: true,
  },
  {
    key: 'samples',
    name: COLLECTION.samples.title,
    collectionIds: [COLLECTION.samples.id],
    collections: [COLLECTION.samples],
    allowedTags: [],
    anyGroup: true,
    maxPerOrder: 2,
    mode: 'BLOCK',
    message: null,
    enabled: true,
  },
  {
    key: 'clearance',
    name: COLLECTION.clearance.title,
    collectionIds: [COLLECTION.clearance.id],
    collections: [COLLECTION.clearance],
    allowedTags: ['managers'],
    anyGroup: false,
    maxPerOrder: null,
    mode: 'BLOCK',
    message: null,
    enabled: true,
  },
];

type Person = [first: string, last: string | null, email: string, group: string];

const FIRST_IMPORT: Person[] = [
  ['Ana', 'Silva', 'ana.silva@fernhill.example', 'Staff'],
  ['Tom', 'Becker', 'tom.becker@fernhill.example', 'Staff'],
  ['Lucia', 'Fernandez', 'lucia.fernandez@fernhill.example', 'Staff'],
  ['Hana', 'Kim', 'hana.kim@fernhill.example', 'Staff'],
  ['Elena', null, 'elena.rossi@fernhill.example', 'Staff'],
  ['Chloe', 'Martin', 'chloe.martin@fernhill.example', 'Staff'],
  ['Ivan', 'Novak', 'ivan.novak@fernhill.example', 'Staff'],
  ['Jade', 'Moreau', 'jade.moreau@fernhill.example', 'Staff'],
  ['Ben', 'Okafor', 'ben.okafor@fernhill.example', 'Managers'],
  ['Ama', 'Mensah', 'ama.mensah@fernhill.example', 'Managers'],
  ['Gus', 'Lindqvist', 'gus.lindqvist@fernhill.example', 'Managers'],
  ['Kenji', 'Ito', 'kenji@itoramenbar.example', 'Trade gold'],
  ['Marco', 'Bianchi', 'marco@bianchicafe.example', 'Trade gold'],
  ['Nora', 'Walsh', 'nora@walshdaughters.example', 'Trade gold'],
];

/** staff-dec.csv: two new people without a store account yet, and Elena's surname. */
const SECOND_IMPORT: Person[] = [
  ['Omar', 'Haddad', 'omar.haddad@fernhill.example', 'Staff'],
  ['Sam', 'Rivera', 'sam.rivera@fernhill.example', 'Staff'],
  ['Elena', 'Rossi', 'elena.rossi@fernhill.example', 'Staff'],
];

/** Orders: customer number, amount, month of the quarter (0-2), day, items, fixed order name. */
const ORDERS: { customer: number; amount: string; month: number; day: number; items: number; name?: string }[] = [
  // Staff
  { customer: 7001, amount: '210.00', month: 0, day: 8, items: 3 },
  { customer: 7001, amount: '190.00', month: 1, day: 12, items: 2 },
  { customer: 7001, amount: '88.00', month: 2, day: 13, items: 1 },
  { customer: 7002, amount: '175.00', month: 0, day: 15, items: 2 },
  { customer: 7002, amount: '220.00', month: 1, day: 3, items: 3 },
  { customer: 7002, amount: '74.00', month: 2, day: 11, items: 1 },
  { customer: 7003, amount: '160.00', month: 0, day: 22, items: 2 },
  { customer: 7003, amount: '180.00', month: 1, day: 19, items: 2 },
  { customer: 7003, amount: '116.00', month: 2, day: 13, items: 2 },
  { customer: 7004, amount: '298.00', month: 1, day: 28, items: 3, name: '#5006' },
  { customer: 7004, amount: '175.00', month: 2, day: 12, items: 2, name: '#5007' },
  { customer: 7005, amount: '130.00', month: 0, day: 9, items: 1 },
  { customer: 7005, amount: '180.00', month: 2, day: 5, items: 3 },
  { customer: 7006, amount: '120.00', month: 0, day: 27, items: 2 },
  { customer: 7006, amount: '145.00', month: 1, day: 21, items: 2 },
  { customer: 7007, amount: '107.00', month: 1, day: 7, items: 1 },
  { customer: 7007, amount: '133.00', month: 2, day: 8, items: 2 },
  { customer: 7008, amount: '110.00', month: 0, day: 30, items: 1 },
  { customer: 7008, amount: '175.00', month: 2, day: 3, items: 3 },
  // Managers
  { customer: 7009, amount: '120.00', month: 0, day: 17, items: 2 },
  { customer: 7009, amount: '96.50', month: 2, day: 6, items: 2, name: '#5002' },
  { customer: 7009, amount: '68.00', month: 2, day: 9, items: 1 },
  { customer: 7010, amount: '180.00', month: 1, day: 14, items: 3 },
  { customer: 7010, amount: '47.00', month: 2, day: 10, items: 1 },
  // Trade gold
  { customer: 7015, amount: '500.00', month: 0, day: 20, items: 12 },
  { customer: 7014, amount: '740.00', month: 1, day: 15, items: 18 },
  { customer: 7013, amount: '620.00', month: 2, day: 10, items: 14 },
];

function delivery(topic: string, id: string) {
  return { id: `demo-${id}`, shop: DEMO_SHOP_DOMAIN, topic };
}

/** Times inside the current quarter, in the store's time zone, never later than a minute before now. */
function clock(timeZone: string, now: Date) {
  const window = periodWindowAt(now, timeZone, 'QUARTER');
  const [year, month] = window.startDate.split('-').map(Number) as [number, number];
  const latest = now.getTime() - 60_000;
  const clamp = (date: Date) => new Date(Math.max(window.start.getTime(), Math.min(date.getTime(), latest)));
  const today = localDateAt(now, timeZone);
  return {
    quarterStart: window.start,
    /** Month 0-2 of the quarter, day of the month, hour and minute. */
    at(monthOffset: number, day: number, hour = 10, minute = 0) {
      const index = year * 12 + month - 1 + monthOffset;
      const local = { year: Math.floor(index / 12), month: (index % 12) + 1, day };
      return clamp(new Date(startOfLocalDay(local, timeZone).getTime() + (hour * 60 + minute) * 60_000));
    },
    /**
     * This morning's events, placed as if it were noon now: 11:40 is 20 minutes ago and 8:40 is 3 h 20 ago, so
     * the demo reads the same whatever time it is opened.
     */
    today(hour: number, minute: number) {
      const minutesBeforeNoon = 12 * 60 - (hour * 60 + minute);
      return clamp(new Date(now.getTime() - minutesBeforeNoon * 60_000));
    },
    daysAgo(days: number, hour: number, minute: number) {
      const start = startOfLocalDay(today, timeZone).getTime() - days * 86_400_000;
      return clamp(new Date(start + (hour * 60 + minute) * 60_000));
    },
  };
}

export async function seedDemoData(mode: 'seeded' | 'empty' | 'fresh', now = new Date()): Promise<void> {
  await prisma.shop.deleteMany({ where: { domain: DEMO_SHOP_DOMAIN } });
  await prisma.webhookDelivery.deleteMany({ where: { shopDomain: DEMO_SHOP_DOMAIN } });
  const shopify = resetDemoAdminApi();
  const admin = demoAdminClient();
  let shop = await ensureShop(DEMO_SHOP_DOMAIN, admin);
  if (mode === 'empty') return;
  const when = clock(shop.timezone, now);

  /** Runs a step, then moves the audit events it wrote to the time it happened. */
  const at = async <T>(time: Date, step: () => Promise<T>): Promise<T> => {
    const ids = async () =>
      (await prisma.auditEvent.findMany({ where: { shopDomain: DEMO_SHOP_DOMAIN }, select: { id: true } })).map(
        (event) => event.id,
      );
    const before = new Set(await ids());
    const result = await step();
    const added = (await ids()).filter((id) => !before.has(id));
    if (added.length) await prisma.auditEvent.updateMany({ where: { id: { in: added } }, data: { createdAt: time } });
    return result;
  };

  // A store halfway through setting up (the setup guide's screenshot): a group and a rule, 2 of 5 done.
  if (mode === 'fresh') {
    const staff = GROUPS[1];
    if (staff) await saveGroup(shop, admin, ACTOR, null, { ...staff, maxOrderValueCents: 30000 });
    await saveRule(shop, admin, ACTOR, null, { ...(RULES[0] as RuleInput) });
    return;
  }

  // Elena's store account has no surname yet: staff-dec.csv adds it.
  const elena = shopify.customer('gid://shopify/Customer/7005');
  if (elena) elena.lastName = null;

  // Oct 1: the store sets up its groups, rules and checkout.
  const groups = new Map<string, string>();
  const rules = new Map<string, string>();
  await at(when.at(0, 1, 9, 5), async () => {
    shop = await enableCheckoutRules(shop, admin, ACTOR);
    for (const input of GROUPS) {
      const saved = await saveGroup(shop, admin, ACTOR, null, input);
      if (!saved.ok) throw new Error(`Demo group ${input.name}: ${JSON.stringify(saved)}`);
      groups.set(input.name, saved.value.id);
    }
    for (const { key, ...input } of RULES) {
      const saved = await saveRule(shop, admin, ACTOR, null, input);
      if (saved.ok) rules.set(key, saved.value.id);
    }
  });

  const rows = (people: Person[], firstLine = 2) =>
    people.map(([firstName, lastName, email, group], index) => ({
      line: firstLine + index,
      email,
      firstName,
      lastName,
      groupId: groups.get(group) ?? '',
      groupName: group,
      customerId: null,
    }));
  await at(when.at(0, 1, 9, 20), () =>
    importEmployees(shop, admin, ACTOR, rows(FIRST_IMPORT), {
      createMissingCustomers: false,
      fileName: 'staff-q4.csv',
    }),
  );

  // Ben also carries the staff tag; Managers has the lower priority number, so that is his group.
  const ben = shopify.customer('gid://shopify/Customer/7009');
  if (ben) ben.tags = ['managers', 'staff'];
  await at(when.at(0, 2, 8, 0), () =>
    handleCustomerUpdated(
      delivery('customers/update', 'customer-7009'),
      {
        id: 7009,
        email: 'ben.okafor@fernhill.example',
        first_name: 'Ben',
        last_name: 'Okafor',
        tags: 'managers, staff',
        updated_at: when.at(0, 2, 8, 0).toISOString(),
      },
      admin,
    ),
  );

  // Dec 13: the Staff order cap went up to $300 (saved here so the orders below are checked against it).
  const staffId = groups.get('Staff');
  const staffInput = GROUPS[1];
  if (staffId && staffInput) {
    await at(when.daysAgo(1, 13, 51), () =>
      saveGroup(shop, admin, ACTOR, staffId, { ...staffInput, maxOrderValueCents: 30000 }),
    );
  }

  // Orders arrive as they would from Shopify: through the orders/create handler.
  let number = 4970;
  let cancelledOrder: number | null = null;
  const sorted = [...ORDERS].sort((a, b) => a.month - b.month || a.day - b.day);
  for (const [index, order] of sorted.entries()) {
    const id = 6_100_000 + index;
    const name = order.name ?? `#${String(number++)}`;
    const placed = when.at(order.month, order.day, 9 + (index % 8), (index * 13) % 60);
    await at(placed, () =>
      handleOrderCreated(
        delivery('orders/create', `order-${String(id)}`),
        {
          id,
          admin_graphql_api_id: `gid://shopify/Order/${String(id)}`,
          name,
          created_at: placed.toISOString(),
          current_subtotal_price_set: { shop_money: { amount: order.amount, currency_code: 'USD' } },
          customer: { id: order.customer },
          line_items: [{ quantity: order.items, product_id: 8000 + index, title: 'Order items' }],
        },
        admin,
      ),
    );
    if (name === '#5002') cancelledOrder = id;
  }

  // Dec 2: the clearance rule is paused for now.
  const clearance = rules.get('clearance');
  if (clearance) {
    const pausedAt = when.at(2, 2, 15, 30);
    await at(pausedAt, () => setRuleEnabled(shop, admin, ACTOR, clearance, false));
    await prisma.accessRule.update({ where: { id: clearance }, data: { pausedAt } });
  }

  // Gus leaves. His last top-up never got an answer from the store (the connection dropped).
  const gus = await prisma.employee.findFirst({
    where: { shopDomain: shop.domain, email: 'gus.lindqvist@fernhill.example' },
  });
  if (gus) {
    await at(when.daysAgo(5, 16, 10), async () => {
      shopify.failNext('network');
      await addManualEntry(
        shop,
        admin,
        ACTOR,
        { employeeId: gus.id, kind: 'TOP_UP', amountCents: 5000, note: 'Leaving gift', idempotencyKey: 'demo-gus-1' },
        now,
      );
    });
    await at(when.daysAgo(5, 16, 30), () => removeAccess(shop, admin, ACTOR, gus.id));
  }

  // Dec 13: a new file arrives and checkout stops one cart.
  await at(when.daysAgo(1, 14, 3), () =>
    importEmployees(shop, admin, ACTOR, rows(SECOND_IMPORT), {
      createMissingCustomers: false,
      fileName: 'staff-dec.csv',
    }),
  );
  const lucia = await prisma.employee.findFirst({
    where: { shopDomain: shop.domain, email: 'lucia.fernandez@fernhill.example' },
  });
  if (lucia) {
    await at(when.daysAgo(1, 16, 25), () =>
      audit(prisma, shop.domain, {
        actor: 'checkout',
        action: 'checkout.stopped',
        subjectType: 'employee',
        subjectId: lucia.id,
        summary: 'Checkout stopped a cart for Lucia Fernandez: over the $300 order cap',
        detail: {
          kind: 'orderCap',
          cart: [
            { title: 'Chef jacket', quantity: 3, price: '45.00', collection: 'Staff Uniforms' },
            { title: 'Kitchen clogs', quantity: 3, price: '68.00', collection: 'Staff Uniforms' },
          ],
        },
      }),
    );
  }

  // Shoppers without the right tag stopped by the rules this month (the counts on the Rules page).
  const stopped: [string, string, number][] = [
    ['uniforms', 'a signed-in customer without a group tag', 9],
    ['uniforms', 'a shopper who was not signed in', 7],
    ['uniforms', 'a signed-in customer without a group tag', 3],
    ['wholesale', 'Tom Becker (Staff)', 4],
  ];
  for (const [key, who, days] of stopped) {
    const ruleId = rules.get(key);
    const rule = RULES.find((item) => item.key === key);
    if (!ruleId || !rule) continue;
    await at(when.daysAgo(days, 12, 15), () =>
      audit(prisma, shop.domain, {
        actor: 'checkout',
        action: 'checkout.stopped',
        subjectType: 'rule',
        subjectId: ruleId,
        summary: `Checkout stopped a cart for ${who}: ${rule.name} is limited`,
        detail: { kind: 'notAllowed', ruleId },
      }),
    );
  }

  // Today.
  if (cancelledOrder !== null) {
    const id = cancelledOrder;
    await at(when.today(8, 40), () =>
      handleOrderCancelled(
        delivery('orders/cancelled', `cancel-${String(id)}`),
        { id, admin_graphql_api_id: `gid://shopify/Order/${String(id)}` },
        admin,
      ),
    );
  }
  // A retail customer tagged "staff" in the Shopify admin joins the Staff group on their own.
  const priya = shopify.customer('gid://shopify/Customer/7016');
  if (priya) priya.tags = ['staff'];
  await at(when.today(9, 12), () =>
    handleCustomerUpdated(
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
    ),
  );
  const hana = await prisma.employee.findFirst({
    where: { shopDomain: shop.domain, email: 'hana.kim@fernhill.example' },
  });
  if (hana) {
    await at(when.today(10, 2), () =>
      addManualEntry(
        shop,
        admin,
        ACTOR,
        {
          employeeId: hana.id,
          kind: 'TOP_UP',
          amountCents: 15000,
          note: 'Safety boots',
          idempotencyKey: 'demo-topup-1',
        },
        now,
      ),
    );
  }
  const managers = groups.get('Managers');
  if (managers) await at(when.today(11, 40), () => issueGroupStoreCredit(shop, admin, ACTOR, managers, now));

  // Ledger entries and people carry the dates they happened on, as the audit log does.
  await backdate(
    shop.domain,
    when.quarterStart,
    when.daysAgo(1, 14, 3),
    when.today(9, 12),
    when.today(10, 2),
    when.today(11, 40),
    when.today(8, 40),
  );
  // The demo store finished its setup guide when it last tried the preview, so the guide stays away even if
  // someone turns checkout rules off.
  const finished = when.at(0, 1, 9, 30);
  await prisma.shop.update({
    where: { domain: shop.domain },
    data: { previewTriedAt: finished, setupDismissedAt: finished },
  });
}

async function backdate(
  domain: string,
  quarterStart: Date,
  secondImport: Date,
  priyaJoined: Date,
  topUp: Date,
  creditIssued: Date,
  cancelled: Date,
) {
  const setup = new Date(quarterStart.getTime() + 9 * 3_600_000);
  await prisma.group.updateMany({ where: { shopDomain: domain }, data: { createdAt: setup } });
  await prisma.accessRule.updateMany({ where: { shopDomain: domain }, data: { createdAt: setup } });
  await prisma.employee.updateMany({
    where: { shopDomain: domain, email: { in: SECOND_IMPORT.slice(0, 2).map((person) => person[2]) } },
    data: { createdAt: secondImport, joinedGroupAt: secondImport },
  });
  await prisma.employee.updateMany({
    where: {
      shopDomain: domain,
      email: { notIn: [...SECOND_IMPORT.slice(0, 2).map((person) => person[2]), 'priya.shah@mail.example'] },
    },
    data: { createdAt: setup, joinedGroupAt: setup },
  });
  await prisma.employee.updateMany({
    where: { shopDomain: domain, email: 'priya.shah@mail.example' },
    data: { createdAt: priyaJoined, joinedGroupAt: priyaJoined },
  });
  await prisma.ledgerEntry.updateMany({
    where: { shopDomain: domain, kind: 'TOP_UP', note: 'Safety boots' },
    data: { createdAt: topUp },
  });
  await prisma.ledgerEntry.updateMany({
    where: { shopDomain: domain, kind: 'CREDIT_ISSUED' },
    data: { createdAt: creditIssued },
  });
  await prisma.ledgerEntry.updateMany({
    where: { shopDomain: domain, kind: 'REFUND' },
    data: { createdAt: cancelled },
  });
  await prisma.importBatch.updateMany({
    where: { shopDomain: domain, fileName: 'staff-dec.csv' },
    data: { createdAt: secondImport },
  });
  await prisma.importBatch.updateMany({
    where: { shopDomain: domain, fileName: 'staff-q4.csv' },
    data: { createdAt: setup },
  });
}

declare global {
  var demoSeeded: Promise<void> | undefined;
}

/**
 * In demo mode the Admin API lives in memory, so each server start begins from fresh demo data. The public demo's
 * database lives in memory too, and gets its tables first.
 */
export function ensureDemoSeeded(): Promise<void> {
  globalThis.demoSeeded ??= (async () => {
    await demoDatabase?.migrate();
    await seedDemoData('seeded');
  })().catch((error: unknown) => {
    globalThis.demoSeeded = undefined;
    throw error;
  });
  return globalThis.demoSeeded;
}
