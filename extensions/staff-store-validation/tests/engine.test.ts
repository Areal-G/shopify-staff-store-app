import { describe, expect, it } from 'vitest';
import {
  inputVariablesFor,
  readAllowanceSnapshot,
  readFunctionConfig,
  type FunctionConfig,
} from '../../../shared/function-config';
import { evaluateCart, groupFor, type CartSnapshot } from '../src/engine';
import { CONFIG } from './cases';

const config = readFunctionConfig(CONFIG) as FunctionConfig;

function cart(overrides: Partial<CartSnapshot>): CartSnapshot {
  return { localDate: '2026-12-14', currency: 'USD', subtotal: '10.00', customer: null, lines: [], ...overrides };
}

describe('readFunctionConfig', () => {
  it('reads the config the app writes', () => {
    expect(config.groups.map((group) => group.tag)).toEqual(['b2b-gold', 'staff']);
  });

  it('rejects configs it does not understand', () => {
    expect(readFunctionConfig(null)).toBeNull();
    expect(readFunctionConfig({ ...CONFIG, v: 2 })).toBeNull();
    expect(readFunctionConfig({ ...CONFIG, groups: [{ tag: 'x' }] })).toBeNull();
    expect(readFunctionConfig({ ...CONFIG, groups: [{ ...CONFIG.groups[0], period: 'WEEK' }] })).toBeNull();
    expect(readFunctionConfig({ ...CONFIG, groups: [{ ...CONFIG.groups[0], maxOrderValueCents: 1.5 }] })).toBeNull();
    expect(readFunctionConfig({ ...CONFIG, rules: [{ ...CONFIG.rules[0], allowedTags: 'staff' }] })).toBeNull();
    // Checkout then says the store is unavailable rather than guessing when quarters start.
    for (const quarterStartMonth of [0, 13, '2', 1.5])
      expect(readFunctionConfig({ ...CONFIG, quarterStartMonth })).toBeNull();
    expect(readFunctionConfig({ ...CONFIG, messages: { orderCap: 5 } })).toBeNull();
  });
});

describe('readAllowanceSnapshot', () => {
  it('accepts a well-formed snapshot and nothing else', () => {
    const snapshot = {
      v: 1,
      groupTag: 'staff',
      period: 'QUARTER',
      periodKey: '2026-Q4',
      remainingCents: -5,
      currency: 'USD',
    };
    expect(readAllowanceSnapshot(snapshot)).toEqual({ ...snapshot, orders: 0 });
    expect(readAllowanceSnapshot({ ...snapshot, remainingCents: '5' })).toBeNull();
    expect(readAllowanceSnapshot('{"v":1}')).toBeNull();
  });
});

describe('inputVariablesFor', () => {
  it('lists every collection and tag once, sorted', () => {
    expect(inputVariablesFor(config)).toEqual({
      collectionIds: ['gid://shopify/Collection/101', 'gid://shopify/Collection/202'],
      customerTags: ['b2b-gold', 'staff'],
    });
  });
});

describe('evaluateCart', () => {
  it('picks the group by priority order', () => {
    expect(groupFor(config, ['staff', 'b2b-gold'])?.tag).toBe('b2b-gold');
    expect(groupFor(config, ['staff'])?.tag).toBe('staff');
    expect(groupFor(config, ['vip'])).toBeNull();
  });

  it('ignores an allowance snapshot taken for another group', () => {
    const errors = evaluateCart(
      config,
      false,
      cart({
        subtotal: '250.00',
        customer: {
          id: 'c',
          tags: ['staff'],
          allowance: {
            v: 1,
            groupTag: 'b2b-gold',
            period: 'QUARTER',
            periodKey: '2026-Q4',
            remainingCents: 0,
            currency: 'USD',
          },
        },
      }),
    );
    expect(errors).toEqual([]);
  });

  it('blocks when the subtotal cannot be read', () => {
    const errors = evaluateCart(
      config,
      false,
      cart({ subtotal: 'abc', customer: { id: 'c', tags: ['staff'], allowance: null } }),
    );
    expect(errors[0]?.message).toMatch(/unavailable/);
  });

  it('reports a restricted product once however many lines it has', () => {
    const fleece = { id: 'p1', title: 'Fleece', collectionIds: ['gid://shopify/Collection/101'] };
    const errors = evaluateCart(
      config,
      false,
      cart({
        lines: [
          { quantity: 1, product: fleece },
          { quantity: 1, product: fleece },
        ],
      }),
    );
    expect(errors).toHaveLength(1);
  });

  it('falls back to the default wording for a message left blank', () => {
    const blank = { ...config, messages: { orderCap: '   ' } };
    const problems = evaluateCart(
      blank,
      false,
      cart({
        subtotal: '350.00',
        customer: { id: 'c', tags: ['staff'], allowance: null },
        lines: [{ quantity: 1, product: { id: 'p', title: 'Mug', collectionIds: [] } }],
      }),
    );
    expect(problems.map((problem) => problem.message)).toContain(
      'Staff orders can be up to $300.00. This one is $350.00.',
    );
  });

  it('uses the shop’s local date to decide the period', () => {
    const customer = {
      id: 'c',
      tags: ['staff'],
      allowance: {
        v: 1,
        groupTag: 'staff',
        period: 'QUARTER',
        periodKey: '2026-Q4',
        remainingCents: 0,
        currency: 'USD',
      },
    };
    expect(evaluateCart(config, false, cart({ localDate: '2026-12-31', customer }))).toHaveLength(1);
    expect(evaluateCart(config, false, cart({ localDate: '2027-01-01', customer }))).toHaveLength(0);
  });
});
