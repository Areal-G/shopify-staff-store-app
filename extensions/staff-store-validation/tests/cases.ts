// Checkout scenarios for the Function. Each case is a Function input (shaped exactly like the input
// query's result) and the errors it must produce. tests/fixtures/*.json are generated from these by
// `npm run fixtures -w extensions/staff-store-validation` and run through the compiled WebAssembly too.

import type { CartValidationsGenerateRunInput } from '../generated/api';

export const CONFIG = {
  v: 1,
  currency: 'USD',
  groups: [
    {
      tag: 'b2b-gold',
      name: 'B2B Gold',
      period: 'MONTH',
      allowanceCents: null,
      maxQuantityPerProduct: 50,
      maxOrderValueCents: 500000,
    },
    {
      tag: 'staff',
      name: 'Staff',
      period: 'QUARTER',
      allowanceCents: 50000,
      maxQuantityPerProduct: 3,
      maxOrderValueCents: 30000,
    },
  ],
  rules: [
    {
      id: 'rule-uniforms',
      name: 'Staff uniforms',
      collectionIds: ['gid://shopify/Collection/101'],
      allowedTags: ['staff'],
      message: null,
    },
    {
      id: 'rule-wholesale',
      name: 'Wholesale packs',
      collectionIds: ['gid://shopify/Collection/202'],
      allowedTags: ['b2b-gold', 'staff'],
      message: 'Wholesale packs are for trade accounts. Sign in with your trade account to buy {product}.',
    },
  ],
};

const COLLECTIONS = ['gid://shopify/Collection/101', 'gid://shopify/Collection/202'];
const TAGS = ['b2b-gold', 'staff'];

const FLEECE = { id: 'gid://shopify/Product/1', title: 'Staff Fleece', collections: ['gid://shopify/Collection/101'] };
const COFFEE = {
  id: 'gid://shopify/Product/2',
  title: 'Coffee Beans 12-Pack',
  collections: ['gid://shopify/Collection/202'],
};
const MUG = { id: 'gid://shopify/Product/3', title: 'Logo Mug', collections: [] as string[] };

type Product = typeof FLEECE;

interface CartOptions {
  date?: string;
  subtotal: string;
  currency?: string;
  customer?: { tags: string[]; allowance?: unknown } | null;
  lines: { product: Product | null; quantity: number }[];
  config?: unknown;
}

function input({
  date = '2026-12-14',
  subtotal,
  currency = 'USD',
  customer = null,
  lines,
  config = CONFIG,
}: CartOptions) {
  return {
    shop: { localTime: { date } },
    validation: { config: config === null ? null : { jsonValue: config } },
    cart: {
      cost: { subtotalAmount: { amount: subtotal, currencyCode: currency } },
      buyerIdentity: {
        customer: customer
          ? {
              id: 'gid://shopify/Customer/9001',
              hasTags: TAGS.map((tag) => ({ tag, hasTag: customer.tags.includes(tag) })),
              allowance: customer.allowance === undefined ? null : { jsonValue: customer.allowance },
            }
          : null,
      },
      lines: lines.map(({ product, quantity }) => ({
        quantity,
        merchandise: product
          ? {
              __typename: 'ProductVariant',
              product: {
                id: product.id,
                title: product.title,
                inCollections: COLLECTIONS.map((collectionId) => ({
                  collectionId,
                  isMember: product.collections.includes(collectionId),
                })),
              },
            }
          : { __typename: 'CustomProduct' },
      })),
    },
  } as unknown as CartValidationsGenerateRunInput;
}

const snapshot = (remainingCents: number | null, periodKey = '2026-Q4', groupTag = 'staff', orders?: number) => ({
  v: 1,
  groupTag,
  period: 'QUARTER',
  periodKey,
  remainingCents,
  currency: 'USD',
  ...(orders === undefined ? {} : { orders }),
});

/** A snapshot for a group on another period, or with quarters that start in another month. */
const periodSnapshot = (period: string, periodKey: string, remainingCents: number) => ({
  v: 1,
  groupTag: 'staff',
  period,
  periodKey,
  remainingCents,
  currency: 'USD',
});

/** The Staff group on another period. */
const staffOn = (period: string, extra: Record<string, unknown> = {}) => ({
  ...CONFIG,
  ...extra,
  groups: [CONFIG.groups[0], { ...CONFIG.groups[1], period }],
});

const ORDERS_LIMIT = (limit: number) => ({
  ...CONFIG,
  groups: [CONFIG.groups[0], { ...CONFIG.groups[1], maxOrdersPerPeriod: limit }],
});

/** The Staff group paid by store credit: no balance checked at checkout, staff pay the rest by card. */
const STORE_CREDIT_STAFF = { ...CONFIG.groups[1], allowanceCents: null };

export interface Case {
  name: string;
  description: string;
  input: CartValidationsGenerateRunInput;
  errors: string[];
}

export const CASES: Case[] = [
  {
    name: 'staff-within-limits',
    description: 'Staff member buys two uniforms within every limit',
    input: input({
      subtotal: '120.00',
      customer: { tags: ['staff'], allowance: snapshot(30000) },
      lines: [{ product: FLEECE, quantity: 2 }],
    }),
    errors: [],
  },
  {
    name: 'guest-restricted-product',
    description: 'A shopper who is not signed in cannot buy a staff-only product',
    input: input({ subtotal: '60.00', lines: [{ product: FLEECE, quantity: 1 }] }),
    errors: ['Sign in with an eligible account to buy Staff Fleece.'],
  },
  {
    name: 'wrong-tag',
    description: 'A trade customer cannot buy staff uniforms',
    input: input({ subtotal: '60.00', customer: { tags: ['b2b-gold'] }, lines: [{ product: FLEECE, quantity: 1 }] }),
    errors: ['Staff Fleece is not available on your account.'],
  },
  {
    name: 'custom-rule-message',
    description: 'The rule’s own message is used, with the product name filled in',
    input: input({ subtotal: '45.00', customer: { tags: [] }, lines: [{ product: COFFEE, quantity: 1 }] }),
    errors: ['Wholesale packs are for trade accounts. Sign in with your trade account to buy Coffee Beans 12-Pack.'],
  },
  {
    name: 'quantity-across-variants',
    description: 'Two sizes of the same product count together against the per-product limit',
    input: input({
      subtotal: '240.00',
      customer: { tags: ['staff'] },
      lines: [
        { product: FLEECE, quantity: 2 },
        { product: FLEECE, quantity: 2 },
      ],
    }),
    errors: ['Staff Fleece: you can buy up to 3 with your Staff account.'],
  },
  {
    name: 'order-value-limit',
    description: 'A staff order above the per-order maximum',
    input: input({
      subtotal: '350.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: MUG, quantity: 3 }],
    }),
    errors: ['Staff orders can be up to $300.00. This one is $350.00.'],
  },
  {
    name: 'allowance-exceeded',
    description: 'The order is more than what is left of the quarter’s allowance',
    input: input({
      subtotal: '250.00',
      customer: { tags: ['staff'], allowance: snapshot(12000) },
      lines: [{ product: MUG, quantity: 2 }],
    }),
    errors: ['This order is $250.00. You have $120.00 left of your Staff allowance.'],
  },
  {
    name: 'allowance-used-up',
    description: 'Nothing left this quarter',
    input: input({
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: snapshot(0) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: ['You have used your Staff allowance. It starts again at the next reset.'],
  },
  {
    name: 'exactly-the-remaining-allowance',
    description: 'Spending exactly what is left is allowed',
    input: input({
      subtotal: '120.00',
      customer: { tags: ['staff'], allowance: snapshot(12000) },
      lines: [{ product: MUG, quantity: 2 }],
    }),
    errors: [],
  },
  {
    name: 'new-period-starts-full',
    description: 'A snapshot from last quarter is ignored: the new quarter starts with the full allowance',
    input: input({
      date: '2027-01-01',
      subtotal: '250.00',
      customer: { tags: ['staff'], allowance: snapshot(0, '2026-Q4') },
      lines: [{ product: MUG, quantity: 2 }],
    }),
    errors: [],
  },
  {
    name: 'group-priority',
    description: 'A customer in both groups gets the first group in priority order (B2B Gold: 50 per product)',
    input: input({
      subtotal: '240.00',
      customer: { tags: ['staff', 'b2b-gold'] },
      lines: [{ product: COFFEE, quantity: 10 }],
    }),
    errors: [],
  },
  {
    name: 'several-problems',
    description: 'Every problem is reported at once',
    input: input({
      subtotal: '400.00',
      customer: { tags: [] },
      lines: [
        { product: FLEECE, quantity: 1 },
        { product: COFFEE, quantity: 1 },
      ],
    }),
    errors: [
      'Staff Fleece is not available on your account.',
      'Wholesale packs are for trade accounts. Sign in with your trade account to buy Coffee Beans 12-Pack.',
    ],
  },
  {
    name: 'other-currency',
    description: 'Money limits are in the shop currency; a staff cart in EUR is asked to switch',
    input: input({
      subtotal: '50.00',
      currency: 'EUR',
      customer: { tags: ['staff'] },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: ['Staff orders must be paid in USD. Switch the store currency to continue.'],
  },
  {
    name: 'snapshot-in-another-currency',
    description: 'A balance written before the shop changed currency is ignored: the full allowance applies',
    input: input({
      subtotal: '250.00',
      customer: { tags: ['staff'], allowance: { ...snapshot(0), currency: 'CAD' } },
      lines: [{ product: MUG, quantity: 2 }],
    }),
    errors: [],
  },
  {
    name: 'snapshot-from-another-group',
    description: 'A balance written for another group is ignored, and that group is the one checked',
    input: input({
      subtotal: '600.00',
      customer: { tags: ['staff'], allowance: snapshot(100000, '2026-Q4', 'managers') },
      lines: [{ product: MUG, quantity: 2 }],
    }),
    errors: [
      'Staff orders can be up to $300.00. This one is $600.00.',
      'This order is $600.00. You have $500.00 left of your Staff allowance.',
    ],
  },
  {
    name: 'quantity-limit-in-another-currency',
    description: 'A group with only a quantity limit has nothing to convert: a cart in EUR is checked as usual',
    input: input({
      subtotal: '75.00',
      currency: 'EUR',
      customer: { tags: ['b2b-gold'] },
      lines: [{ product: COFFEE, quantity: 3 }],
      config: {
        ...CONFIG,
        groups: [{ ...CONFIG.groups[0], maxQuantityPerProduct: 2, maxOrderValueCents: null }],
      },
    }),
    errors: ['Coffee Beans 12-Pack: you can buy up to 2 with your B2B Gold account.'],
  },
  {
    name: 'message-names-the-product-twice',
    description: 'Every {product} in a custom message is replaced',
    input: input({
      subtotal: '40.00',
      lines: [{ product: COFFEE, quantity: 1 }],
      config: {
        ...CONFIG,
        rules: [{ ...CONFIG.rules[1], message: '{product} is for trade accounts. Ask us about {product}.' }],
      },
    }),
    errors: ['Coffee Beans 12-Pack is for trade accounts. Ask us about Coffee Beans 12-Pack.'],
  },
  {
    name: 'regular-customer',
    description: 'A customer outside every group buys unrestricted products without limits',
    input: input({ subtotal: '9000.00', customer: { tags: [] }, lines: [{ product: MUG, quantity: 400 }] }),
    errors: [],
  },
  {
    name: 'custom-line-ignored',
    description: 'Custom (non-product) lines are not subject to product rules',
    input: input({ subtotal: '20.00', lines: [{ product: null, quantity: 9 }] }),
    errors: [],
  },
  {
    name: 'no-config',
    description: 'Before the app is set up nothing is restricted',
    input: input({ subtotal: '60.00', lines: [{ product: FLEECE, quantity: 1 }], config: null }),
    errors: [],
  },
  {
    name: 'unreadable-config',
    description: 'A config the Function cannot read blocks checkout instead of selling restricted products',
    input: input({ subtotal: '60.00', lines: [{ product: MUG, quantity: 1 }], config: { v: 99 } }),
    errors: ['Checkout is unavailable right now. Please try again in a few minutes.'],
  },
  {
    name: 'warn-only-lets-everything-through',
    description: 'In Warn only mode checkout never stops a cart (the bag shows the messages, orders are logged)',
    input: input({
      subtotal: '600.00',
      customer: { tags: ['b2b-gold'] },
      lines: [
        { product: FLEECE, quantity: 9 },
        { product: COFFEE, quantity: 1 },
      ],
      config: { ...CONFIG, mode: 'WARN' },
    }),
    errors: [],
  },
  {
    name: 'warn-only-still-blocks-unreadable-config',
    description: 'Warn only does not hide a config the Function cannot read',
    input: input({ subtotal: '60.00', lines: [{ product: MUG, quantity: 1 }], config: { v: 99, mode: 'WARN' } }),
    errors: ['Checkout is unavailable right now. Please try again in a few minutes.'],
  },
  {
    name: 'store-credit-group-pays-the-rest-by-card',
    description: 'A store credit group has no balance at checkout: an order above the credit goes through',
    input: input({
      subtotal: '280.00',
      customer: { tags: ['staff'], allowance: snapshot(null) },
      lines: [{ product: FLEECE, quantity: 2 }],
      config: { ...CONFIG, groups: [CONFIG.groups[0], STORE_CREDIT_STAFF] },
    }),
    errors: [],
  },
  {
    name: 'orders-per-period',
    description: 'A group allowed 2 orders a quarter cannot place a third',
    input: input({
      subtotal: '40.00',
      customer: { tags: ['staff'], allowance: snapshot(30000, '2026-Q4', 'staff', 2) },
      lines: [{ product: FLEECE, quantity: 1 }],
      config: { ...CONFIG, groups: [CONFIG.groups[0], { ...CONFIG.groups[1], maxOrdersPerPeriod: 2 }] },
    }),
    errors: ['Staff accounts can place 2 orders before the next reset. This would be one more.'],
  },
  {
    name: 'orders-per-period-new-period',
    description: 'Orders counted last quarter do not count in the new one',
    input: input({
      date: '2027-01-02',
      subtotal: '40.00',
      customer: { tags: ['staff'], allowance: snapshot(30000, '2026-Q4', 'staff', 2) },
      lines: [{ product: FLEECE, quantity: 1 }],
      config: { ...CONFIG, groups: [CONFIG.groups[0], { ...CONFIG.groups[1], maxOrdersPerPeriod: 2 }] },
    }),
    errors: [],
  },
  {
    name: 'edited-messages',
    description: 'Messages edited in Settings are used, with {limit}, {total}, {group} and {product} filled in',
    input: input({
      subtotal: '350.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: FLEECE, quantity: 4 }],
      config: {
        ...CONFIG,
        messages: {
          quantity: 'Max {limit} of {product} for {group}.',
          orderCap: '{group} cap: {limit}. Your bag: {total}.',
        },
      },
    }),
    errors: ['Max 3 of Staff Fleece for Staff.', 'Staff cap: $300.00. Your bag: $350.00.'],
  },
  {
    name: 'per-order-limit-on-a-collection',
    description: 'A rule that lets the groups buy a collection, 2 items per order across it',
    input: input({
      subtotal: '45.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: COFFEE, quantity: 3 }],
      config: {
        ...CONFIG,
        rules: [{ ...CONFIG.rules[1], allowedTags: ['b2b-gold', 'staff'], message: null, maxPerOrder: 2 }],
      },
    }),
    errors: ['Wholesale packs: you can buy up to 2 per order.'],
  },
  {
    name: 'paused-group-has-no-limits',
    description:
      'A customer in a paused group (B2B Gold) is still in it, ahead of Staff, and has no limits at checkout',
    input: input({
      subtotal: '900.00',
      customer: { tags: ['staff', 'b2b-gold'], allowance: snapshot(0) },
      lines: [{ product: COFFEE, quantity: 60 }],
      config: { ...CONFIG, groups: [{ ...CONFIG.groups[0], paused: true }, CONFIG.groups[1]] },
    }),
    errors: [],
  },
  {
    name: 'paused-group-keeps-access',
    description: 'Pausing a group turns off its limits, not what its people may buy',
    input: input({
      subtotal: '60.00',
      customer: { tags: ['staff'] },
      lines: [{ product: FLEECE, quantity: 9 }],
      config: { ...CONFIG, groups: [CONFIG.groups[0], { ...CONFIG.groups[1], paused: true }] },
    }),
    errors: [],
  },
  {
    name: 'order-cap-exactly',
    description: 'An order of exactly the per-order maximum goes through',
    input: input({
      subtotal: '300.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: [],
  },
  {
    name: 'order-cap-one-cent-over',
    description: 'One cent over the per-order maximum is stopped',
    input: input({
      subtotal: '300.01',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: ['Staff orders can be up to $300.00. This one is $300.01.'],
  },
  {
    name: 'allowance-one-cent-over',
    description: 'One cent more than what is left is stopped',
    input: input({
      subtotal: '120.01',
      customer: { tags: ['staff'], allowance: snapshot(12000) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: ['This order is $120.01. You have $120.00 left of your Staff allowance.'],
  },
  {
    name: 'allowance-overspent',
    description: 'An allowance taken below zero (an order placed before a limit was lowered) counts as used up',
    input: input({
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: snapshot(-500) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: ['You have used your Staff allowance. It starts again at the next reset.'],
  },
  {
    name: 'topped-up-above-allowance',
    description: 'A top-up is spendable at checkout, above the group allowance',
    input: input({
      subtotal: '550.00',
      customer: { tags: ['staff'], allowance: snapshot(65000) },
      lines: [{ product: MUG, quantity: 1 }],
      config: { ...CONFIG, groups: [CONFIG.groups[0], { ...CONFIG.groups[1], maxOrderValueCents: null }] },
    }),
    errors: [],
  },
  {
    name: 'quantity-exactly-the-limit',
    description: 'Exactly the per-product maximum goes through',
    input: input({
      subtotal: '90.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: FLEECE, quantity: 3 }],
    }),
    errors: [],
  },
  {
    name: 'collection-limit-exactly',
    description: 'Exactly the per-order maximum of a collection goes through',
    input: input({
      subtotal: '30.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: COFFEE, quantity: 2 }],
      config: { ...CONFIG, rules: [{ ...CONFIG.rules[1], message: null, maxPerOrder: 2 }] },
    }),
    errors: [],
  },
  {
    name: 'collection-limit-across-products',
    description: 'The per-order maximum of a collection adds up every product in it',
    input: input({
      subtotal: '45.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [
        { product: COFFEE, quantity: 1 },
        { product: { ...COFFEE, id: 'gid://shopify/Product/4', title: 'Tea Tins' }, quantity: 2 },
      ],
      config: { ...CONFIG, rules: [{ ...CONFIG.rules[1], message: null, maxPerOrder: 2 }] },
    }),
    errors: ['Wholesale packs: you can buy up to 2 per order.'],
  },
  {
    name: 'zero-total-cart-with-nothing-left',
    description: 'A free cart goes through even with nothing left',
    input: input({
      subtotal: '0.00',
      customer: { tags: ['staff'], allowance: snapshot(0) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: [],
  },
  {
    name: 'quarter-starting-in-february-same-quarter',
    description: 'With quarters starting in February, December is in the quarter that began in November',
    input: input({
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: periodSnapshot('QUARTER', '2026-11-Q', 0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: { ...CONFIG, quarterStartMonth: 2 },
    }),
    errors: ['You have used your Staff allowance. It starts again at the next reset.'],
  },
  {
    name: 'quarter-starting-in-february-next-quarter',
    description: 'With quarters starting in February, the new quarter starts on February 1',
    input: input({
      date: '2027-02-01',
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: periodSnapshot('QUARTER', '2026-11-Q', 0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: { ...CONFIG, quarterStartMonth: 2 },
    }),
    errors: [],
  },
  {
    name: 'never-resets',
    description: 'An allowance that never resets stays used up years later',
    input: input({
      date: '2031-05-02',
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: periodSnapshot('NEVER', 'all', 0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: staffOn('NEVER'),
    }),
    errors: ['You have used your Staff allowance. It starts again at the next reset.'],
  },
  {
    name: 'month-group-same-month',
    description: 'A monthly allowance used up stays used up within the month',
    input: input({
      date: '2026-11-30',
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: periodSnapshot('MONTH', '2026-11', 0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: staffOn('MONTH'),
    }),
    errors: ['You have used your Staff allowance. It starts again at the next reset.'],
  },
  {
    name: 'month-group-new-month',
    description: 'A monthly allowance starts full on the first of the month',
    input: input({
      date: '2026-12-01',
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: periodSnapshot('MONTH', '2026-11', 0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: staffOn('MONTH'),
    }),
    errors: [],
  },
  {
    name: 'year-group-new-year',
    description: 'A yearly allowance used up in 2026 starts full on January 1',
    input: input({
      date: '2027-01-01',
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: periodSnapshot('YEAR', '2026', 0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: staffOn('YEAR'),
    }),
    errors: [],
  },
  {
    name: 'orders-per-period-one-left',
    description: 'One order left of two goes through',
    input: input({
      subtotal: '40.00',
      customer: { tags: ['staff'], allowance: snapshot(30000, '2026-Q4', 'staff', 1) },
      lines: [{ product: FLEECE, quantity: 1 }],
      config: ORDERS_LIMIT(2),
    }),
    errors: [],
  },
  {
    name: 'orders-per-period-legacy-snapshot',
    description: 'A snapshot written before orders were counted is read as no orders yet',
    input: input({
      subtotal: '40.00',
      customer: { tags: ['staff'], allowance: snapshot(30000) },
      lines: [{ product: FLEECE, quantity: 1 }],
      config: ORDERS_LIMIT(1),
    }),
    errors: [],
  },
  {
    name: 'edited-allowance-messages',
    description: 'The edited allowance messages fill {limit}, {total} and {group}',
    input: input({
      subtotal: '250.00',
      customer: { tags: ['staff'], allowance: snapshot(12000) },
      lines: [{ product: MUG, quantity: 1 }],
      config: { ...CONFIG, messages: { allowance: 'Left {limit}, bag {total}' } },
    }),
    errors: ['Left $120.00, bag $250.00'],
  },
  {
    name: 'edited-allowance-used-message',
    description: 'The edited used-up message fills {group} and {total}',
    input: input({
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: snapshot(0) },
      lines: [{ product: MUG, quantity: 1 }],
      config: { ...CONFIG, messages: { allowanceUsed: '{group} done, bag {total}' } },
    }),
    errors: ['Staff done, bag $10.00'],
  },
  {
    name: 'edited-orders-message',
    description: 'The edited orders message fills {group} and {limit}',
    input: input({
      subtotal: '40.00',
      customer: { tags: ['staff'], allowance: snapshot(30000, '2026-Q4', 'staff', 2) },
      lines: [{ product: FLEECE, quantity: 1 }],
      config: { ...ORDERS_LIMIT(2), messages: { ordersPerPeriod: '{group}: {limit} max' } },
    }),
    errors: ['Staff: 2 max'],
  },
  {
    name: 'edited-access-message-signed-in',
    description: 'The edited not-allowed message fills {product}',
    input: input({
      subtotal: '30.00',
      customer: { tags: ['b2b-gold'] },
      lines: [{ product: FLEECE, quantity: 1 }],
      config: { ...CONFIG, messages: { notAllowed: 'No {product}' } },
    }),
    errors: ['No Staff Fleece'],
  },
  {
    name: 'edited-access-message-guest',
    description: 'The edited sign-in message fills {product}',
    input: input({
      subtotal: '30.00',
      lines: [{ product: FLEECE, quantity: 1 }],
      config: { ...CONFIG, messages: { signIn: 'Log in for {product}' } },
    }),
    errors: ['Log in for Staff Fleece'],
  },
  {
    name: 'edited-collection-message',
    description: 'The edited collection message fills {product} with the rule’s name, and {limit}',
    input: input({
      subtotal: '45.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: COFFEE, quantity: 3 }],
      config: {
        ...CONFIG,
        rules: [{ ...CONFIG.rules[1], message: null, maxPerOrder: 2 }],
        messages: { collectionPerOrder: '{product} max {limit}' },
      },
    }),
    errors: ['Wholesale packs max 2'],
  },
];

export function expectedOutput(errors: string[]) {
  return { operations: [{ validationAdd: { errors: errors.map((message) => ({ message, target: '$.cart' })) } }] };
}
