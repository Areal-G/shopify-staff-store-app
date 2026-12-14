// An in-memory Admin GraphQL API for demo mode and the tests. It answers the operations in
// app/services/admin-operations.server.ts by name, keeps a cost bucket like Shopify's (requests that do
// not fit get a THROTTLED error with the cost extension), and can be told to fail the next calls with an
// HTTP 429, a 5xx or a dropped connection.

import { decimalToMinor, minorToDecimal } from '../../../shared/money';
import { operationName, type AdminTransport, type GraphqlBody, type TransportResult } from '../admin-client.server';
import { createDemoShop, type MemoryCustomer, type MemoryShopState } from './state';

export { createDemoShop, DEMO_SHOP_DOMAIN, type MemoryShopState } from './state';

type Variables = Record<string, unknown>;
type Handler = (state: MemoryShopState, variables: Variables) => unknown;

/** Rough query costs, close to what Shopify charges for these operations. */
const COSTS: Record<string, number> = {
  ShopInfo: 1,
  CollectionsList: 12,
  CustomerByEmail: 3,
  CustomerById: 2,
  ProductsSearch: 22,
  ProductCollections: 12,
  MainThemeFiles: 3,
};
const MUTATION_COST = 10;

const str = (value: unknown) => (typeof value === 'string' ? value : '');

function customerNode(customer: MemoryCustomer) {
  return {
    id: customer.id,
    firstName: customer.firstName,
    lastName: customer.lastName,
    tags: [...customer.tags],
    verifiedEmail: customer.verifiedEmail ?? true,
    defaultEmailAddress: { emailAddress: customer.email },
  };
}

function userError(field: string[], message: string, code: string | null = 'INVALID') {
  return { field, message, code };
}

function nextId(state: MemoryShopState, type: string): string {
  state.nextId += 1;
  return `gid://shopify/${type}/${state.nextId}`;
}

function storeCreditMutation(state: MemoryShopState, variables: Variables, direction: 1 | -1) {
  const field = direction === 1 ? 'creditInput' : 'debitInput';
  const amountField = direction === 1 ? 'creditAmount' : 'debitAmount';
  const input = (variables[field] ?? {}) as Record<string, Record<string, string> | string | null>;
  const money = (input[amountField] ?? {}) as Record<string, string>;
  const currencyCode = str(money.currencyCode);
  const cents = decimalToMinor(str(money.amount), currencyCode || 'USD');
  const ownerId = str(variables.id);
  const fail = (message: string) => ({
    storeCreditAccountTransaction: null,
    userErrors: [userError([field, amountField, 'amount'], message)],
  });

  if (!state.customers.has(ownerId))
    return {
      storeCreditAccountTransaction: null,
      userErrors: [userError(['id'], 'Owner does not exist', 'NOT_FOUND')],
    };
  if (cents === null || cents <= 0) return fail('A positive amount must be used');
  if (currencyCode !== state.shop.currencyCode) return fail('The currency is not supported');

  const accountKey = `${ownerId}:${currencyCode}`;
  let account = state.storeCredit.get(accountKey);
  if (!account) {
    if (direction === -1) return fail('The store credit account does not have sufficient funds to satisfy the request');
    account = { id: nextId(state, 'StoreCreditAccount'), ownerId, currencyCode, balance: 0, transactions: [] };
    state.storeCredit.set(accountKey, account);
  }
  if (direction === -1 && account.balance < cents) {
    return fail('The store credit account does not have sufficient funds to satisfy the request');
  }
  account.balance += direction * cents;
  const amount = minorToDecimal(direction * cents, currencyCode);
  account.transactions.push({
    id: nextId(state, 'StoreCreditAccountTransaction'),
    amount,
    currencyCode,
    expiresAt: typeof input.expiresAt === 'string' ? input.expiresAt : null,
    createdAt: new Date().toISOString(),
  });
  return {
    storeCreditAccountTransaction: {
      amount: { amount, currencyCode },
      account: { id: account.id, balance: { amount: minorToDecimal(account.balance, currencyCode), currencyCode } },
    },
    userErrors: [],
  };
}

const HANDLERS: Record<string, Handler> = {
  ShopInfo: (state) => ({ shop: { ...state.shop } }),

  CollectionsList: (state, { query }) => {
    const needle = /title:\*(.*)\*/.exec(str(query))?.[1]?.toLowerCase() ?? '';
    return {
      collections: {
        nodes: state.collections
          .filter((collection) => collection.title.toLowerCase().includes(needle))
          .sort((a, b) => a.title.localeCompare(b.title))
          .map((collection) => ({
            id: collection.id,
            title: collection.title,
            productsCount: { count: collection.productsCount },
          })),
      },
    };
  },

  ProductsSearch: (state, { query }) => {
    const needle = /title:\*(.*)\*/.exec(str(query))?.[1]?.toLowerCase() ?? '';
    // "id:8001 OR id:8005", as Shopify's search syntax takes it.
    const ids = [...str(query).matchAll(/\bid:(\d+)/g)].map((match) => `gid://shopify/Product/${match[1] ?? ''}`);
    const titles = new Map(state.collections.map((collection) => [collection.id, collection.title]));
    return {
      products: {
        nodes: state.products
          .filter((product) => (ids.length ? ids.includes(product.id) : product.title.toLowerCase().includes(needle)))
          .sort((a, b) => a.title.localeCompare(b.title))
          .slice(0, 20)
          .map((product) => ({
            id: product.id,
            title: product.title,
            priceRangeV2: {
              minVariantPrice: {
                amount: minorToDecimal(product.priceCents, state.shop.currencyCode),
                currencyCode: state.shop.currencyCode,
              },
            },
            collections: {
              nodes: product.collectionIds.map((id) => ({ id, title: titles.get(id) ?? '' })),
            },
          })),
      },
    };
  },

  ProductCollections: (state, { ids }) => ({
    nodes: (Array.isArray(ids) ? ids.map(str) : []).map((id) => {
      const product = state.products.find((candidate) => candidate.id === id);
      return product
        ? {
            id: product.id,
            title: product.title,
            collections: { nodes: product.collectionIds.map((c) => ({ id: c })) },
          }
        : null;
    }),
  }),

  MainThemeFiles: (state, { filenames }) => {
    const wanted = new Set(Array.isArray(filenames) ? filenames.map(str) : []);
    return {
      themes: {
        nodes: [
          {
            id: 'gid://shopify/OnlineStoreTheme/1',
            name: 'Fernhill',
            files: {
              nodes: state.themeFiles
                .filter((file) => wanted.has(file.filename))
                .map((file) => ({ filename: file.filename, body: { content: file.content } })),
            },
          },
        ],
      },
    };
  },

  CustomerByEmail: (state, { query }) => {
    const email = /^email:"(.*)"$/.exec(str(query))?.[1]?.toLowerCase();
    const match = [...state.customers.values()].find((customer) => customer.email.toLowerCase() === email);
    return { customers: { nodes: match ? [customerNode(match)] : [] } };
  },

  CustomersByTag: (state, { query, after }) => {
    const tag = /^tag:"(.*)"$/.exec(str(query))?.[1]?.toLowerCase() ?? '';
    const matches = [...state.customers.values()].filter((customer) =>
      customer.tags.some((candidate) => candidate.toLowerCase() === tag),
    );
    // Pages of 250, with the index as the cursor.
    const start = after ? Number(str(after)) : 0;
    const page = matches.slice(start, start + 250);
    const end = start + page.length;
    return {
      customers: {
        nodes: page.map(customerNode),
        pageInfo: { hasNextPage: end < matches.length, endCursor: page.length ? String(end) : null },
      },
    };
  },

  CustomerById: (state, { id }) => {
    const customer = state.customers.get(str(id));
    return { customer: customer ? customerNode(customer) : null };
  },

  CustomerCreate: (state, { input }) => {
    const fields = (input ?? {}) as Record<string, unknown>;
    const email = str(fields.email).toLowerCase();
    if (!email) return { customerCreate: { customer: null, userErrors: [userError(['email'], 'Email is invalid')] } };
    if ([...state.customers.values()].some((customer) => customer.email.toLowerCase() === email)) {
      return { customerCreate: { customer: null, userErrors: [userError(['email'], 'Email has already been taken')] } };
    }
    const customer: MemoryCustomer = {
      id: nextId(state, 'Customer'),
      email,
      firstName: str(fields.firstName) || null,
      lastName: str(fields.lastName) || null,
      tags: Array.isArray(fields.tags) ? fields.tags.map(str) : [],
      metafields: new Map(),
    };
    state.customers.set(customer.id, customer);
    return { customerCreate: { customer: { id: customer.id, tags: customer.tags }, userErrors: [] } };
  },

  TagsAdd: (state, { id, tags }) => {
    const customer = state.customers.get(str(id));
    if (!customer) return { tagsAdd: { node: null, userErrors: [userError(['id'], 'Customer does not exist')] } };
    for (const tag of Array.isArray(tags) ? tags.map(str) : [])
      if (!customer.tags.includes(tag)) customer.tags.push(tag);
    return { tagsAdd: { node: { id: customer.id }, userErrors: [] } };
  },

  TagsRemove: (state, { id, tags }) => {
    const customer = state.customers.get(str(id));
    if (!customer) return { tagsRemove: { node: null, userErrors: [userError(['id'], 'Customer does not exist')] } };
    const remove = new Set(Array.isArray(tags) ? tags.map(str) : []);
    customer.tags = customer.tags.filter((tag) => !remove.has(tag));
    return { tagsRemove: { node: { id: customer.id }, userErrors: [] } };
  },

  MetafieldsSet: (state, { metafields }) => {
    const list = Array.isArray(metafields) ? (metafields as Record<string, unknown>[]) : [];
    if (list.length > 25) {
      return {
        metafieldsSet: {
          metafields: null,
          userErrors: [
            userError(['metafields'], 'Exceeded the maximum metafields input limit of 25.', 'LESS_THAN_OR_EQUAL_TO'),
          ],
        },
      };
    }
    const saved = [];
    for (const [index, metafield] of list.entries()) {
      const ownerId = str(metafield.ownerId);
      const owner = state.customers.get(ownerId) ?? state.validations.get(ownerId);
      if (!owner) {
        return {
          metafieldsSet: {
            metafields: null,
            userErrors: [userError(['metafields', String(index), 'ownerId'], 'Owner does not exist', 'INVALID_VALUE')],
          },
        };
      }
      if (metafield.type === 'json') {
        try {
          JSON.parse(str(metafield.value));
        } catch {
          return {
            metafieldsSet: {
              metafields: null,
              userErrors: [userError(['metafields', String(index), 'value'], 'Value is invalid JSON', 'INVALID_VALUE')],
            },
          };
        }
      }
      const key = `${str(metafield.namespace)}.${str(metafield.key)}`;
      owner.metafields.set(key, { type: str(metafield.type), value: str(metafield.value) });
      saved.push({
        id: `gid://shopify/Metafield/${ownerId.split('/').pop() ?? ''}-${str(metafield.key)}`,
        namespace: str(metafield.namespace),
        key: str(metafield.key),
      });
    }
    return { metafieldsSet: { metafields: saved, userErrors: [] } };
  },

  ValidationCreate: (state, { validation }) => {
    const input = (validation ?? {}) as Record<string, unknown>;
    const handle = str(input.functionHandle);
    if (!state.functionHandles.includes(handle)) {
      return {
        validationCreate: {
          validation: null,
          userErrors: [userError(['validation', 'functionHandle'], 'Extension not found.', 'NOT_FOUND')],
        },
      };
    }
    const created = {
      id: nextId(state, 'Validation'),
      title: str(input.title),
      functionHandle: handle,
      enabled: input.enable === true,
      blockOnFailure: input.blockOnFailure === true,
      metafields: new Map(),
    };
    state.validations.set(created.id, created);
    return {
      validationCreate: {
        validation: {
          id: created.id,
          title: created.title,
          enabled: created.enabled,
          blockOnFailure: created.blockOnFailure,
        },
        userErrors: [],
      },
    };
  },

  ValidationUpdate: (state, { id, validation }) => {
    const existing = state.validations.get(str(id));
    if (!existing)
      return {
        validationUpdate: { validation: null, userErrors: [userError(['id'], 'Validation not found.', 'NOT_FOUND')] },
      };
    const input = (validation ?? {}) as Record<string, unknown>;
    if (typeof input.enable === 'boolean') existing.enabled = input.enable;
    if (typeof input.blockOnFailure === 'boolean') existing.blockOnFailure = input.blockOnFailure;
    return { validationUpdate: { validation: { id: existing.id, enabled: existing.enabled }, userErrors: [] } };
  },

  StoreCreditCredit: (state, variables) => ({ storeCreditAccountCredit: storeCreditMutation(state, variables, 1) }),
  StoreCreditDebit: (state, variables) => ({ storeCreditAccountDebit: storeCreditMutation(state, variables, -1) }),
};

/** 'pass' lets one call through, to aim the faults after it at a later call. */
export type Fault = 'http-429' | 'http-500' | 'network' | 'throttled' | 'pass';

export interface MemoryAdminOptions {
  /** Cost bucket. Shopify's standard plans: 2000 points, refilled at 100 per second. */
  maximumAvailable?: number;
  restoreRate?: number;
  now?: () => number;
}

export class MemoryAdminApi {
  readonly state: MemoryShopState;
  private readonly maximumAvailable: number;
  private readonly restoreRate: number;
  private readonly now: () => number;
  private available: number;
  private lastRefill: number;
  private readonly faults: Fault[] = [];

  constructor(state: MemoryShopState = createDemoShop(), options: MemoryAdminOptions = {}) {
    this.state = state;
    this.maximumAvailable = options.maximumAvailable ?? 2000;
    this.restoreRate = options.restoreRate ?? 100;
    this.now = options.now ?? Date.now;
    this.available = this.maximumAvailable;
    this.lastRefill = this.now();
  }

  /** The next calls fail in this order, then calls behave normally again. */
  failNext(...faults: Fault[]): void {
    this.faults.push(...faults);
  }

  /** Empties the cost bucket, as if another app had just used it up. */
  drainBucket(): void {
    this.refill();
    this.available = 0;
  }

  private refill(): void {
    const now = this.now();
    this.available = Math.min(
      this.maximumAvailable,
      this.available + ((now - this.lastRefill) / 1000) * this.restoreRate,
    );
    this.lastRefill = now;
  }

  private throttleStatus() {
    return {
      maximumAvailable: this.maximumAvailable,
      currentlyAvailable: Math.floor(this.available),
      restoreRate: this.restoreRate,
    };
  }

  readonly transport: AdminTransport = (query, variables = {}) => Promise.resolve(this.execute(query, variables));

  private execute(query: string, variables: Variables): TransportResult {
    const name = operationName(query);
    this.state.calls.push(name);

    const fault = this.faults.shift();
    if (fault === 'network') throw new TypeError('fetch failed (simulated connection reset)');
    if (fault === 'http-429') return { status: 429, retryAfterSeconds: 1 };
    if (fault === 'http-500') return { status: 500 };

    const handler = HANDLERS[name];
    if (!handler) {
      return { status: 200, body: { errors: [{ message: `The in-memory Admin API has no handler for ${name}` }] } };
    }

    this.refill();
    const cost = COSTS[name] ?? (/^\s*mutation\b/.test(query.replace('#graphql', '')) ? MUTATION_COST : 10);
    if (fault === 'throttled' || cost > this.available) {
      const body: GraphqlBody = {
        errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
        extensions: {
          cost: { requestedQueryCost: cost, actualQueryCost: null, throttleStatus: this.throttleStatus() },
        },
      };
      return { status: 200, body };
    }
    this.available -= cost;
    return {
      status: 200,
      body: {
        data: handler(this.state, variables),
        extensions: {
          cost: { requestedQueryCost: cost, actualQueryCost: cost, throttleStatus: this.throttleStatus() },
        },
      },
    };
  }

  // Helpers for tests and the demo seed.
  customer(id: string): MemoryCustomer | undefined {
    return this.state.customers.get(id);
  }

  metafield(ownerId: string, key: string): unknown {
    const owner = this.state.customers.get(ownerId) ?? this.state.validations.get(ownerId);
    const value = owner?.metafields.get(`$app:staff-store.${key}`)?.value;
    return value === undefined ? undefined : (JSON.parse(value) as unknown);
  }

  storeCreditBalance(customerId: string): number {
    return this.state.storeCredit.get(`${customerId}:${this.state.shop.currencyCode}`)?.balance ?? 0;
  }
}
