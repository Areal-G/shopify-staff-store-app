// The checkout rules, as plain functions over a plain cart. The Shopify entry point
// (cart_validations_generate_run.ts) maps the Function input onto CartSnapshot; the admin app's
// checkout preview, the storefront's Add to cart check, and the checkouts and orders webhooks
// (app/services/rule-check.server.ts) call the same functions, so they always agree.

import {
  messageTemplate,
  readAllowanceSnapshot,
  type AccessRuleConfig,
  type FunctionConfig,
  type GroupConfig,
} from '../../../shared/function-config';
import { fillMessage, type MessageKey, type Placeholder } from '../../../shared/messages';
import { decimalToMinor, formatMinorPlain } from '../../../shared/money';
import { periodKeyForDate } from '../../../shared/periods';

export interface CartLineSnapshot {
  quantity: number;
  /** Null for custom (non-product) merchandise. */
  product: { id: string; title: string; collectionIds: string[] } | null;
}

export interface CartSnapshot {
  /** The shop's local date, "2026-12-14". */
  localDate: string;
  currency: string;
  /** Cart subtotal as Shopify sends it, a decimal string such as "129.99". */
  subtotal: string;
  /** Null when the buyer is not signed in. */
  customer: { id: string; tags: string[]; allowance: unknown } | null;
  lines: CartLineSnapshot[];
}

export interface CheckoutError {
  message: string;
  target: string;
}

export type ProblemKind = MessageKey | 'currency' | 'unavailable';

/** One reason the cart breaks a rule, with what the preview needs to suggest a fix. */
export interface Problem {
  kind: ProblemKind;
  message: string;
  /** Indexes of the cart lines the problem is about (empty for cart-wide problems). */
  lines: number[];
  /** The limit that was broken: a count, or minor units for money limits. */
  limit: number | null;
  /** What the cart has: a count, or minor units. */
  actual: number | null;
  ruleId?: string;
}

/** The only target the validation API lists for cart-wide errors; line problems name the product instead. */
export const CART_TARGET = '$.cart';

const UNAVAILABLE = 'Checkout is unavailable right now. Please try again in a few minutes.';

function hasAnyTag(customerTags: readonly string[], wanted: readonly string[]): boolean {
  return wanted.some((tag) => customerTags.includes(tag));
}

/** The first group, in priority order, whose tag the customer carries. */
export function groupFor(config: FunctionConfig, customerTags: readonly string[]): GroupConfig | null {
  return config.groups.find((group) => customerTags.includes(group.tag)) ?? null;
}

function say(config: FunctionConfig, key: MessageKey, values: Partial<Record<Placeholder, string>>): string {
  return fillMessage(messageTemplate(config, key), values);
}

function problem(
  kind: ProblemKind,
  message: string,
  lines: number[] = [],
  limit: number | null = null,
  actual: number | null = null,
): Problem {
  return { kind, message, lines, limit, actual };
}

function accessProblems(config: FunctionConfig, cart: CartSnapshot, group: GroupConfig | null): Problem[] {
  const problems: Problem[] = [];
  const reported = new Set<string>();
  const groupName = group?.name ?? '';
  cart.lines.forEach((line) => {
    const product = line.product;
    if (!product || reported.has(product.id)) return;
    const rule = config.rules.find(
      (candidate: AccessRuleConfig) =>
        candidate.collectionIds.some((id) => product.collectionIds.includes(id)) &&
        !(cart.customer && hasAnyTag(cart.customer.tags, candidate.allowedTags)),
    );
    if (!rule) return;
    reported.add(product.id);
    const lines = cart.lines.flatMap((other, at) => (other.product?.id === product.id ? [at] : []));
    const values = { product: product.title };
    // The default messages never name the tags: they are the store's internal labels, not words for shoppers.
    const message = rule.message
      ? fillMessage(rule.message, values)
      : say(config, cart.customer ? 'notAllowed' : 'signIn', values);
    problems.push({ ...problem(cart.customer ? 'notAllowed' : 'signIn', message, lines), ruleId: rule.id });
  });

  // Collections that allow this shopper but only so many items per order.
  for (const rule of config.rules) {
    if (rule.maxPerOrder === null || rule.maxPerOrder === undefined) continue;
    if (!(cart.customer && hasAnyTag(cart.customer.tags, rule.allowedTags))) continue;
    const lines = cart.lines.flatMap((line, index) =>
      line.product && rule.collectionIds.some((id) => line.product?.collectionIds.includes(id)) ? [index] : [],
    );
    const quantity = lines.reduce((sum, index) => sum + (cart.lines[index]?.quantity ?? 0), 0);
    if (quantity > rule.maxPerOrder) {
      const message = say(config, 'collectionPerOrder', {
        product: rule.name,
        limit: String(rule.maxPerOrder),
        group: groupName,
        total: String(quantity),
      });
      problems.push({ ...problem('collectionPerOrder', message, lines, rule.maxPerOrder, quantity), ruleId: rule.id });
    }
  }
  return problems;
}

/** The customer's snapshot when it belongs to this group, period and currency; null when stale or missing. */
function freshSnapshot(config: FunctionConfig, group: GroupConfig, cart: CartSnapshot, currency: string) {
  const snapshot = readAllowanceSnapshot(cart.customer?.allowance ?? null);
  const currentKey = periodKeyForDate(cart.localDate, group.period, config.quarterStartMonth ?? 1);
  // A snapshot from another period, group or currency is stale: the new period starts full.
  const fresh =
    snapshot !== null &&
    snapshot.periodKey === currentKey &&
    snapshot.groupTag === group.tag &&
    snapshot.period === group.period &&
    snapshot.currency === currency;
  return fresh ? snapshot : null;
}

function limitProblems(
  config: FunctionConfig,
  group: GroupConfig,
  cart: CartSnapshot,
  subtotalCents: number,
  currency: string,
): Problem[] {
  const problems: Problem[] = [];
  const money = (cents: number) => formatMinorPlain(cents, currency);

  if (group.maxQuantityPerProduct !== null) {
    const perProduct = new Map<string, { title: string; quantity: number; lines: number[] }>();
    cart.lines.forEach((line, index) => {
      if (!line.product) return;
      const entry = perProduct.get(line.product.id) ?? { title: line.product.title, quantity: 0, lines: [] };
      entry.quantity += line.quantity;
      entry.lines.push(index);
      perProduct.set(line.product.id, entry);
    });
    for (const { title, quantity, lines } of perProduct.values()) {
      if (quantity > group.maxQuantityPerProduct) {
        const message = say(config, 'quantity', {
          product: title,
          limit: String(group.maxQuantityPerProduct),
          group: group.name,
          total: String(quantity),
        });
        problems.push(problem('quantity', message, lines, group.maxQuantityPerProduct, quantity));
      }
    }
  }

  if (group.maxOrderValueCents !== null && subtotalCents > group.maxOrderValueCents) {
    const message = say(config, 'orderCap', {
      group: group.name,
      limit: money(group.maxOrderValueCents),
      total: money(subtotalCents),
    });
    problems.push(problem('orderCap', message, [], group.maxOrderValueCents, subtotalCents));
  }

  const snapshot = freshSnapshot(config, group, cart, currency);

  if (group.maxOrdersPerPeriod !== null && group.maxOrdersPerPeriod !== undefined) {
    const placed = snapshot?.orders ?? 0;
    if (placed >= group.maxOrdersPerPeriod) {
      const message = say(config, 'ordersPerPeriod', { group: group.name, limit: String(group.maxOrdersPerPeriod) });
      problems.push(problem('ordersPerPeriod', message, [], group.maxOrdersPerPeriod, placed + 1));
    }
  }

  if (group.allowanceCents !== null) {
    const remaining = snapshot && snapshot.remainingCents !== null ? snapshot.remainingCents : group.allowanceCents;
    if (subtotalCents > remaining) {
      const message =
        remaining <= 0
          ? say(config, 'allowanceUsed', { group: group.name, total: money(subtotalCents) })
          : say(config, 'allowance', { group: group.name, limit: money(remaining), total: money(subtotalCents) });
      problems.push(problem(remaining <= 0 ? 'allowanceUsed' : 'allowance', message, [], remaining, subtotalCents));
    }
  }

  return problems;
}

/**
 * Every rule the cart breaks, whatever the checkout mode.
 *
 * - No config: the app has not been set up, nothing is restricted.
 * - A config that cannot be read: one "unavailable" problem, because the store has turned restrictions on
 *   and we cannot tell what they are (failing open would sell staff-only products to anyone).
 */
export function findProblems(config: FunctionConfig | null, configInvalid: boolean, cart: CartSnapshot): Problem[] {
  if (configInvalid) return [problem('unavailable', UNAVAILABLE)];
  if (!config) return [];

  const group = cart.customer ? groupFor(config, cart.customer.tags) : null;
  const problems = accessProblems(config, cart, group);
  if (!group || group.paused) return problems;

  const hasMoneyLimits = group.maxOrderValueCents !== null || group.allowanceCents !== null;
  if (hasMoneyLimits && cart.currency !== config.currency) {
    // Limits are kept in the shop currency; a cart in another market currency cannot be compared fairly.
    problems.push(
      problem(
        'currency',
        `${group.name} orders must be paid in ${config.currency}. Switch the store currency to continue.`,
      ),
    );
    return problems;
  }
  const subtotalCents = decimalToMinor(cart.subtotal, cart.currency);
  if (subtotalCents === null) return [...problems, problem('unavailable', UNAVAILABLE)];
  problems.push(...limitProblems(config, group, cart, subtotalCents, cart.currency));
  return problems;
}

/**
 * The checkout errors for a cart: every problem in Block mode, none in Warn only (the order goes through and
 * the app logs it). An unreadable config always blocks.
 */
export function evaluateCart(
  config: FunctionConfig | null,
  configInvalid: boolean,
  cart: CartSnapshot,
): CheckoutError[] {
  if (!configInvalid && config?.mode === 'WARN') return [];
  return findProblems(config, configInvalid, cart).map((item) => ({ message: item.message, target: CART_TARGET }));
}
