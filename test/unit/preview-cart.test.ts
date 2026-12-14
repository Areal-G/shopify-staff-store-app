import { describe, expect, it } from 'vitest';
import type { Problem } from '../../extensions/staff-store-validation/src/engine';
import {
  explainProblem,
  fixedQuantities,
  formatItems,
  MAX_PREVIEW_LINES,
  parseItems,
  subtotalOf,
  withQuantity,
} from '../../app/lib/preview-cart';

const LINES = [
  { title: 'Chef jacket', priceCents: 4500, quantity: 4 },
  { title: 'Coffee beans 5 kg', priceCents: 12000, quantity: 1 },
  { title: 'Wool scarf', priceCents: 3000, quantity: 1 },
];

const QUANTITY: Problem = { kind: 'quantity', message: '', lines: [0], limit: 3, actual: 4 };
const NOT_ALLOWED: Problem = { kind: 'notAllowed', message: '', lines: [1], limit: null, actual: null, ruleId: 'r1' };
const ORDER_CAP: Problem = { kind: 'orderCap', message: '', lines: [], limit: 30000, actual: 33000 };

const CONTEXT = {
  lines: LINES,
  groupName: 'Staff',
  allowedGroups: 'Trade gold',
  ruleName: 'Wholesale Packs',
  fixedSubtotalCents: 16500,
  shopperName: 'Priya',
  currency: 'USD',
};

describe('the preview cart in the address', () => {
  it('reads products and quantities, skipping bad parts and repeats', () => {
    expect(parseItems('8001x4,8005x1, 8010x1')).toEqual([
      { number: '8001', quantity: 4 },
      { number: '8005', quantity: 1 },
      { number: '8010', quantity: 1 },
    ]);
    expect(parseItems('8001x4,8001x2,abc,8002x0,8003x-1,8004')).toEqual([{ number: '8001', quantity: 4 }]);
    expect(parseItems(null)).toEqual([]);
  });

  it('keeps at most a set number of lines', () => {
    const many = Array.from({ length: 20 }, (_, index) => `${String(9000 + index)}x1`).join(',');
    expect(parseItems(many)).toHaveLength(MAX_PREVIEW_LINES);
  });

  it('writes the cart back the same way', () => {
    expect(formatItems(parseItems('8001x4,8005x1'))).toBe('8001x4,8005x1');
  });

  it('changes, adds and removes lines, and caps the quantity', () => {
    const cart = parseItems('8001x4');
    expect(withQuantity(cart, '8001', 3)).toEqual([{ number: '8001', quantity: 3 }]);
    expect(withQuantity(cart, '8005', 1)).toEqual([...cart, { number: '8005', quantity: 1 }]);
    expect(withQuantity(cart, '8001', 0)).toEqual([]);
    expect(withQuantity(cart, '8001', 5000)).toEqual([{ number: '8001', quantity: 999 }]);
  });
});

describe('fixing the cart', () => {
  it('lowers quantities and removes blocked products before working out the new subtotal', () => {
    const quantities = fixedQuantities(LINES, [QUANTITY, NOT_ALLOWED, ORDER_CAP]);
    expect(quantities).toEqual([3, 0, 1]);
    expect(subtotalOf(LINES, quantities)).toBe(16500);
  });

  it('explains each problem with its fix, as on the design', () => {
    expect(explainProblem(QUANTITY, CONTEXT)).toEqual({
      summary: 'Chef jacket ×4 is over the Staff limit of 3 per product.',
      fix: 'lower the quantity to 3',
      lineNote: 'Staff can buy up to 3',
      apply: { line: 0, quantity: 3 },
    });
    expect(explainProblem(NOT_ALLOWED, CONTEXT)).toMatchObject({
      summary: 'Coffee beans 5 kg is only for Trade gold.',
      fix: 'remove it',
      apply: { line: 1, quantity: 0 },
    });
    expect(explainProblem(ORDER_CAP, CONTEXT)).toMatchObject({
      summary: 'The order is $330.00. Staff orders can be up to $300.00.',
      fix: 'the fixes above bring it to $165.00',
      apply: null,
    });
  });

  it('asks to remove the amount still over when the line fixes are not enough', () => {
    const still = { ...CONTEXT, fixedSubtotalCents: 31000 };
    expect(explainProblem(ORDER_CAP, still).fix).toBe('remove items worth $10.00');
    const allowance: Problem = { kind: 'allowance', message: '', lines: [], limit: 5000, actual: 33000 };
    expect(explainProblem(allowance, still).fix).toBe('remove items worth $260.00, or top up Priya');
  });

  it('has a sentence for every kind of problem', () => {
    const kinds: Problem['kind'][] = [
      'orderCap',
      'quantity',
      'allowance',
      'allowanceUsed',
      'ordersPerPeriod',
      'collectionPerOrder',
      'notAllowed',
      'signIn',
      'currency',
      'unavailable',
    ];
    for (const kind of kinds) {
      const explained = explainProblem({ kind, message: 'Message', lines: [], limit: 1, actual: 2 }, CONTEXT);
      expect(explained.summary.length).toBeGreaterThan(5);
      expect(explained.fix.length).toBeGreaterThan(3);
    }
  });
});
