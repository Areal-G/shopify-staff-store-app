// The store behind the in-memory Admin API: one demo shop with collections, customers, a checkout
// validation and store credit accounts. Demo mode and the tests read and change it through GraphQL only,
// exactly as the app talks to Shopify.

export interface MemoryCustomer {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  tags: string[];
  /** Defaults to true; false for a storefront sign-up nobody confirmed. */
  verifiedEmail?: boolean;
  metafields: Map<string, { type: string; value: string }>;
}

export interface MemoryCollection {
  id: string;
  title: string;
  productsCount: number;
}

export interface MemoryProduct {
  id: string;
  title: string;
  priceCents: number;
  collectionIds: string[];
}

export interface MemoryThemeFile {
  filename: string;
  content: string;
}

export interface MemoryValidation {
  id: string;
  title: string;
  functionHandle: string;
  enabled: boolean;
  blockOnFailure: boolean;
  metafields: Map<string, { type: string; value: string }>;
}

export interface MemoryStoreCreditTransaction {
  id: string;
  amount: string;
  currencyCode: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface MemoryStoreCreditAccount {
  id: string;
  ownerId: string;
  currencyCode: string;
  balance: number; // minor units
  transactions: MemoryStoreCreditTransaction[];
}

export interface MemoryShopState {
  shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string };
  functionHandles: string[];
  collections: MemoryCollection[];
  products: MemoryProduct[];
  /** Files of the live theme, for the account-block check. */
  themeFiles: MemoryThemeFile[];
  customers: Map<string, MemoryCustomer>;
  validations: Map<string, MemoryValidation>;
  storeCredit: Map<string, MemoryStoreCreditAccount>;
  nextId: number;
  /** Every operation name received, in order (for tests). */
  calls: string[];
}

export const DEMO_SHOP_DOMAIN = 'fernhill-supply.myshopify.com';

// Fernhill's people. Staff and managers carry their group tag; trade customers carry b2b-gold; the retail
// customers have no tag (Priya Shah gets "staff" from the demo seed, as if tagged in the Shopify admin).
const STAFF = [
  ['Ana', 'Silva'],
  ['Tom', 'Becker'],
  ['Lucia', 'Fernandez'],
  ['Hana', 'Kim'],
  ['Elena', 'Rossi'],
  ['Chloe', 'Martin'],
  ['Ivan', 'Novak'],
  ['Jade', 'Moreau'],
] as const;

const MANAGERS = [
  ['Ben', 'Okafor'],
  ['Ama', 'Mensah'],
  ['Gus', 'Lindqvist'],
] as const;

const TRADE = [
  ['Kenji', 'Ito', 'Ito Ramen Bar'],
  ['Marco', 'Bianchi', 'Bianchi Cafe'],
  ['Nora', 'Walsh', 'Walsh & Daughters'],
] as const;

const RETAIL = [
  ['Priya', 'Shah'],
  ['Quinn', 'Doyle'],
  ['Rosa', 'Alvarez'],
] as const;

const COLLECTION = {
  uniforms: 'gid://shopify/Collection/4101',
  wholesale: 'gid://shopify/Collection/4102',
  samples: 'gid://shopify/Collection/4103',
  clearance: 'gid://shopify/Collection/4104',
  accessories: 'gid://shopify/Collection/4105',
  kitchen: 'gid://shopify/Collection/4106',
} as const;

const PRODUCTS: [string, number, (keyof typeof COLLECTION)[]][] = [
  ['Chef jacket', 4500, ['uniforms']],
  ['Bib apron', 2200, ['uniforms']],
  ['Kitchen clogs', 6800, ['uniforms']],
  ['Safety boots', 12900, ['uniforms']],
  ['Coffee beans 5 kg', 12000, ['wholesale']],
  ['Olive oil 10 L', 9600, ['wholesale']],
  ['Spice sampler', 1800, ['samples']],
  ['Tea sampler', 1500, ['samples']],
  ['Copper pan (last season)', 5400, ['clearance', 'kitchen']],
  ['Wool scarf', 3000, ['accessories']],
  ['Canvas tote', 1900, ['accessories']],
  ['Chef knife 8"', 8900, ['kitchen']],
  ['Cutting board', 3400, ['kitchen']],
];

function customer(id: number, firstName: string, lastName: string, email: string, tags: string[]): MemoryCustomer {
  return { id: `gid://shopify/Customer/${id}`, email, firstName, lastName, tags, metafields: new Map() };
}

/** A fresh copy of the demo shop. Customer IDs are fixed so seeded app data can point at them. */
export function createDemoShop(domain = DEMO_SHOP_DOMAIN): MemoryShopState {
  const customers = new Map<string, MemoryCustomer>();
  let id = 7001;
  for (const [first, last] of STAFF) {
    const c = customer(id++, first, last, `${first.toLowerCase()}.${last.toLowerCase()}@fernhill.example`, ['staff']);
    customers.set(c.id, c);
  }
  for (const [first, last] of MANAGERS) {
    const c = customer(id++, first, last, `${first.toLowerCase()}.${last.toLowerCase()}@fernhill.example`, [
      'managers',
    ]);
    customers.set(c.id, c);
  }
  // Fixed IDs: trade customers from 7013, retail from 7016 (Priya Shah).
  id = 7013;
  for (const [first, last, company] of TRADE) {
    const slug = company.toLowerCase().replace(/[^a-z]+/g, '');
    const c = customer(id++, first, last, `${first.toLowerCase()}@${slug}.example`, ['b2b-gold']);
    customers.set(c.id, c);
  }
  for (const [first, last] of RETAIL) {
    const c = customer(id++, first, last, `${first.toLowerCase()}.${last.toLowerCase()}@mail.example`, []);
    customers.set(c.id, c);
  }
  return {
    shop: {
      name: 'Fernhill Supply Co.',
      myshopifyDomain: domain,
      currencyCode: 'USD',
      ianaTimezone: 'America/New_York',
    },
    functionHandles: ['staff-store-validation'],
    collections: [
      { id: COLLECTION.uniforms, title: 'Staff Uniforms', productsCount: 24 },
      { id: COLLECTION.wholesale, title: 'Wholesale Packs', productsCount: 9 },
      { id: COLLECTION.samples, title: 'Samples', productsCount: 6 },
      { id: COLLECTION.clearance, title: 'Clearance', productsCount: 12 },
      { id: COLLECTION.accessories, title: 'Accessories', productsCount: 18 },
      { id: COLLECTION.kitchen, title: 'Kitchen', productsCount: 42 },
    ],
    products: PRODUCTS.map(([title, priceCents, collections], index) => ({
      id: `gid://shopify/Product/${String(8001 + index)}`,
      title,
      priceCents,
      collectionIds: collections.map((key) => COLLECTION[key]),
    })),
    themeFiles: [
      {
        filename: 'templates/customers/account.json',
        content: JSON.stringify({
          sections: {
            main: {
              type: 'main-account',
              blocks: {
                allowance: {
                  type: 'shopify://apps/staff-store/blocks/staff-allowance/00000000-0000-0000-0000-000000000000',
                },
              },
            },
          },
        }),
      },
    ],
    customers,
    validations: new Map(),
    storeCredit: new Map(),
    nextId: 9000,
    calls: [],
  };
}
