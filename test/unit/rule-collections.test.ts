import { describe, expect, it } from 'vitest';
import { ruleCollections, ruleCollectionTitles } from '../../app/lib/rule-collections';

describe('reading a rule’s stored collections', () => {
  it('keeps well-formed entries and skips the rest', () => {
    const stored = [
      { id: 'gid://shopify/Collection/1', title: 'Staff uniforms' },
      { id: 2, title: 'Wrong id' },
      { id: 'gid://shopify/Collection/3' },
      null,
    ];
    expect(ruleCollections(stored)).toEqual([{ id: 'gid://shopify/Collection/1', title: 'Staff uniforms' }]);
    expect(ruleCollectionTitles(stored)).toEqual(['Staff uniforms']);
  });

  it('reads anything that is not a list as no collections', () => {
    expect(ruleCollections(null)).toEqual([]);
    expect(ruleCollections({ id: 'gid://shopify/Collection/1', title: 'One' })).toEqual([]);
  });
});
