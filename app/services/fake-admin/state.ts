// The in-memory store behind the fake Admin API: one demo shop with collections, customers, a checkout
// validation and store credit accounts. Demo mode and the tests read and change it through GraphQL only,
// exactly as the app talks to Shopify.

export interface FakeCustomer {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  tags: string[];
  /** Defaults to true; false for a storefront sign-up nobody confirmed. */
  verifiedEmail?: boolean;
  metafields: Map<string, { type: string; value: string }>;
}

export interface FakeCollection {
  id: string;
  title: string;
  productsCount: number;
}

export interface FakeValidation {
  id: string;
  title: string;
  functionHandle: string;
  enabled: boolean;
  blockOnFailure: boolean;
  metafields: Map<string, { type: string; value: string }>;
}

export interface FakeStoreCreditTransaction {
  id: string;
  amount: string;
  currencyCode: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface FakeStoreCreditAccount {
  id: string;
  ownerId: string;
  currencyCode: string;
  balance: number; // minor units
  transactions: FakeStoreCreditTransaction[];
}

export interface FakeShopState {
  shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string };
  functionHandles: string[];
  collections: FakeCollection[];
  customers: Map<string, FakeCustomer>;
  validations: Map<string, FakeValidation>;
  storeCredit: Map<string, FakeStoreCreditAccount>;
  nextId: number;
  /** Every operation name received, in order (for tests). */
  calls: string[];
}

export const DEMO_SHOP_DOMAIN = 'fernhill-supply.myshopify.com';

const STAFF = [
  ['Ana', 'Silva'],
  ['Ben', 'Okafor'],
  ['Chloe', 'Martin'],
  ['Dev', 'Patel'],
  ['Elena', 'Rossi'],
  ['Farah', 'Haddad'],
  ['Gus', 'Lindqvist'],
  ['Hana', 'Kim'],
  ['Ivan', 'Novak'],
  ['Jade', 'Moreau'],
  ['Kofi', 'Mensah'],
  ['Lucia', 'Fernandez'],
] as const;

const TRADE = [
  ['Marco', 'Bianchi', 'Bianchi Cafe'],
  ['Nora', 'Walsh', 'Walsh & Daughters'],
  ['Omar', 'Aziz', 'Aziz Market'],
] as const;

const RETAIL = [
  ['Priya', 'Shah'],
  ['Quinn', 'Doyle'],
  ['Rosa', 'Alvarez'],
] as const;

function customer(id: number, firstName: string, lastName: string, email: string, tags: string[]): FakeCustomer {
  return { id: `gid://shopify/Customer/${id}`, email, firstName, lastName, tags, metafields: new Map() };
}

/** A fresh copy of the demo shop. Customer IDs are fixed so seeded app data can point at them. */
export function createDemoShop(domain = DEMO_SHOP_DOMAIN): FakeShopState {
  const customers = new Map<string, FakeCustomer>();
  let id = 7001;
  for (const [first, last] of STAFF) {
    const c = customer(id++, first, last, `${first.toLowerCase()}.${last.toLowerCase()}@fernhill.example`, ['staff']);
    customers.set(c.id, c);
  }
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
      { id: 'gid://shopify/Collection/4101', title: 'Staff Uniforms', productsCount: 14 },
      { id: 'gid://shopify/Collection/4102', title: 'Wholesale Packs', productsCount: 9 },
      { id: 'gid://shopify/Collection/4103', title: 'Staff Samples', productsCount: 6 },
      { id: 'gid://shopify/Collection/4104', title: 'Winter Collection', productsCount: 42 },
      { id: 'gid://shopify/Collection/4105', title: 'Gift Cards', productsCount: 3 },
    ],
    customers,
    validations: new Map(),
    storeCredit: new Map(),
    nextId: 9000,
    calls: [],
  };
}
