// Turns the groups and access rules stored by the app into the JSON the checkout Function reads.

import {
  inputVariablesFor,
  MAX_INPUT_LIST,
  type FunctionConfig,
  type FunctionInputVariables,
} from '../../shared/function-config';
import type { Period } from '../../shared/periods';

export interface GroupRow {
  name: string;
  customerTag: string;
  priority: number;
  period: Period;
  allowanceCents: number | null;
  maxQuantityPerProduct: number | null;
  maxOrderValueCents: number | null;
}

export interface RuleRow {
  id: string;
  name: string;
  enabled: boolean;
  collections: { id: string; title: string }[];
  allowedTags: string[];
  message: string | null;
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
): { config: FunctionConfig; variables: FunctionInputVariables } {
  const config: FunctionConfig = {
    v: 1,
    currency,
    groups: [...groups]
      .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name))
      .map((group) => ({
        tag: normalizeTag(group.customerTag),
        name: group.name,
        period: group.period,
        allowanceCents: group.allowanceCents,
        maxQuantityPerProduct: group.maxQuantityPerProduct,
        maxOrderValueCents: group.maxOrderValueCents,
      })),
    rules: rules
      .filter((rule) => rule.enabled && rule.collections.length > 0 && rule.allowedTags.length > 0)
      .map((rule) => ({
        id: rule.id,
        name: rule.name,
        collectionIds: rule.collections.map((collection) => collection.id),
        allowedTags: [...new Set(rule.allowedTags.map(normalizeTag))],
        message: rule.message?.trim() ? rule.message.trim() : null,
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
