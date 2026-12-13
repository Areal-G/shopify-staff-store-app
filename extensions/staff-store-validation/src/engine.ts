// The checkout rules, as plain functions over a plain cart. The Shopify entry point
// (cart_validations_generate_run.ts) maps the Function input onto CartSnapshot; the admin app's
// checkout preview calls evaluateCart directly, so both always agree.

import {
  readAllowanceSnapshot,
  type AccessRuleConfig,
  type FunctionConfig,
  type GroupConfig,
} from '../../../shared/function-config';
import { decimalToMinor, formatMinorPlain } from '../../../shared/money';
import { periodKeyForDate, PERIOD_NOUN } from '../../../shared/periods';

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

/** The only target the validation API lists for cart-wide errors; line problems name the product instead. */
export const CART_TARGET = '$.cart';

const UNAVAILABLE = 'Checkout is unavailable right now. Please try again in a few minutes.';

function error(message: string): CheckoutError {
  return { message, target: CART_TARGET };
}

function hasAnyTag(customerTags: readonly string[], wanted: readonly string[]): boolean {
  return wanted.some((tag) => customerTags.includes(tag));
}

function listTags(tags: readonly string[]): string {
  if (tags.length <= 1) return tags.join('');
  return `${tags.slice(0, -1).join(', ')} or ${tags[tags.length - 1] ?? ''}`;
}

/** The first group, in priority order, whose tag the customer carries. */
export function groupFor(config: FunctionConfig, customerTags: readonly string[]): GroupConfig | null {
  return config.groups.find((group) => customerTags.includes(group.tag)) ?? null;
}

function accessErrors(config: FunctionConfig, cart: CartSnapshot): CheckoutError[] {
  const errors: CheckoutError[] = [];
  const reported = new Set<string>();
  for (const line of cart.lines) {
    if (!line.product || reported.has(line.product.id)) continue;
    const product = line.product;
    const blocking = config.rules.filter(
      (rule: AccessRuleConfig) =>
        rule.collectionIds.some((id) => product.collectionIds.includes(id)) &&
        !(cart.customer && hasAnyTag(cart.customer.tags, rule.allowedTags)),
    );
    const rule = blocking[0];
    if (!rule) continue;
    reported.add(product.id);
    if (rule.message) errors.push(error(rule.message.replace('{product}', product.title)));
    else if (!cart.customer) errors.push(error(`Sign in with an eligible account to buy ${product.title}.`));
    else errors.push(error(`${product.title} is only available to ${listTags(rule.allowedTags)} customers.`));
  }
  return errors;
}

function limitErrors(group: GroupConfig, cart: CartSnapshot, subtotalCents: number, currency: string): CheckoutError[] {
  const errors: CheckoutError[] = [];

  if (group.maxQuantityPerProduct !== null) {
    const perProduct = new Map<string, { title: string; quantity: number }>();
    for (const line of cart.lines) {
      if (!line.product) continue;
      const entry = perProduct.get(line.product.id) ?? { title: line.product.title, quantity: 0 };
      entry.quantity += line.quantity;
      perProduct.set(line.product.id, entry);
    }
    for (const { title, quantity } of perProduct.values()) {
      if (quantity > group.maxQuantityPerProduct) {
        errors.push(
          error(`You can buy at most ${group.maxQuantityPerProduct} of ${title} per order (you have ${quantity}).`),
        );
      }
    }
  }

  if (group.maxOrderValueCents !== null && subtotalCents > group.maxOrderValueCents) {
    errors.push(
      error(
        `${group.name} orders are limited to ${formatMinorPlain(group.maxOrderValueCents, currency)}. ` +
          `This cart is ${formatMinorPlain(subtotalCents, currency)}.`,
      ),
    );
  }

  if (group.allowanceCents !== null) {
    const currentKey = periodKeyForDate(cart.localDate, group.period);
    const snapshot = readAllowanceSnapshot(cart.customer?.allowance ?? null);
    // A snapshot from another period, group or currency is stale: the new period starts full.
    const fresh =
      snapshot !== null &&
      snapshot.periodKey === currentKey &&
      snapshot.groupTag === group.tag &&
      snapshot.period === group.period &&
      snapshot.currency === currency;
    const remaining = fresh ? snapshot.remainingCents : group.allowanceCents;
    if (subtotalCents > remaining) {
      const noun = PERIOD_NOUN[group.period];
      errors.push(
        error(
          remaining <= 0
            ? `You have used your ${noun} allowance. It renews at the start of the next period.`
            : `This order (${formatMinorPlain(subtotalCents, currency)}) is more than your remaining ${noun} ` +
                `allowance (${formatMinorPlain(remaining, currency)}).`,
        ),
      );
    }
  }

  return errors;
}

/**
 * Every reason this cart cannot be bought, as checkout messages.
 *
 * - No config: the app has not been set up, nothing is restricted.
 * - A config that cannot be read: block, because the store has turned restrictions on and we cannot tell
 *   what they are (failing open would sell staff-only products to anyone).
 */
export function evaluateCart(
  config: FunctionConfig | null,
  configInvalid: boolean,
  cart: CartSnapshot,
): CheckoutError[] {
  if (configInvalid) return [error(UNAVAILABLE)];
  if (!config) return [];

  const errors = accessErrors(config, cart);
  const group = cart.customer ? groupFor(config, cart.customer.tags) : null;
  if (!group) return errors;

  const hasMoneyLimits = group.maxOrderValueCents !== null || group.allowanceCents !== null;
  if (hasMoneyLimits && cart.currency !== config.currency) {
    // Limits are kept in the shop currency; a cart in another market currency cannot be compared fairly.
    errors.push(
      error(`${group.name} orders must be paid in ${config.currency}. Switch the store currency to continue.`),
    );
    return errors;
  }
  const subtotalCents = decimalToMinor(cart.subtotal, cart.currency);
  if (subtotalCents === null) return [...errors, error(UNAVAILABLE)];
  errors.push(...limitErrors(group, cart, subtotalCents, cart.currency));
  return errors;
}
