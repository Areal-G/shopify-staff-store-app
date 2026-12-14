import { describe, expect, it } from 'vitest';
import { readFunctionConfig } from '../../shared/function-config';
import { evaluateCart } from '../../extensions/staff-store-validation/src/engine';
import {
  buildFunctionConfig,
  ConfigTooLargeError,
  type GroupRow,
  type RuleRow,
} from '../../app/lib/function-config-builder';

const staff: GroupRow = {
  name: 'Staff',
  customerTag: ' Staff ',
  priority: 20,
  period: 'QUARTER',
  allowanceCents: 50000,
  maxQuantityPerProduct: 3,
  maxOrderValueCents: null,
};
const gold: GroupRow = { ...staff, name: 'B2B Gold', customerTag: 'b2b-gold', priority: 10, allowanceCents: null };

const uniforms: RuleRow = {
  id: 'r1',
  name: 'Uniforms',
  enabled: true,
  collections: [{ id: 'gid://shopify/Collection/1', title: 'Uniforms' }],
  allowedTags: ['STAFF', 'staff'],
  message: '  ',
};

describe('buildFunctionConfig', () => {
  it('orders groups by priority and normalises tags', () => {
    const { config, variables } = buildFunctionConfig('USD', [staff, gold], [uniforms]);
    expect(config.groups.map((group) => group.tag)).toEqual(['b2b-gold', 'staff']);
    expect(config.rules).toEqual([
      {
        id: 'r1',
        name: 'Uniforms',
        collectionIds: ['gid://shopify/Collection/1'],
        allowedTags: ['staff'],
        message: null,
      },
    ]);
    expect(variables).toEqual({ collectionIds: ['gid://shopify/Collection/1'], customerTags: ['b2b-gold', 'staff'] });
  });

  it('keeps a paused group in its place, marked paused, so checkout picks the same group as the app', () => {
    const { config } = buildFunctionConfig('USD', [staff, { ...gold, enabled: false }], []);
    expect(config.groups.map((group) => [group.tag, group.paused ?? false])).toEqual([
      ['b2b-gold', true],
      ['staff', false],
    ]);
    expect(readFunctionConfig(JSON.parse(JSON.stringify(config)))).toEqual(config);
    const errors = evaluateCart(config, false, {
      localDate: '2026-12-14',
      currency: 'USD',
      subtotal: '9000.00',
      customer: { id: 'c', tags: ['staff', 'b2b-gold'], allowance: null },
      lines: [{ quantity: 40, product: { id: 'p', title: 'Mug', collectionIds: [] } }],
    });
    expect(errors).toEqual([]);
  });

  it('leaves out disabled and empty rules', () => {
    const { config } = buildFunctionConfig(
      'USD',
      [],
      [
        { ...uniforms, enabled: false },
        { ...uniforms, id: 'r2', collections: [] },
        { ...uniforms, id: 'r3', allowedTags: [] },
      ],
    );
    expect(config.rules).toEqual([]);
  });

  it('produces a config the Function reads back and enforces', () => {
    const { config } = buildFunctionConfig('USD', [staff], [uniforms]);
    const read = readFunctionConfig(JSON.parse(JSON.stringify(config)));
    expect(read).toEqual(config);
    const errors = evaluateCart(read, false, {
      localDate: '2026-12-14',
      currency: 'USD',
      subtotal: '30.00',
      customer: null,
      lines: [{ quantity: 1, product: { id: 'p', title: 'Fleece', collectionIds: ['gid://shopify/Collection/1'] } }],
    });
    expect(errors.map((error) => error.message)).toEqual(['Sign in with an eligible account to buy Fleece.']);
  });

  it('refuses more collections or tags than an input variable can hold', () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ id: `gid://shopify/Collection/${i}`, title: `C${i}` }));
    expect(() => buildFunctionConfig('USD', [], [{ ...uniforms, collections: many }])).toThrow(ConfigTooLargeError);
    const tags = Array.from({ length: 101 }, (_, i) => `tag-${i}`);
    expect(() => buildFunctionConfig('USD', [], [{ ...uniforms, allowedTags: tags }])).toThrow(/at most 100/);
  });
});
