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

const snapshot = (remainingCents: number, periodKey = '2026-Q4', groupTag = 'staff') => ({
  v: 1,
  groupTag,
  period: 'QUARTER',
  periodKey,
  remainingCents,
  currency: 'USD',
});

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
    errors: ['You can buy at most 3 of Staff Fleece per order (you have 4).'],
  },
  {
    name: 'order-value-limit',
    description: 'A staff order above the per-order maximum',
    input: input({
      subtotal: '350.00',
      customer: { tags: ['staff'], allowance: snapshot(50000) },
      lines: [{ product: MUG, quantity: 3 }],
    }),
    errors: ['Staff orders are limited to $300.00. This cart is $350.00.'],
  },
  {
    name: 'allowance-exceeded',
    description: 'The order is more than what is left of the quarter’s allowance',
    input: input({
      subtotal: '250.00',
      customer: { tags: ['staff'], allowance: snapshot(12000) },
      lines: [{ product: MUG, quantity: 2 }],
    }),
    errors: ['This order ($250.00) is more than your remaining quarterly allowance ($120.00).'],
  },
  {
    name: 'allowance-used-up',
    description: 'Nothing left this quarter',
    input: input({
      subtotal: '10.00',
      customer: { tags: ['staff'], allowance: snapshot(0) },
      lines: [{ product: MUG, quantity: 1 }],
    }),
    errors: ['You have used your quarterly allowance. It renews at the start of the next quarter.'],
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
      'Staff orders are limited to $300.00. This cart is $600.00.',
      'This order ($600.00) is more than your remaining quarterly allowance ($500.00).',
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
    errors: ['You can buy at most 2 of Coffee Beans 12-Pack per order (you have 3).'],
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
];

export function expectedOutput(errors: string[]) {
  return { operations: [{ validationAdd: { errors: errors.map((message) => ({ message, target: '$.cart' })) } }] };
}
