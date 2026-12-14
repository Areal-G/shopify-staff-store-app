// The messages shoppers see when a cart breaks a rule. Owners can reword each one in Settings; words in
// braces are filled in at checkout. Shared by the admin app and the checkout Function (no Intl here).

export const MESSAGE_KEYS = [
  'orderCap',
  'quantity',
  'allowance',
  'allowanceUsed',
  'ordersPerPeriod',
  'collectionPerOrder',
  'notAllowed',
  'signIn',
] as const;

export type MessageKey = (typeof MESSAGE_KEYS)[number];

export const PLACEHOLDERS = ['limit', 'total', 'group', 'product'] as const;

export type Placeholder = (typeof PLACEHOLDERS)[number];

export const DEFAULT_MESSAGES: Record<MessageKey, string> = {
  orderCap: '{group} orders can be up to {limit}. This one is {total}.',
  quantity: '{product}: you can buy up to {limit} with your {group} account.',
  allowance: 'This order is {total}. You have {limit} left of your {group} allowance.',
  allowanceUsed: 'You have used your {group} allowance. It starts again at the next reset.',
  ordersPerPeriod: '{group} accounts can place {limit} orders before the next reset. This would be one more.',
  collectionPerOrder: '{product}: you can buy up to {limit} per order.',
  notAllowed: '{product} is not available on your account.',
  signIn: 'Sign in with an eligible account to buy {product}.',
};

/** What each message is for, as the settings page lists them. */
export const MESSAGE_LABELS: Record<MessageKey, string> = {
  orderCap: 'Over the order cap',
  quantity: 'Too many of one product',
  allowance: 'Over the allowance',
  allowanceUsed: 'Allowance used up',
  ordersPerPeriod: 'Too many orders this period',
  collectionPerOrder: "Over a collection's per-order limit ({product} is the collection)",
  notAllowed: 'Locked product, signed in',
  signIn: 'Locked product, signed out',
};

export const MAX_MESSAGE_LENGTH = 200;

/** Fills the words in braces. Unknown words are left as they are. */
export function fillMessage(template: string, values: Partial<Record<Placeholder, string>>): string {
  let text = template;
  for (const key of PLACEHOLDERS) {
    const value = values[key];
    if (value !== undefined) text = text.split(`{${key}}`).join(value);
  }
  return text;
}

/** Null when the wording is fine, otherwise what to fix. */
export function checkMessage(template: string): string | null {
  if (!template.trim()) return 'Write a message, or reset it to the default';
  if (template.length > MAX_MESSAGE_LENGTH) return `Keep it under ${String(MAX_MESSAGE_LENGTH)} characters`;
  const unknown = [...template.matchAll(/\{([^{}]*)\}/g)]
    .map((match) => match[1] ?? '')
    .filter((word) => !(PLACEHOLDERS as readonly string[]).includes(word));
  if (unknown.length) {
    return `{${unknown[0] ?? ''}} is not filled in. Only these words can go in braces: ${PLACEHOLDERS.join(', ')}`;
  }
  return null;
}
