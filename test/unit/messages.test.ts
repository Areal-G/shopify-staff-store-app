// Every word a message may use in braces must be filled at checkout: shoppers must never see "{limit}".
import { describe, expect, it } from 'vitest';
import { findProblems, type CartSnapshot } from '../../extensions/staff-store-validation/src/engine';
import type { FunctionConfig } from '../../shared/function-config';
import {
  checkMessage,
  MESSAGE_KEYS,
  MESSAGE_PLACEHOLDERS,
  RULE_MESSAGE_PLACEHOLDERS,
  type MessageKey,
} from '../../shared/messages';
import { parseRuleForm } from '../../app/lib/forms';

const UNIFORMS = 'gid://shopify/Collection/101';
const WHOLESALE = 'gid://shopify/Collection/202';
const FLEECE = { id: 'gid://shopify/Product/1', title: 'Staff Fleece', collectionIds: [UNIFORMS] };
const COFFEE = { id: 'gid://shopify/Product/2', title: 'Coffee', collectionIds: [WHOLESALE] };
const MUG = { id: 'gid://shopify/Product/3', title: 'Mug', collectionIds: [] };

const CONFIG: FunctionConfig = {
  v: 1,
  currency: 'USD',
  groups: [
    {
      tag: 'staff',
      name: 'Staff',
      period: 'QUARTER',
      allowanceCents: 50000,
      maxQuantityPerProduct: 3,
      maxOrderValueCents: 30000,
      maxOrdersPerPeriod: 2,
    },
  ],
  rules: [
    { id: 'u', name: 'Uniforms', collectionIds: [UNIFORMS], allowedTags: ['staff'], message: null },
    { id: 'w', name: 'Wholesale', collectionIds: [WHOLESALE], allowedTags: ['staff'], message: null, maxPerOrder: 2 },
  ],
};

const snapshot = (remainingCents: number, orders = 0) => ({
  v: 1,
  groupTag: 'staff',
  period: 'QUARTER',
  periodKey: '2026-Q4',
  remainingCents,
  currency: 'USD',
  orders,
});

function cart(subtotal: string, lines: CartSnapshot['lines'], customer: CartSnapshot['customer']): CartSnapshot {
  return { localDate: '2026-12-14', currency: 'USD', subtotal, customer, lines };
}

const staff = (allowance: unknown) => ({ id: 'c', tags: ['staff'], allowance });

/** A cart that breaks the rule behind each message. */
const CARTS: Record<MessageKey, CartSnapshot> = {
  orderCap: cart('350.00', [{ quantity: 1, product: MUG }], staff(snapshot(50000))),
  quantity: cart('40.00', [{ quantity: 4, product: MUG }], staff(snapshot(50000))),
  allowance: cart('250.00', [{ quantity: 1, product: MUG }], staff(snapshot(12000))),
  allowanceUsed: cart('10.00', [{ quantity: 1, product: MUG }], staff(snapshot(0))),
  ordersPerPeriod: cart('10.00', [{ quantity: 1, product: MUG }], staff(snapshot(50000, 2))),
  collectionPerOrder: cart('30.00', [{ quantity: 3, product: COFFEE }], staff(snapshot(50000))),
  notAllowed: cart('30.00', [{ quantity: 1, product: FLEECE }], { id: 'c', tags: [], allowance: null }),
  signIn: cart('30.00', [{ quantity: 1, product: FLEECE }], null),
};

const everyWord = (words: readonly string[]) => words.map((word) => `{${word}}`).join(' · ');

describe('checkout messages', () => {
  for (const key of MESSAGE_KEYS) {
    it(`fills every word the ${key} message may use`, () => {
      const config = { ...CONFIG, messages: { [key]: everyWord(MESSAGE_PLACEHOLDERS[key]) } };
      const found = findProblems(config, false, CARTS[key]).filter((problem) => problem.kind === key);
      expect(found).toHaveLength(1);
      expect(found[0]?.message).not.toMatch(/[{}]/);
    });
  }

  it('fills every word a rule’s own message may use, signed in or not', () => {
    const rules = CONFIG.rules.map((rule) => ({ ...rule, message: everyWord(RULE_MESSAGE_PLACEHOLDERS) }));
    for (const key of ['notAllowed', 'signIn'] as const) {
      const [found] = findProblems({ ...CONFIG, rules }, false, CARTS[key]);
      expect(found?.message).toBe('Staff Fleece');
    }
  });

  it('refuses a word that message cannot fill, naming it and the words it can use', () => {
    expect(checkMessage('You used {limit}', MESSAGE_PLACEHOLDERS.allowanceUsed)).toBe(
      '{limit} is not filled in this message. Only these words can go in braces: group, total',
    );
    expect(checkMessage('{group} can place {limit}. This is {total}', MESSAGE_PLACEHOLDERS.ordersPerPeriod)).toMatch(
      /^\{total\} is not filled/,
    );
    expect(checkMessage('Sign in, {group}', MESSAGE_PLACEHOLDERS.signIn)).toMatch(/^\{group\} is not filled/);
  });

  it('checks a rule’s own message the same way', () => {
    const form = new FormData();
    form.set('collectionIds', UNIFORMS);
    form.set('allowedTags', 'staff');
    form.set('message', 'Trade only {limt}');
    const parsed = parseRuleForm(form, new Map([[UNIFORMS, 'Uniforms']]));
    expect(parsed).toMatchObject({ ok: false, errors: { message: expect.stringMatching(/\{limt\}/) } });
    form.set('message', 'Ask us about {product}');
    expect(parsed.ok || parseRuleForm(form, new Map([[UNIFORMS, 'Uniforms']])).ok).toBe(true);
  });
});
