// The contract between the admin app and the checkout Function.
//
// The app writes two JSON metafields on the checkout validation (namespace "$app:staff-store"):
//   config          the groups and access rules below
//   function-input  the variables of the Function's input query: { collectionIds, customerTags }
// and one JSON metafield on each employee's customer record:
//   allowance       what the employee has left in the current period (AllowanceSnapshot)
//
// The Function cannot call the app or the Admin API at checkout, so everything it needs travels this way.
// Readers here are hand-written (no schema library) to keep the Function's WebAssembly small.

import { DEFAULT_MESSAGES, MESSAGE_KEYS, type MessageKey } from './messages';
import { PERIODS, type Period } from './periods';

export const METAFIELD_NAMESPACE = '$app:staff-store';
export const CONFIG_KEY = 'config';
export const INPUT_VARIABLES_KEY = 'function-input';
export const ALLOWANCE_KEY = 'allowance';

/** Shopify allows at most 100 elements in an input-variable list. */
export const MAX_INPUT_LIST = 100;

export interface GroupConfig {
  tag: string;
  name: string;
  period: Period;
  /** Checked at checkout. Null for no cap, and for store credit groups (staff pay above the credit by card). */
  allowanceCents: number | null;
  maxQuantityPerProduct: number | null;
  maxOrderValueCents: number | null;
  /** Orders a customer can place per period. Missing in configs written before the limit existed. */
  maxOrdersPerPeriod?: number | null;
  /**
   * A paused group still decides who is in it (so the app and checkout agree on the group), but none of its
   * limits are checked. Missing means on.
   */
  paused?: boolean;
}

export interface AccessRuleConfig {
  id: string;
  name: string;
  collectionIds: string[];
  allowedTags: string[];
  message: string | null;
  /** Most items from the rule's collections in one order. */
  maxPerOrder?: number | null;
}

/** BLOCK stops a cart that breaks a rule. WARN lets it through (the storefront shows the message instead). */
export type CheckoutMode = 'BLOCK' | 'WARN';

export interface FunctionConfig {
  v: 1;
  currency: string;
  /** Ordered by priority: the first group whose tag the customer carries applies. */
  groups: GroupConfig[];
  rules: AccessRuleConfig[];
  /** Missing means BLOCK (configs written before Warn only existed). */
  mode?: CheckoutMode;
  /** First month of the first quarter; missing means January. */
  quarterStartMonth?: number;
  /** The owner's wording for the checkout messages; missing keys use the defaults. */
  messages?: Partial<Record<MessageKey, string>>;
}

export interface FunctionInputVariables {
  collectionIds: string[];
  customerTags: string[];
}

export interface AllowanceSnapshot {
  v: 1;
  groupTag: string;
  period: Period;
  periodKey: string;
  /** What is left of the allowance; null when only the order count is tracked. */
  remainingCents: number | null;
  currency: string;
  /** Orders placed in the period. Missing in snapshots written before the order limit existed. */
  orders?: number;
}

type Json = unknown;

function isObject(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: Json): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isCount(value: Json): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPeriod(value: Json): value is Period {
  return typeof value === 'string' && (PERIODS as readonly string[]).includes(value);
}

/** An optional count: missing reads as null, anything else must be a count or null. */
function optionalCount(value: Json): { ok: boolean; value: number | null } {
  if (value === undefined || value === null) return { ok: true, value: null };
  return isCount(value) ? { ok: true, value } : { ok: false, value: null };
}

function readGroup(value: Json): GroupConfig | null {
  if (!isObject(value)) return null;
  const { tag, name, period, allowanceCents, maxQuantityPerProduct, maxOrderValueCents } = value;
  if (typeof tag !== 'string' || typeof name !== 'string' || !isPeriod(period)) return null;
  if (allowanceCents !== null && !isCount(allowanceCents)) return null;
  if (maxQuantityPerProduct !== null && !isCount(maxQuantityPerProduct)) return null;
  if (maxOrderValueCents !== null && !isCount(maxOrderValueCents)) return null;
  const maxOrders = optionalCount(value.maxOrdersPerPeriod);
  if (!maxOrders.ok) return null;
  if (value.paused !== undefined && typeof value.paused !== 'boolean') return null;
  return {
    tag,
    name,
    period,
    allowanceCents,
    maxQuantityPerProduct,
    maxOrderValueCents,
    maxOrdersPerPeriod: maxOrders.value,
    ...(value.paused ? { paused: true } : {}),
  };
}

function readRule(value: Json): AccessRuleConfig | null {
  if (!isObject(value)) return null;
  const { id, name, collectionIds, allowedTags, message } = value;
  if (typeof id !== 'string' || typeof name !== 'string') return null;
  if (!isStringArray(collectionIds) || !isStringArray(allowedTags)) return null;
  if (message !== null && typeof message !== 'string') return null;
  const maxPerOrder = optionalCount(value.maxPerOrder);
  if (!maxPerOrder.ok) return null;
  return {
    id,
    name,
    collectionIds,
    allowedTags,
    message,
    ...(maxPerOrder.value ? { maxPerOrder: maxPerOrder.value } : {}),
  };
}

function readMessages(value: Json): Partial<Record<MessageKey, string>> | null {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) return null;
  const messages: Partial<Record<MessageKey, string>> = {};
  for (const key of MESSAGE_KEYS) {
    const text = value[key];
    if (text === undefined) continue;
    if (typeof text !== 'string') return null;
    messages[key] = text;
  }
  return messages;
}

/** Null when the value is not a config this version understands. */
export function readFunctionConfig(value: Json): FunctionConfig | null {
  if (!isObject(value) || value.v !== 1 || typeof value.currency !== 'string') return null;
  if (!Array.isArray(value.groups) || !Array.isArray(value.rules)) return null;
  const mode = value.mode === undefined ? 'BLOCK' : value.mode;
  if (mode !== 'BLOCK' && mode !== 'WARN') return null;
  const quarterStartMonth = value.quarterStartMonth === undefined ? 1 : value.quarterStartMonth;
  if (!isCount(quarterStartMonth) || quarterStartMonth < 1 || quarterStartMonth > 12) return null;
  const messages = readMessages(value.messages);
  if (!messages) return null;
  const groups: GroupConfig[] = [];
  for (const item of value.groups) {
    const group = readGroup(item);
    if (!group) return null;
    groups.push(group);
  }
  const rules: AccessRuleConfig[] = [];
  for (const item of value.rules) {
    const rule = readRule(item);
    if (!rule) return null;
    rules.push(rule);
  }
  return { v: 1, currency: value.currency, groups, rules, mode, quarterStartMonth, messages };
}

/** Null when absent or unreadable; the Function then falls back to the full allowance and no orders. */
export function readAllowanceSnapshot(value: Json): AllowanceSnapshot | null {
  if (!isObject(value) || value.v !== 1) return null;
  const { groupTag, period, periodKey, remainingCents, currency } = value;
  if (typeof groupTag !== 'string' || !isPeriod(period) || typeof periodKey !== 'string') return null;
  if (remainingCents !== null && (typeof remainingCents !== 'number' || !Number.isSafeInteger(remainingCents))) {
    return null;
  }
  if (typeof currency !== 'string') return null;
  const orders = value.orders === undefined ? 0 : value.orders;
  if (!isCount(orders)) return null;
  return { v: 1, groupTag, period, periodKey, remainingCents, currency, orders };
}

/** The checkout message for a key in the owner's wording, or the default. */
export function messageTemplate(config: Pick<FunctionConfig, 'messages'>, key: MessageKey): string {
  const custom = config.messages?.[key];
  return custom && custom.trim() ? custom : DEFAULT_MESSAGES[key];
}

/** The input-query variables for a config: every collection a rule names and every tag either side uses. */
export function inputVariablesFor(config: FunctionConfig): FunctionInputVariables {
  const collectionIds = new Set<string>();
  const customerTags = new Set<string>();
  for (const rule of config.rules) {
    rule.collectionIds.forEach((id) => collectionIds.add(id));
    rule.allowedTags.forEach((tag) => customerTags.add(tag));
  }
  config.groups.forEach((group) => customerTags.add(group.tag));
  return { collectionIds: [...collectionIds].sort(), customerTags: [...customerTags].sort() };
}
