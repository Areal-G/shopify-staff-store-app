import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { RuleBuilder, EMPTY_RULE, type RuleBuilderValues } from '../components/RuleBuilder';
import { Icon, PageHeader } from '../components/ui';
import { parseRuleForm, type FieldErrors } from '../lib/forms';
import { listCollections } from '../services/admin-operations.server';
import { requireAdmin } from '../services/context.server';
import { deleteRule, getRule, listGroups, saveRule } from '../services/groups.server';
import { ruleCollections } from '../lib/rule-collections';

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop, admin } = await requireAdmin(request);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const [rule, collections, groups] = await Promise.all([
    id ? getRule(shop.domain, id) : null,
    listCollections(admin),
    listGroups(shop.domain),
  ]);
  if (id && !rule) throw new Response('Rule not found', { status: 404 });
  const saved = ruleCollections(rule?.collections);
  // Collections picked earlier stay listed even when they are not in the first page from the store.
  const options = [
    ...collections,
    ...saved
      .filter((item) => !collections.some((collection) => collection.id === item.id))
      .map((item) => ({ ...item, productsCount: 0 })),
  ];
  const initial: RuleBuilderValues = rule
    ? {
        allowedTags: rule.anyGroup ? [] : rule.allowedTags,
        anyGroup: rule.anyGroup,
        collectionIds: saved.map((item) => item.id),
        maxPerOrder: rule.maxPerOrder === null ? '' : String(rule.maxPerOrder),
        mode: rule.mode === 'HIDE' ? 'HIDE' : 'BLOCK',
        message: rule.message ?? '',
        enabled: rule.enabled,
      }
    : EMPTY_RULE;
  return {
    id,
    name: rule?.name ?? null,
    initial,
    collections: options,
    groups: groups.map((group) => ({ tag: group.customerTag, name: group.name })),
  };
};

/** What was sent, so a form with a mistake comes back as the owner left it. */
function sentValues(form: FormData): RuleBuilderValues {
  const strings = (name: string) => form.getAll(name).filter((value): value is string => typeof value === 'string');
  const one = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  return {
    allowedTags: strings('allowedTags'),
    anyGroup: form.get('anyGroup') === 'on',
    collectionIds: strings('collectionIds'),
    maxPerOrder: one('maxPerOrder'),
    mode: form.get('mode') === 'HIDE' ? 'HIDE' : 'BLOCK',
    message: one('message'),
    enabled: form.get('enabled') !== 'off',
  };
}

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
  for (const item of ruleCollections(existing?.collections)) {
    if (!known.has(item.id)) known.set(item.id, item.title);
  }
  const parsed = parseRuleForm(form, known);
  if (!parsed.ok) return data({ errors: parsed.errors, sent: sentValues(form) }, { status: 400 });
  const saved = await saveRule(shop, admin, actor, id, parsed.data);
  if (!saved.ok) {
    if ('notFound' in saved) throw new Response('Rule not found', { status: 404 });
    return data({ errors: saved.errors, sent: sentValues(form) }, { status: 400 });
  }
  return redirect(`/app/rules?toast=${id ? 'rule-saved' : 'rule-created'}`);
};

export default function RulePage() {
  const { id, name, initial, collections, groups } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const errors: FieldErrors = result?.errors ?? {};
  const busy = useNavigation().state !== 'idle';

  return (
    <div className="page" style={{ maxWidth: 820 }}>
      <PageHeader
        back={{ to: '/app/rules', label: 'Access rules' }}
        title={name ?? 'New rule'}
        subtitle="Lock a collection so only some groups can buy from it."
        actions={
          id ? (
            <Form
              method="post"
              onSubmit={(event) => {
                if (!window.confirm('Delete this rule? Its collections open to every shopper.')) event.preventDefault();
              }}
            >
              <button type="submit" name="intent" value="delete" className="btn d">
                <Icon name="x" size={15} />
                Delete rule
              </button>
            </Form>
          ) : null
        }
      />
      {errors.form ? (
        <div className="note-bad inline g8" role="alert">
          <Icon name="alert" size={16} />
          {errors.form}
        </div>
      ) : null}
      <RuleBuilder
        heading={id ? 'Rule' : 'New rule'}
        submitLabel="Save rule"
        groups={groups}
        collections={collections}
        key={result ? JSON.stringify(result.sent) : 'loaded'}
        initial={result?.sent ?? initial}
        errors={errors}
        busy={busy}
      />
    </div>
  );
}
