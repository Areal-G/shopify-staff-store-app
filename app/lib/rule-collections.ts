// An access rule keeps its collections as JSON, [{ "id": "gid://shopify/Collection/1", "title": "Staff
// uniforms" }]. This is the one place that reads it back, skipping anything that is not that shape.

export interface RuleCollection {
  id: string;
  title: string;
}

function isRuleCollection(item: unknown): item is RuleCollection {
  return (
    typeof item === 'object' &&
    item !== null &&
    'id' in item &&
    typeof item.id === 'string' &&
    'title' in item &&
    typeof item.title === 'string'
  );
}

export function ruleCollections(value: unknown): RuleCollection[] {
  return Array.isArray(value) ? value.filter(isRuleCollection) : [];
}

export function ruleCollectionTitles(value: unknown): string[] {
  return ruleCollections(value).map((collection) => collection.title);
}
