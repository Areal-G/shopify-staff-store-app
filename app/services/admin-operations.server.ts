// Every Admin GraphQL operation the app sends, with typed wrappers. The `#graphql` documents are checked
// against the Admin API schema by `npm run graphql-codegen`, which writes app/types/admin.generated.d.ts.
// The in-memory Admin API (app/services/memory-admin) answers exactly these operations.

import { decimalToMinor, minorToDecimal } from '../../shared/money';
import type {
  CollectionsListQuery,
  CustomerByEmailQuery,
  CustomerByIdQuery,
  CustomerCreateMutation,
  CustomersByTagQuery,
  MainThemeFilesQuery,
  MetafieldsSetMutation,
  ProductCollectionsQuery,
  ProductsSearchQuery,
  ShopInfoQuery,
  StoreCreditCreditMutation,
  StoreCreditDebitMutation,
  TagsAddMutation,
  TagsRemoveMutation,
  ValidationCreateMutation,
  ValidationUpdateMutation,
} from '../types/admin.generated';
import { assertNoUserErrors, type AdminClient } from './admin-client.server';

export const SHOP_INFO = `#graphql
  query ShopInfo {
    shop {
      name
      myshopifyDomain
      currencyCode
      ianaTimezone
    }
  }
`;

export const COLLECTIONS_LIST = `#graphql
  query CollectionsList($query: String) {
    collections(first: 100, query: $query, sortKey: TITLE) {
      nodes {
        id
        title
        productsCount {
          count
        }
      }
    }
  }
`;

export const CUSTOMER_BY_EMAIL = `#graphql
  query CustomerByEmail($query: String!) {
    customers(first: 1, query: $query) {
      nodes {
        id
        firstName
        lastName
        tags
        verifiedEmail
        defaultEmailAddress {
          emailAddress
        }
      }
    }
  }
`;

export const CUSTOMER_BY_ID = `#graphql
  query CustomerById($id: ID!) {
    customer(id: $id) {
      id
      firstName
      lastName
      tags
      verifiedEmail
      defaultEmailAddress {
        emailAddress
      }
    }
  }
`;

export const CUSTOMERS_BY_TAG = `#graphql
  query CustomersByTag($query: String!, $after: String) {
    customers(first: 250, query: $query, after: $after) {
      nodes {
        id
        firstName
        lastName
        tags
        verifiedEmail
        defaultEmailAddress {
          emailAddress
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export const CUSTOMER_CREATE = `#graphql
  mutation CustomerCreate($input: CustomerInput!) {
    customerCreate(input: $input) {
      customer {
        id
        tags
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const TAGS_ADD = `#graphql
  mutation TagsAdd($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) {
      node {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const TAGS_REMOVE = `#graphql
  mutation TagsRemove($id: ID!, $tags: [String!]!) {
    tagsRemove(id: $id, tags: $tags) {
      node {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const METAFIELDS_SET = `#graphql
  mutation MetafieldsSet($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
        namespace
        key
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export const VALIDATION_CREATE = `#graphql
  mutation ValidationCreate($validation: ValidationCreateInput!) {
    validationCreate(validation: $validation) {
      validation {
        id
        title
        enabled
        blockOnFailure
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export const VALIDATION_UPDATE = `#graphql
  mutation ValidationUpdate($id: ID!, $validation: ValidationUpdateInput!) {
    validationUpdate(id: $id, validation: $validation) {
      validation {
        id
        enabled
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export const STORE_CREDIT_CREDIT = `#graphql
  mutation StoreCreditCredit($id: ID!, $creditInput: StoreCreditAccountCreditInput!) {
    storeCreditAccountCredit(id: $id, creditInput: $creditInput) {
      storeCreditAccountTransaction {
        amount {
          amount
          currencyCode
        }
        account {
          id
          balance {
            amount
            currencyCode
          }
        }
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export const STORE_CREDIT_DEBIT = `#graphql
  mutation StoreCreditDebit($id: ID!, $debitInput: StoreCreditAccountDebitInput!) {
    storeCreditAccountDebit(id: $id, debitInput: $debitInput) {
      storeCreditAccountTransaction {
        amount {
          amount
          currencyCode
        }
        account {
          id
          balance {
            amount
            currencyCode
          }
        }
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export const PRODUCTS_SEARCH = `#graphql
  query ProductsSearch($query: String) {
    products(first: 20, query: $query, sortKey: TITLE) {
      nodes {
        id
        title
        priceRangeV2 {
          minVariantPrice {
            amount
            currencyCode
          }
        }
        collections(first: 20) {
          nodes {
            id
            title
          }
        }
      }
    }
  }
`;

export const PRODUCT_COLLECTIONS = `#graphql
  query ProductCollections($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        title
        collections(first: 50) {
          nodes {
            id
          }
        }
      }
    }
  }
`;

export const MAIN_THEME_FILES = `#graphql
  query MainThemeFiles($filenames: [String!]!) {
    themes(first: 1, roles: [MAIN]) {
      nodes {
        id
        name
        files(filenames: $filenames, first: 10) {
          nodes {
            filename
            body {
              ... on OnlineStoreThemeFileBodyText {
                content
              }
            }
          }
        }
      }
    }
  }
`;

export interface ShopifyCustomer {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  tags: string[];
  /** False for an address nobody has confirmed (a storefront sign-up that was never verified). */
  verifiedEmail: boolean;
}

type CustomerNode = NonNullable<CustomerByIdQuery['customer']>;

function toCustomer(node: CustomerNode): ShopifyCustomer {
  return {
    id: node.id,
    email: node.defaultEmailAddress?.emailAddress ?? null,
    firstName: node.firstName ?? null,
    lastName: node.lastName ?? null,
    tags: node.tags,
    verifiedEmail: node.verifiedEmail,
  };
}

export async function fetchShopInfo(admin: AdminClient) {
  const data = await admin.request<ShopInfoQuery>(SHOP_INFO);
  return data.shop;
}

export async function listCollections(admin: AdminClient, search?: string) {
  const data = await admin.request<CollectionsListQuery>(COLLECTIONS_LIST, {
    query: search ? `title:*${search}*` : null,
  });
  return data.collections.nodes.map((node) => ({
    id: node.id,
    title: node.title,
    productsCount: node.productsCount?.count ?? 0,
  }));
}

export interface ProductSummary {
  id: string;
  title: string;
  priceCents: number;
  collections: { id: string; title: string }[];
}

/** Products for the checkout preview's "Add product", with their price and collections. */
export async function searchProducts(
  admin: AdminClient,
  search?: string,
  ids?: readonly string[],
): Promise<ProductSummary[]> {
  // By id when given (the products already in a preview cart), otherwise by words in the title.
  const numbers = (ids ?? []).map((id) => id.split('/').pop() ?? '').filter((id) => /^\d+$/.test(id));
  const query = numbers.length
    ? numbers
        .slice(0, 20)
        .map((id) => `id:${id}`)
        .join(' OR ')
    : search
      ? `title:*${search.replace(/[*"\\]/g, '')}*`
      : null;
  const data = await admin.request<ProductsSearchQuery>(PRODUCTS_SEARCH, { query });
  return data.products.nodes.map((node) => {
    const price = node.priceRangeV2.minVariantPrice;
    return {
      id: node.id,
      title: node.title,
      priceCents: decimalToMinor(price.amount, price.currencyCode) ?? 0,
      collections: node.collections.nodes.map((collection) => ({ id: collection.id, title: collection.title })),
    };
  });
}

/** Which collections each product is in, for checking a storefront bag against the access rules. */
export async function productCollections(admin: AdminClient, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { title: string; collectionIds: string[] }>();
  const data = await admin.request<ProductCollectionsQuery>(PRODUCT_COLLECTIONS, { ids: [...ids].slice(0, 100) });
  const map = new Map<string, { title: string; collectionIds: string[] }>();
  for (const node of data.nodes) {
    if (!node || !('collections' in node)) continue;
    map.set(node.id, { title: node.title, collectionIds: node.collections.nodes.map((collection) => collection.id) });
  }
  return map;
}

export const ACCOUNT_BLOCK_TYPE = 'staff-allowance';

/**
 * Whether the live theme shows the "My staff allowance" block: the customer account template (or the
 * theme's settings, where app embeds live) mentions the block. Null when the theme cannot be read.
 */
export async function accountBlockInTheme(admin: AdminClient): Promise<boolean | null> {
  const data = await admin.request<MainThemeFilesQuery>(MAIN_THEME_FILES, {
    filenames: ['templates/customers/account.json', 'config/settings_data.json'],
  });
  const theme = data.themes?.nodes[0];
  if (!theme) return null;
  return (theme.files?.nodes ?? []).some((file) => {
    const content = 'content' in file.body ? file.body.content : '';
    return content.includes(`/blocks/${ACCOUNT_BLOCK_TYPE}/`);
  });
}

/** Exact email match. The search syntax quotes the value so commas or spaces cannot widen it. */
export async function findCustomerByEmail(admin: AdminClient, email: string): Promise<ShopifyCustomer | null> {
  const quoted = email.replace(/["\\]/g, '');
  const data = await admin.request<CustomerByEmailQuery>(CUSTOMER_BY_EMAIL, { query: `email:"${quoted}"` });
  const node = data.customers.nodes[0];
  if (!node) return null;
  const customer = toCustomer(node);
  return customer.email?.toLowerCase() === email.toLowerCase() ? customer : null;
}

/** Every customer carrying a tag, 250 per page. */
export async function findCustomersByTag(admin: AdminClient, tag: string): Promise<ShopifyCustomer[]> {
  const customers: ShopifyCustomer[] = [];
  let after: string | null = null;
  for (;;) {
    const data: CustomersByTagQuery = await admin.request<CustomersByTagQuery>(CUSTOMERS_BY_TAG, {
      query: `tag:"${tag.replace(/["\\]/g, '')}"`,
      after,
    });
    customers.push(...data.customers.nodes.map(toCustomer));
    if (!data.customers.pageInfo.hasNextPage) return customers;
    after = data.customers.pageInfo.endCursor ?? null;
  }
}

export async function fetchCustomer(admin: AdminClient, id: string): Promise<ShopifyCustomer | null> {
  const data = await admin.request<CustomerByIdQuery>(CUSTOMER_BY_ID, { id });
  return data.customer ? toCustomer(data.customer) : null;
}

export async function createCustomer(
  admin: AdminClient,
  input: { email: string; firstName: string | null; lastName: string | null; tags: string[] },
): Promise<{ id: string; tags: string[] }> {
  // Not retried on a lost connection: a repeat could create the customer twice. The import looks the
  // email up again on its next run instead.
  const data = await admin.request<CustomerCreateMutation>(
    CUSTOMER_CREATE,
    { input: { email: input.email, firstName: input.firstName, lastName: input.lastName, tags: input.tags } },
    { retry: 'throttle-only' },
  );
  assertNoUserErrors('customerCreate', data.customerCreate?.userErrors);
  const customer = data.customerCreate?.customer;
  if (!customer) throw new Error('customerCreate returned no customer');
  return customer;
}

export async function addTags(admin: AdminClient, id: string, tags: string[]): Promise<void> {
  const data = await admin.request<TagsAddMutation>(TAGS_ADD, { id, tags });
  assertNoUserErrors('tagsAdd', data.tagsAdd?.userErrors);
}

export async function removeTags(admin: AdminClient, id: string, tags: string[]): Promise<void> {
  const data = await admin.request<TagsRemoveMutation>(TAGS_REMOVE, { id, tags });
  assertNoUserErrors('tagsRemove', data.tagsRemove?.userErrors);
}

export interface JsonMetafield {
  ownerId: string;
  namespace: string;
  key: string;
  value: unknown;
}

/** metafieldsSet takes at most 25 metafields per call; larger lists are sent in batches. */
export async function setJsonMetafields(admin: AdminClient, metafields: readonly JsonMetafield[]): Promise<void> {
  for (let start = 0; start < metafields.length; start += 25) {
    const batch = metafields.slice(start, start + 25).map((metafield) => ({
      ownerId: metafield.ownerId,
      namespace: metafield.namespace,
      key: metafield.key,
      type: 'json',
      value: JSON.stringify(metafield.value),
    }));
    const data = await admin.request<MetafieldsSetMutation>(METAFIELDS_SET, { metafields: batch });
    assertNoUserErrors('metafieldsSet', data.metafieldsSet?.userErrors);
  }
}

export async function createValidation(admin: AdminClient, functionHandle: string, title: string) {
  const data = await admin.request<ValidationCreateMutation>(
    VALIDATION_CREATE,
    // Created switched off: it goes live only after its rules are written (enableCheckoutRules).
    // blockOnFailure: if the Function itself fails (a timeout), block rather than let a restricted cart through.
    { validation: { functionHandle, title, enable: false, blockOnFailure: true } },
    { retry: 'throttle-only' },
  );
  assertNoUserErrors('validationCreate', data.validationCreate?.userErrors);
  const validation = data.validationCreate?.validation;
  if (!validation) throw new Error('validationCreate returned no validation');
  return validation;
}

export async function setValidationEnabled(admin: AdminClient, id: string, enable: boolean) {
  const data = await admin.request<ValidationUpdateMutation>(VALIDATION_UPDATE, {
    id,
    validation: { enable, blockOnFailure: true },
  });
  assertNoUserErrors('validationUpdate', data.validationUpdate?.userErrors);
}

export interface StoreCreditResult {
  accountId: string;
  balance: string;
}

/**
 * Store credit moves money and Shopify offers no idempotency key for it, so these calls are never repeated
 * after an unclear failure: the caller records the outcome as unknown for a person to check.
 */
export async function creditStoreCredit(
  admin: AdminClient,
  customerId: string,
  amountCents: number,
  currency: string,
  expiresAt: Date | null,
): Promise<StoreCreditResult> {
  const data = await admin.request<StoreCreditCreditMutation>(
    STORE_CREDIT_CREDIT,
    {
      id: customerId,
      creditInput: {
        creditAmount: { amount: minorToDecimal(amountCents, currency), currencyCode: currency },
        expiresAt: expiresAt?.toISOString() ?? null,
      },
    },
    { retry: 'throttle-only' },
  );
  assertNoUserErrors('storeCreditAccountCredit', data.storeCreditAccountCredit?.userErrors);
  const transaction = data.storeCreditAccountCredit?.storeCreditAccountTransaction;
  if (!transaction) throw new Error('storeCreditAccountCredit returned no transaction');
  return { accountId: transaction.account.id, balance: transaction.account.balance.amount };
}

export async function debitStoreCredit(
  admin: AdminClient,
  customerId: string,
  amountCents: number,
  currency: string,
): Promise<StoreCreditResult> {
  const data = await admin.request<StoreCreditDebitMutation>(
    STORE_CREDIT_DEBIT,
    {
      id: customerId,
      debitInput: { debitAmount: { amount: minorToDecimal(amountCents, currency), currencyCode: currency } },
    },
    { retry: 'throttle-only' },
  );
  assertNoUserErrors('storeCreditAccountDebit', data.storeCreditAccountDebit?.userErrors);
  const transaction = data.storeCreditAccountDebit?.storeCreditAccountTransaction;
  if (!transaction) throw new Error('storeCreditAccountDebit returned no transaction');
  return { accountId: transaction.account.id, balance: transaction.account.balance.amount };
}
