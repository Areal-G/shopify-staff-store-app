// Turns the groups and access rules stored by the app into the JSON the checkout Function reads.

import {
  inputVariablesFor,
  MAX_INPUT_LIST,
  type CheckoutMode,
  type FunctionConfig,
  type FunctionInputVariables,
} from '../../shared/function-config';
import { MESSAGE_KEYS, type MessageKey } from '../../shared/messages';
import { quarterStartOrDefault, type Period } from '../../shared/periods';

export interface GroupRow {
  name: string;
  customerTag: string;
  priority: number;
  period: Period;
  allowanceCents: number | null;
  /** Store credit groups pay above the credit by card, so checkout does not cap them. */
  issueStoreCredit?: boolean;
  maxQuantityPerProduct: number | null;
  maxOrderValueCents: number | null;
  maxOrdersPerPeriod?: number | null;
  /** A paused group keeps its people (checkout must pick the same group as the app) but has no limits. */
  enabled?: boolean;
}

export interface RuleRow {
  id: string;
  name: string;
  enabled: boolean;
  collections: { id: string; title: string }[];
  allowedTags: string[];
  /** Any group may buy: the tags of every group stand in for allowedTags. */
  anyGroup?: boolean;
  maxPerOrder?: number | null;
  message: string | null;
}

export interface ConfigOptions {
  mode?: CheckoutMode;
  quarterStartMonth?: number;
  messages?: unknown;
}

/** The owner's message wording from the database, keeping only known keys with text. */
export function storedMessages(value: unknown): Partial<Record<MessageKey, string>> {
  const messages: Partial<Record<MessageKey, string>> = {};
  if (typeof value !== 'object' || value === null) return messages;
  for (const key of MESSAGE_KEYS) {
    const text = (value as Record<string, unknown>)[key];
    if (typeof text === 'string' && text.trim()) messages[key] = text.trim();
  }
  return messages;
}

export class ConfigTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigTooLargeError';
  }
}

export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}

export function buildFunctionConfig(
  currency: string,
  groups: readonly GroupRow[],
  rules: readonly RuleRow[],
  options: ConfigOptions = {},
): { config: FunctionConfig; variables: FunctionInputVariables } {
  const allGroupTags = groups.map((group) => normalizeTag(group.customerTag));
  const config: FunctionConfig = {
    v: 1,
    currency,
    mode: options.mode ?? 'BLOCK',
    quarterStartMonth: quarterStartOrDefault(options.quarterStartMonth),
    messages: storedMessages(options.messages),
    groups: [...groups]
      .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name))
      .map((group) => ({
        tag: normalizeTag(group.customerTag),
        name: group.name,
        period: group.period,
        allowanceCents: group.issueStoreCredit ? null : group.allowanceCents,
        maxQuantityPerProduct: group.maxQuantityPerProduct,
        maxOrderValueCents: group.maxOrderValueCents,
        maxOrdersPerPeriod: group.maxOrdersPerPeriod ?? null,
        ...(group.enabled === false ? { paused: true } : {}),
      })),
    rules: rules
      .map((rule) => ({ ...rule, allowedTags: rule.anyGroup ? allGroupTags : rule.allowedTags }))
      .filter((rule) => rule.enabled && rule.collections.length > 0 && rule.allowedTags.length > 0)
      .map((rule) => ({
        id: rule.id,
        name: rule.name,
        collectionIds: rule.collections.map((collection) => collection.id),
        allowedTags: [...new Set(rule.allowedTags.map(normalizeTag))],
        message: rule.message?.trim() ? rule.message.trim() : null,
        ...(rule.maxPerOrder ? { maxPerOrder: rule.maxPerOrder } : {}),
      })),
  };

  const variables = inputVariablesFor(config);
  if (variables.collectionIds.length > MAX_INPUT_LIST) {
    throw new ConfigTooLargeError(
      `Access rules name ${variables.collectionIds.length} collections; checkout rules can check at most ${MAX_INPUT_LIST}`,
    );
  }
  if (variables.customerTags.length > MAX_INPUT_LIST) {
    throw new ConfigTooLargeError(
      `Groups and rules use ${variables.customerTags.length} customer tags; checkout rules can check at most ${MAX_INPUT_LIST}`,
    );
  }
  return { config, variables };
}
