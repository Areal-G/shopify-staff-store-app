// Reading admin forms: every field arrives as a string; errors come back per field for the UI.

import { z } from 'zod';
import { decimalToMinor, minorDigits } from '../../shared/money';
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
      period: z.enum(PERIODS as unknown as ['MONTH', 'QUARTER', 'YEAR'], 'Choose a period'),
      allowanceCents: money(currency, 'The allowance'),
      issueStoreCredit: z.boolean(),
      maxQuantityPerProduct: positiveIntOrNull('The quantity limit'),
      maxOrderValueCents: money(currency, 'The order limit'),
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
    issueStoreCredit: form.get('issueStoreCredit') === 'on' || form.get('issueStoreCredit') === 'true',
    maxQuantityPerProduct: text(form, 'maxQuantityPerProduct'),
    maxOrderValueCents: text(form, 'maxOrderValue'),
  });
  return parsed.success
    ? ({ ok: true, data: parsed.data } as const)
    : ({ ok: false, errors: fieldErrors(parsed.error) } as const);
}

export type GroupInput = Extract<ReturnType<typeof parseGroupForm>, { ok: true }>['data'];

export function parseRuleForm(form: FormData, collectionsById: Map<string, string>) {
  const schema = z.object({
    name: z.string().min(1, 'Give the rule a name').max(80, 'Keep the name under 80 characters'),
    collectionIds: z
      .array(z.string())
      .min(1, 'Choose at least one collection')
      .max(100, 'A rule can name at most 100 collections')
      .refine((ids) => ids.every((id) => collectionsById.has(id)), 'One of the collections no longer exists'),
    allowedTags: z.array(tag).min(1, 'Name at least one customer tag that may buy').max(20),
    message: z.string().max(200, 'Keep the message under 200 characters'),
    enabled: z.boolean(),
  });
  const tags = text(form, 'allowedTags')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const parsed = schema.safeParse({
    name: text(form, 'name'),
    collectionIds: [
      ...new Set(form.getAll('collectionIds').filter((value): value is string => typeof value === 'string')),
    ],
    allowedTags: [...new Set(tags)],
    message: text(form, 'message'),
    enabled: form.get('enabled') === 'on',
  });
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) } as const;
  return {
    ok: true,
    data: {
      ...parsed.data,
      allowedTags: [...new Set(parsed.data.allowedTags)],
      collections: parsed.data.collectionIds.map((id) => ({ id, title: collectionsById.get(id) ?? id })),
      message: parsed.data.message || null,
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
