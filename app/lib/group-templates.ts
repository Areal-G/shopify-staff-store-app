// Starting points for a new group. A template only fills the form: nothing is saved until Save.

export type TemplateKey = 'uniform' | 'discount' | 'trade';

/** The group form's fields as the form holds them (strings, like the inputs). */
export interface GroupFormValues {
  name: string;
  customerTag: string;
  priority: string;
  period: 'MONTH' | 'QUARTER' | 'YEAR' | 'NEVER';
  allowance: string;
  allowanceMode: 'tracked' | 'credit';
  maxQuantityPerProduct: string;
  maxOrderValue: string;
  maxOrdersPerPeriod: string;
}

export interface GroupTemplate {
  key: TemplateKey;
  title: string;
  /** One line under the title on the Groups page. */
  blurb: string;
  values: GroupFormValues;
  /** What the template suggests next (a collection to lock), shown after it fills the form. */
  hint: string;
}

export const EMPTY_GROUP: GroupFormValues = {
  name: '',
  customerTag: '',
  priority: '20',
  period: 'QUARTER',
  allowance: '',
  allowanceMode: 'tracked',
  maxQuantityPerProduct: '',
  maxOrderValue: '',
  maxOrdersPerPeriod: '',
};

export const GROUP_TEMPLATES: readonly GroupTemplate[] = [
  {
    key: 'uniform',
    title: 'Uniform allowance',
    blurb: '$300 a year, uniforms only',
    values: {
      ...EMPTY_GROUP,
      name: 'Uniforms',
      customerTag: 'uniforms',
      period: 'YEAR',
      allowance: '300.00',
    },
    hint: 'Next, lock your uniforms collection to this group in Rules.',
  },
  {
    key: 'discount',
    title: 'Staff discount store',
    blurb: 'no cap, 3 per product',
    values: {
      ...EMPTY_GROUP,
      name: 'Staff',
      customerTag: 'staff',
      maxQuantityPerProduct: '3',
    },
    hint: 'Pair it with a staff discount in Shopify for customers tagged staff.',
  },
  {
    key: 'trade',
    title: 'Trade customers',
    blurb: 'locked trade collection',
    values: {
      ...EMPTY_GROUP,
      name: 'Trade',
      customerTag: 'trade',
      priority: '30',
    },
    hint: 'Next, lock your trade collection to this group in Rules.',
  },
];

/**
 * The form's values after choosing a template. Fields the template leaves empty are cleared, and a name or
 * tag already used by another group gets a number ("Staff 2", "staff-2") so Save does not fail on it.
 */
export function applyTemplate(
  key: TemplateKey,
  taken: { names: readonly string[]; tags: readonly string[] } = { names: [], tags: [] },
): GroupFormValues {
  const template = GROUP_TEMPLATES.find((item) => item.key === key);
  if (!template) return { ...EMPTY_GROUP };
  const names = new Set(taken.names.map((name) => name.trim().toLowerCase()));
  const tags = new Set(taken.tags.map((tag) => tag.trim().toLowerCase()));
  let name = template.values.name;
  let tag = template.values.customerTag;
  for (let n = 2; names.has(name.toLowerCase()) || tags.has(tag); n++) {
    name = `${template.values.name} ${String(n)}`;
    tag = `${template.values.customerTag}-${String(n)}`;
  }
  return { ...template.values, name, customerTag: tag };
}
