// Checks an order or a checkout that Shopify told us about against the same rules engine checkout runs.
// The Function cannot call the app, so this is how the app learns what checkout stopped (checkouts/update)
// and which orders broke a rule anyway (orders/create: Warn only, checkout rules off, or orders placed in
// the admin or on POS, which skip checkout). One rules implementation, so the log and checkout agree.

import type { Employee, Group, Shop } from '@prisma/client';
import { findProblems, type CartLineSnapshot, type Problem } from '../../extensions/staff-store-validation/src/engine';
import type { AllowanceSnapshot, FunctionConfig } from '../../shared/function-config';
import { formatLocalDate } from '../../shared/periods';
import { formatMinorPlain, minorToDecimal } from '../../shared/money';
import { localDateAt } from '../lib/time-zones';
import type { AdminClient } from './admin-client.server';
import { AdminApiError } from './admin-client.server';
import { productCollections } from './admin-operations.server';
import { allowanceSnapshot, balanceFor } from './allowances.server';
import { currentFunctionConfig } from './sync.server';

export interface PayloadLine {
  quantity?: number;
  product_id?: number | string | null;
  title?: string;
}

export interface PaidCart {
  lines: readonly PayloadLine[];
  subtotalCents: number;
  currency: string;
  at: Date;
  /** The customer's tags as the app knows them (the employee row), or as the payload sent them. */
  customerTags: string[] | null;
  employee: (Employee & { group: Group | null }) | null;
  /** Minor units already in the ledger for this cart (the order itself), added back to the balance. */
  alreadyCounted?: { cents: number };
}

export interface CartCheck {
  config: FunctionConfig;
  problems: Problem[];
  lines: CartLineSnapshot[];
  /** False when Shopify could not tell us the products' collections: access rules were not checked. */
  collectionsRead: boolean;
}

function productGid(id: number | string | null | undefined): string | null {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `gid://shopify/Product/${String(id)}`;
  if (typeof id === 'string' && /^\d+$/.test(id)) return `gid://shopify/Product/${id}`;
  if (typeof id === 'string' && /^gid:\/\/shopify\/Product\/\d+$/.test(id)) return id;
  return null;
}

/** The balance the shopper had before this cart, in the shape checkout reads it. */
async function snapshotBefore(shop: Shop, cart: PaidCart): Promise<AllowanceSnapshot | null> {
  const employee = cart.employee;
  if (!employee?.group || employee.status !== 'ACTIVE') return null;
  const balance = await balanceFor(shop, employee, cart.at);
  if (!balance) return null;
  const snapshot = allowanceSnapshot(shop, employee.group, balance);
  if (!cart.alreadyCounted) return snapshot;
  return {
    ...snapshot,
    remainingCents: snapshot.remainingCents === null ? null : snapshot.remainingCents + cart.alreadyCounted.cents,
    orders: Math.max(0, (snapshot.orders ?? 0) - 1),
  };
}

/**
 * Runs the checkout engine on a cart rebuilt from a webhook. Null when there is nothing to check (no rules,
 * groups or customer that could matter).
 */
export async function checkPaidCart(shop: Shop, admin: AdminClient | null, cart: PaidCart): Promise<CartCheck | null> {
  const { config } = await currentFunctionConfig(shop);
  const inGroup = cart.employee?.status === 'ACTIVE' && cart.employee.group !== null;
  if (config.rules.length === 0 && !inGroup) return null;

  const ids = [...new Set(cart.lines.map((line) => productGid(line.product_id)).filter((id) => id !== null))];
  let collections = new Map<string, { title: string; collectionIds: string[] }>();
  let collectionsRead = config.rules.length === 0;
  if (!collectionsRead && admin) {
    try {
      collections = await productCollections(admin, ids);
      collectionsRead = true;
    } catch (error) {
      if (!(error instanceof AdminApiError)) throw error;
      console.error('[rules] could not read the products’ collections; access rules were not checked', error.message);
    }
  }

  const lines: CartLineSnapshot[] = cart.lines.map((line) => {
    const id = productGid(line.product_id);
    const quantity = Number.isSafeInteger(line.quantity) ? (line.quantity ?? 0) : 0;
    if (!id) return { quantity, product: null };
    const known = collections.get(id);
    return {
      quantity,
      product: { id, title: line.title ?? known?.title ?? 'A product', collectionIds: known?.collectionIds ?? [] },
    };
  });
  const tags = cart.employee?.tags ?? cart.customerTags;
  const problems = findProblems(config, false, {
    localDate: formatLocalDate(localDateAt(cart.at, shop.timezone)),
    currency: cart.currency,
    subtotal: minorToDecimal(cart.subtotalCents, cart.currency),
    customer:
      tags === null ? null : { id: cart.employee?.customerId ?? '', tags, allowance: await snapshotBefore(shop, cart) },
    lines,
  }).filter((problem) => problem.kind !== 'unavailable');
  return { config, problems, lines, collectionsRead };
}

/** What a problem means, in the owner's words, for the audit log ("over the $300.00 order cap"). */
export function breachPhrase(problem: Problem, check: Pick<CartCheck, 'config' | 'lines'>, currency: string): string {
  const money = (cents: number | null) => formatMinorPlain(cents ?? 0, currency);
  const index = problem.lines[0];
  const title = (index === undefined ? null : check.lines[index]?.product?.title) ?? 'a product';
  const rule = check.config.rules.find((candidate) => candidate.id === problem.ruleId);
  switch (problem.kind) {
    case 'orderCap':
      return `over the ${money(problem.limit)} order cap`;
    case 'quantity':
      return `${String(problem.actual ?? 0)} of ${title}, over the limit of ${String(problem.limit ?? 0)}`;
    case 'allowance':
      return `${money((problem.actual ?? 0) - (problem.limit ?? 0))} over the allowance`;
    case 'allowanceUsed':
      return 'the allowance was already used up';
    case 'ordersPerPeriod':
      return `order ${String(problem.actual ?? 0)} of ${String(problem.limit ?? 0)} this period`;
    case 'collectionPerOrder':
      return `${String(problem.actual ?? 0)} items from ${rule?.name ?? 'a collection'}, over the limit of ${String(problem.limit ?? 0)} an order`;
    case 'notAllowed':
    case 'signIn':
      return `${title} from ${rule?.name ?? 'a locked collection'}, which their tags do not open`;
    case 'currency':
      return `paid in ${currency}, not ${check.config.currency}`;
    case 'unavailable':
      return 'the checkout rules could not be read';
  }
}
