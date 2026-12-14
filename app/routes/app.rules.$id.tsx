import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { parseRuleForm, type FieldErrors } from '../lib/forms';
import { listCollections } from '../services/admin-operations.server';
import { requireAdmin } from '../services/context.server';
import { deleteRule, getRule, listGroups, saveRule } from '../services/groups.server';

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop, admin } = await requireAdmin(request);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const [rule, collections, groups] = await Promise.all([
    id ? getRule(shop.domain, id) : null,
    listCollections(admin),
    listGroups(shop.domain),
  ]);
  if (id && !rule) throw new Response('Rule not found', { status: 404 });
  const saved = (rule?.collections ?? []) as { id: string; title: string }[];
  // Collections picked earlier stay listed even when they are not in the first page from Shopify.
  const options = [...collections, ...saved.filter((item) => !collections.some((c) => c.id === item.id))];
  return {
    rule: rule && {
      id: rule.id,
      name: rule.name,
      collectionIds: saved.map((item) => item.id),
      allowedTags: rule.allowedTags.join(', '),
      message: rule.message ?? '',
      enabled: rule.enabled,
    },
    collections: options.map((item) => ({ id: item.id, title: item.title })),
    groupTags: groups.map((group) => group.customerTag),
  };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { shop, admin, actor, redirect } = await requireAdmin(request);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const form = await request.formData();
  if (form.get('intent') === 'delete' && id) {
    await deleteRule(shop, admin, actor, id);
    return redirect('/app/rules?toast=rule-deleted');
  }
  const collections = await listCollections(admin);
  const existing = id ? await getRule(shop.domain, id) : null;
  const known = new Map(collections.map((item) => [item.id, item.title]));
  for (const item of (existing?.collections ?? []) as { id: string; title: string }[]) {
    if (!known.has(item.id)) known.set(item.id, item.title);
  }
  const parsed = parseRuleForm(form, known);
  if (!parsed.ok) return data({ errors: parsed.errors }, { status: 400 });
  const saved = await saveRule(shop, admin, actor, id, parsed.data);
  if (!saved.ok) return data({ errors: saved.errors }, { status: 400 });
  return redirect(`/app/rules?toast=${id ? 'rule-saved' : 'rule-created'}`);
};

export default function RulePage() {
  const { rule, collections, groupTags } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const errors: FieldErrors = result?.errors ?? {};
  const busy = useNavigation().state !== 'idle';

  return (
    <s-page heading={rule ? rule.name : 'New access rule'} inlineSize="small">
      <s-link slot="breadcrumb-actions" href="/app/rules">
        Access rules
      </s-link>
      {errors.form && (
        <s-banner tone="critical" heading="The rule was not saved">
          <s-paragraph>{errors.form}</s-paragraph>
        </s-banner>
      )}
      <Form method="post" key={rule?.id ?? 'new'}>
        <input type="hidden" name="intent" value="save" />
        <s-section heading="Rule">
          <s-stack gap="base">
            <s-text-field
              label="Name"
              name="name"
              value={rule?.name ?? ''}
              details="For you; shoppers do not see it."
              error={errors.name}
              required
            />
            <s-checkbox
              label="Rule is on"
              name="enabled"
              value="on"
              checked={rule ? rule.enabled || undefined : true}
              details="A rule that is off is kept but not checked at checkout."
            />
          </s-stack>
        </s-section>
        <s-section heading="Collections">
          <s-stack gap="small">
            <s-paragraph color="subdued">Products in any of these collections are restricted.</s-paragraph>
            {collections.length === 0 && <s-paragraph>The store has no collections yet.</s-paragraph>}
            {collections.map((collection) => (
              <s-checkbox
                key={collection.id}
                label={collection.title}
                name="collectionIds"
                value={collection.id}
                checked={rule?.collectionIds.includes(collection.id) || undefined}
              />
            ))}
            {errors.collectionIds && <s-text tone="critical">{errors.collectionIds}</s-text>}
          </s-stack>
        </s-section>
        <s-section heading="Who can buy them">
          <s-stack gap="base">
            <s-text-field
              label="Customer tags"
              name="allowedTags"
              value={rule?.allowedTags ?? groupTags[0] ?? ''}
              details={`Separate tags with commas. Your groups use: ${groupTags.join(', ') || 'no tags yet'}.`}
              error={errors.allowedTags}
              required
            />
            <s-text-field
              label="Message at checkout (optional)"
              name="message"
              value={rule?.message ?? ''}
              placeholder="Uniforms are for staff. Sign in with your work account to buy {product}."
              details="Shown to customers who cannot buy a product here. {product} becomes the product's name."
              error={errors.message}
            />
          </s-stack>
        </s-section>
        <s-box paddingBlockStart="base">
          <s-stack direction="inline" gap="base" justifyContent="end">
            <s-button href="/app/rules">Cancel</s-button>
            <s-button type="submit" variant="primary" loading={busy || undefined}>
              {rule ? 'Save rule' : 'Create rule'}
            </s-button>
          </s-stack>
        </s-box>
      </Form>
      {rule && (
        <s-section heading="More">
          <Form
            method="post"
            onSubmit={(event) => {
              if (!window.confirm(`Delete the rule ${rule.name}?`)) event.preventDefault();
            }}
          >
            <input type="hidden" name="intent" value="delete" />
            <s-button type="submit" tone="critical">
              Delete rule
            </s-button>
          </Form>
        </s-section>
      )}
    </s-page>
  );
}
