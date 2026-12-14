import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { useEffect } from 'react';
import { data, Form, Link, useActionData, useLoaderData, useFetcher, useNavigation } from 'react-router';
import { showToast } from '../lib/toast';
import prisma from '../db.server';
import { EMPTY_RULE, RuleBuilder } from '../components/RuleBuilder';
import { Chip, EmptyState, Icon, PageHeader } from '../components/ui';
import { actorLabel, plural, shortDate } from '../lib/format';
import { startOfLocalDay, localDateAt } from '../lib/time-zones';
import { listCollections } from '../services/admin-operations.server';
import { requireAdmin } from '../services/context.server';
import { deleteRule, listGroups, listRules, setRuleEnabled } from '../services/groups.server';
import { ruleCollections } from '../lib/rule-collections';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, admin } = await requireAdmin(request);
  const today = localDateAt(new Date(), shop.timezone);
  const monthStart = startOfLocalDay({ year: today.year, month: today.month, day: 1 }, shop.timezone);
  const [rules, groups, collections, stopped] = await Promise.all([
    listRules(shop.domain),
    listGroups(shop.domain),
    listCollections(admin),
    prisma.auditEvent.groupBy({
      by: ['subjectId'],
      where: {
        shopDomain: shop.domain,
        action: 'checkout.stopped',
        subjectType: 'rule',
        createdAt: { gte: monthStart },
      },
      _count: { _all: true },
    }),
  ]);
  const names = new Map(groups.map((group) => [group.customerTag, group.name]));
  const counts = new Map(collections.map((collection) => [collection.id, collection.productsCount]));
  return {
    rules: rules.map((rule) => {
      const collectionsOfRule = ruleCollections(rule.collections);
      return {
        id: rule.id,
        enabled: rule.enabled,
        anyGroup: rule.anyGroup,
        groups: rule.allowedTags.map((tag) => names.get(tag) ?? tag),
        collections: collectionsOfRule.map((collection) => collection.title),
        products: collectionsOfRule.reduce((sum, collection) => sum + (counts.get(collection.id) ?? 0), 0),
        maxPerOrder: rule.maxPerOrder,
        mode: rule.mode,
        paused:
          !rule.enabled && rule.pausedAt
            ? `Paused ${shortDate(rule.pausedAt, shop.timezone)}${rule.pausedBy ? ` by ${actorLabel(rule.pausedBy)}` : ''}`
            : null,
        stopped: stopped.find((row) => row.subjectId === rule.id)?._count._all ?? 0,
      };
    }),
    groups: groups.map((group) => ({ tag: group.customerTag, name: group.name })),
    collections,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const form = await request.formData();
  const rawId = form.get('id');
  const id = typeof rawId === 'string' ? rawId : '';
  const intent = form.get('intent');
  if (intent === 'toggle' && id) {
    const on = form.get('enabled') === 'on';
    await setRuleEnabled(shop, admin, actor, id, on);
    return data({ toast: on ? 'Rule turned on' : 'Rule paused' });
  }
  if (intent === 'delete' && id) {
    await deleteRule(shop, admin, actor, id);
    return data({ toast: 'Rule deleted' });
  }
  return data({ toast: null });
};

function joinNames(names: readonly string[]) {
  return names.flatMap((name, index) => [
    index === 0 ? null : index === names.length - 1 ? ' and ' : ', ',
    <Chip key={name} tone="teal">
      {name}
    </Chip>,
  ]);
}

export default function Rules() {
  const { rules, groups, collections } = useLoaderData<typeof loader>();
  const toggle = useFetcher<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const result = useActionData<typeof action>();
  useEffect(() => {
    if (result?.toast) showToast(result.toast);
  }, [result]);
  useEffect(() => {
    if (toggle.state === 'idle' && toggle.data?.toast) showToast(toggle.data.toast);
  }, [toggle.state, toggle.data]);

  return (
    <div className="page">
      <PageHeader
        title="Access rules"
        subtitle="Lock a collection so only some groups can buy from it."
        actions={
          <a className="btn" href="#new-rule">
            <Icon name="plus" size={15} />
            Add rule
          </a>
        }
      />

      <section className="card clip" aria-label="Rules">
        {rules.length === 0 ? (
          <EmptyState icon="lock" title="No rules yet">
            <p className="mut">Every product is open to every shopper. Lock a collection below.</p>
          </EmptyState>
        ) : null}
        {rules.map((rule, index) => (
          <div key={rule.id} className="row top" style={{ padding: 16, borderTop: index === 0 ? 0 : undefined }}>
            <label className="switch" style={{ marginTop: 1 }}>
              <input
                type="checkbox"
                role="switch"
                aria-label={`Rule for ${rule.collections.join(', ')} on`}
                checked={
                  toggle.formData?.get('id') === rule.id ? toggle.formData.get('enabled') === 'on' : rule.enabled
                }
                onChange={(event) => {
                  void toggle.submit(
                    { intent: 'toggle', id: rule.id, enabled: event.currentTarget.checked ? 'on' : 'off' },
                    { method: 'post' },
                  );
                }}
              />
              <span />
            </label>
            <div className="grow">
              <div
                className="inline g6"
                style={{ fontSize: 14, lineHeight: '22px', color: rule.enabled ? '#1a1a1a' : '#616161' }}
              >
                {rule.anyGroup ? 'Anyone in a group' : <>Only {joinNames(rule.groups)}</>} can buy from{' '}
                {rule.collections.map((title) => (
                  <Chip key={title} tone="info">
                    <Icon name="lock" size={12} />
                    {title}
                  </Chip>
                ))}
                {rule.maxPerOrder ? (
                  <>
                    , up to <Chip>{rule.maxPerOrder} per order</Chip>
                  </>
                ) : null}
              </div>
              <div className="sm mut" style={{ marginTop: 2 }}>
                {rule.paused ??
                  (rule.anyGroup
                    ? 'Shoppers without a group tag are stopped at checkout'
                    : rule.mode === 'HIDE'
                      ? 'Others see the price and an "Employees only" label instead of Add to cart'
                      : 'Others can see the products but not order them')}
              </div>
            </div>
            <div className="sm mut num" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              {plural(rule.products, 'product')}
              {rule.enabled ? (
                <>
                  <br />
                  {rule.stopped === 0 ? '0 stopped' : `${String(rule.stopped)} stopped this month`}
                </>
              ) : null}
            </div>
            <details className="menu">
              <summary className="btn g" aria-label="Rule actions" style={{ padding: '0 6px' }}>
                <Icon name="dots" size={16} />
              </summary>
              <div className="menu__list">
                <Link to={`/app/rules/${rule.id}`}>Edit rule</Link>
                <Form
                  method="post"
                  onSubmit={(event) => {
                    if (!window.confirm('Delete this rule? Its collections open to every shopper.'))
                      event.preventDefault();
                  }}
                >
                  <input type="hidden" name="id" value={rule.id} />
                  <button type="submit" name="intent" value="delete" className="danger">
                    Delete rule
                  </button>
                </Form>
              </div>
            </details>
          </div>
        ))}
      </section>

      <div id="new-rule">
        <RuleBuilder
          key={rules.length}
          action="/app/rules/new"
          heading="New rule"
          submitLabel="Save rule"
          groups={groups}
          collections={collections}
          initial={EMPTY_RULE}
          errors={{}}
          busy={busy}
        />
      </div>
    </div>
  );
}
