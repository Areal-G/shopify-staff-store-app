import { readFunctionConfig } from '../../../shared/function-config';
import type { CartValidationsGenerateRunInput, CartValidationsGenerateRunResult } from '../generated/api';
import { evaluateCart, type CartSnapshot } from './engine';

/** Maps Shopify's input onto the plain cart the rules read. */
export function toCartSnapshot(input: CartValidationsGenerateRunInput): CartSnapshot {
  const customer = input.cart.buyerIdentity?.customer;
  return {
    localDate: input.shop.localTime.date as string,
    currency: input.cart.cost.subtotalAmount.currencyCode,
    subtotal: String(input.cart.cost.subtotalAmount.amount),
    customer: customer
      ? {
          id: customer.id,
          tags: customer.hasTags.filter((entry) => entry.hasTag).map((entry) => entry.tag),
          allowance: (customer.allowance?.jsonValue as unknown) ?? null,
        }
      : null,
    lines: input.cart.lines.map((line) => ({
      quantity: line.quantity,
      product:
        line.merchandise.__typename === 'ProductVariant'
          ? {
              id: line.merchandise.product.id,
              title: line.merchandise.product.title,
              collectionIds: line.merchandise.product.inCollections
                .filter((membership) => membership.isMember)
                .map((membership) => membership.collectionId),
            }
          : null,
    })),
  };
}

export function cartValidationsGenerateRun(input: CartValidationsGenerateRunInput): CartValidationsGenerateRunResult {
  const raw = (input.validation.config?.jsonValue as unknown) ?? null;
  const config = raw === null ? null : readFunctionConfig(raw);
  const errors = evaluateCart(config, raw !== null && config === null, toCartSnapshot(input));
  return { operations: [{ validationAdd: { errors } }] };
}
