// Reading admin forms: every field arrives as a string; errors come back per field for the UI.

import { z } from 'zod';
import { decimalToMinor, minorDigits } from '../../shared/money';
import {
  checkMessage,
  MESSAGE_KEYS,
  MESSAGE_PLACEHOLDERS,
  RULE_MESSAGE_PLACEHOLDERS,
  type MessageKey,
} from '../../shared/messages';
import { PERIODS } from '../../shared/periods';

export type FieldErrors = Record<string, string>;

export type FormResult<T> = { ok: true; data: T } | { ok: false; errors: FieldErrors };

export function fieldErrors(error: z.ZodError): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    errors[key] ??= issue.message;
  }
  return errors;
}

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** "" -> null, "500" or "500.00" -> minor units, anything else -> a field error. */
const money = (currency: string, label: string) =>
  z.string().transform((value, context) => {
    if (value === '') return null;
    const plain = value.replace(/[$,\s]/g, '');
    const digits = minorDigits(currency);
    // Typed amounts are never rounded: 12.345 dollars is a mistake to point out, not to fix.
    const pattern = digits === 0 ? /^\d+$/ : new RegExp(`^\\d+(\\.\\d{1,${String(digits)}})?$`);
    const cents = pattern.test(plain) ? decimalToMinor(plain, currency) : null;
    if (cents === null) {
      const example = digits === 0 ? '500' : `500.${'0'.repeat(digits)}`;
      context.addIssue({ code: 'custom', message: `${label} must be an amount like ${example}` });
      return z.NEVER;
    }
    return cents;
  });

const positiveIntOrNull = (label: string) =>
  z.string().transform((value, context) => {
    if (value === '') return null;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > 100_000) {
      context.addIssue({ code: 'custom', message: `${label} must be a whole number from 1` });
      return z.NEVER;
    }
    return number;
  });

export const TAG_PATTERN = /^[a-z0-9][a-z0-9 _-]{0,39}$/;

const tag = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(TAG_PATTERN, 'Use 1–40 letters, numbers, spaces, dashes or underscores, starting with a letter or number'),
  );

export function parseGroupForm(form: FormData, currency: string) {
  const schema = z
    .object({
      name: z.string().min(1, 'Give the group a name').max(60, 'Keep the name under 60 characters'),
      customerTag: tag,
      priority: z.coerce.number().int('Priority is a whole number').min(0).max(1000),
      period: z.enum(PERIODS as unknown as ['MONTH', 'QUARTER', 'YEAR', 'NEVER'], 'Choose a period'),
      allowanceCents: money(currency, 'The allowance'),
      issueStoreCredit: z.boolean(),
      maxQuantityPerProduct: positiveIntOrNull('The quantity limit'),
      maxOrderValueCents: money(currency, 'The order limit'),
      maxOrdersPerPeriod: positiveIntOrNull('The order count'),
    })
    .refine((group) => !(group.issueStoreCredit && group.allowanceCents === null), {
      error: 'Set an allowance to issue it as store credit',
      path: ['issueStoreCredit'],
    })
    .refine((group) => group.maxOrderValueCents !== 0, {
      error: 'The order limit must be more than zero',
      path: ['maxOrderValueCents'],
    });

  const parsed = schema.safeParse({
    name: text(form, 'name'),
    customerTag: text(form, 'customerTag'),
    priority: text(form, 'priority') || '100',
    period: text(form, 'period'),
    allowanceCents: text(form, 'allowance'),
    issueStoreCredit:
      form.get('issueStoreCredit') === 'on' ||
      form.get('issueStoreCredit') === 'true' ||
      form.get('allowanceMode') === 'credit',
    maxQuantityPerProduct: text(form, 'maxQuantityPerProduct'),
    maxOrderValueCents: text(form, 'maxOrderValue'),
    maxOrdersPerPeriod: text(form, 'maxOrdersPerPeriod'),
  });
  return parsed.success
    ? ({ ok: true, data: parsed.data } as const)
    : ({ ok: false, errors: fieldErrors(parsed.error) } as const);
}

export type GroupInput = Extract<ReturnType<typeof parseGroupForm>, { ok: true }>['data'];

/**
 * The rule builder reads as a sentence: "Only [groups] can buy from [collection]", optionally "up to [n] per
 * order", and "Anyone in a group" instead of naming groups. Group choices arrive as their tags.
 */
export function parseRuleForm(form: FormData, collectionsById: Map<string, string>) {
  const schema = z.object({
    collectionIds: z
      .array(z.string())
      .min(1, 'Pick a collection')
      .max(100, 'A rule can name at most 100 collections')
      .refine((ids) => ids.every((id) => collectionsById.has(id)), 'One of the collections no longer exists'),
    anyGroup: z.boolean(),
    allowedTags: z.array(tag).max(20),
    maxPerOrder: positiveIntOrNull('The per-order limit'),
    mode: z.enum(['BLOCK', 'HIDE'], 'Choose what shoppers outside the groups see'),
    message: z.string().refine((value) => !value || checkMessage(value, RULE_MESSAGE_PLACEHOLDERS) === null, {
      error: (issue) => checkMessage(String(issue.input), RULE_MESSAGE_PLACEHOLDERS) ?? 'Check the message',
    }),
    enabled: z.boolean(),
  });
  const tags = [
    ...form.getAll('allowedTags').filter((value): value is string => typeof value === 'string'),
    ...text(form, 'allowedTagsText').split(','),
  ]
    .map((value) => value.trim())
    .filter(Boolean);
  const anyGroup = tags.includes('*') || form.get('anyGroup') === 'on';
  const parsed = schema.safeParse({
    collectionIds: [
      ...new Set(
        form.getAll('collectionIds').filter((value): value is string => typeof value === 'string' && value !== ''),
      ),
    ],
    anyGroup,
    allowedTags: [...new Set(tags.filter((value) => value !== '*'))],
    maxPerOrder: form.get('verb') === 'some' || text(form, 'maxPerOrder') ? text(form, 'maxPerOrder') : '',
    mode: text(form, 'mode') || 'BLOCK',
    message: text(form, 'message'),
    enabled: form.get('enabled') === null ? true : form.get('enabled') === 'on',
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) } as const;
  const data = parsed.data;
  if (!data.anyGroup && data.allowedTags.length === 0) {
    return { ok: false, errors: { allowedTags: 'Pick at least one group' } } as const;
  }
  if (form.get('verb') === 'some' && data.maxPerOrder === null) {
    return { ok: false, errors: { maxPerOrder: 'Say how many per order' } } as const;
  }
  const collections = data.collectionIds.map((id) => ({ id, title: collectionsById.get(id) ?? id }));
  return {
    ok: true,
    data: {
      ...data,
      allowedTags: data.anyGroup ? [] : [...new Set(data.allowedTags)],
      collections,
      name: collections
        .map((collection) => collection.title)
        .join(', ')
        .slice(0, 80),
      message: data.message || null,
    },
  } as const;
}

export type RuleInput = Extract<ReturnType<typeof parseRuleForm>, { ok: true }>['data'];

export function parseEntryForm(form: FormData, currency: string) {
  const schema = z.object({
    direction: z.enum(['TOP_UP', 'ADD', 'REMOVE'], 'Choose what to do'),
    amountCents: money(currency, 'The amount').refine((cents) => cents !== null && cents > 0, 'Enter an amount'),
    note: z.string().max(300, 'Keep the note under 300 characters'),
    idempotencyKey: z.string().min(8).max(64),
  });
  const parsed = schema.safeParse({
    direction: text(form, 'direction'),
    amountCents: text(form, 'amount'),
    note: text(form, 'note'),
    idempotencyKey: text(form, 'idempotencyKey'),
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) } as const;
  const cents = parsed.data.amountCents ?? 0;
  return {
    ok: true,
    data: {
      kind: parsed.data.direction === 'TOP_UP' ? ('TOP_UP' as const) : ('ADJUSTMENT' as const),
      amountCents: parsed.data.direction === 'REMOVE' ? -cents : cents,
      note: parsed.data.note,
      idempotencyKey: parsed.data.idempotencyKey,
    },
  } as const;
}

export function parseSettingsForm(form: FormData) {
  const schema = z.object({
    enforcementMode: z.enum(['BLOCK', 'WARN', 'OFF'], 'Choose what checkout does'),
    quarterStartMonth: z.coerce.number().int().min(1).max(12),
    countRefunds: z.boolean(),
    lowBalanceEmail: z.boolean(),
    newPeriodEmail: z.boolean(),
    accountBlockEnabled: z.boolean(),
  });
  const on = (name: string) => form.get(name) === 'on' || form.get(name) === 'true';
  const parsed = schema.safeParse({
    enforcementMode: text(form, 'enforcementMode'),
    quarterStartMonth: text(form, 'quarterStartMonth') || '1',
    countRefunds: on('countRefunds'),
    lowBalanceEmail: on('lowBalanceEmail'),
    newPeriodEmail: on('newPeriodEmail'),
    accountBlockEnabled: on('accountBlockEnabled'),
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) } as const;

  const messages: Partial<Record<MessageKey, string>> = {};
  const errors: FieldErrors = {};
  for (const key of MESSAGE_KEYS) {
    const value = form.get(`message.${key}`);
    if (typeof value !== 'string') continue;
    const problem = checkMessage(value, MESSAGE_PLACEHOLDERS[key]);
    if (problem) errors[`message.${key}`] = problem;
    else messages[key] = value.trim();
  }
  if (Object.keys(errors).length) return { ok: false, errors } as const;
  return { ok: true, data: { ...parsed.data, messages } } as const;
}

export type SettingsInput = Extract<ReturnType<typeof parseSettingsForm>, { ok: true }>['data'];
