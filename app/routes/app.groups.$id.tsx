import { useEffect } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { minorToDecimal } from '../../shared/money';
import { money, PERIOD_LABEL, plural } from '../lib/format';
import { parseGroupForm, type FieldErrors } from '../lib/forms';
import { showToast } from '../lib/toast';
import { issueGroupStoreCredit } from '../services/allowances.server';
import { requireAdmin } from '../services/context.server';
import { deleteGroup, getGroup, saveGroup } from '../services/groups.server';

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const group = id ? await getGroup(shop.domain, id) : null;
  if (id && !group) throw new Response('Group not found', { status: 404 });
  return {
    currency: shop.currency,
    group: group && {
      id: group.id,
      name: group.name,
      customerTag: group.customerTag,
      priority: String(group.priority),
      period: group.period,
      allowance: group.allowanceCents === null ? '' : minorToDecimal(group.allowanceCents, shop.currency),
      issueStoreCredit: group.issueStoreCredit,
      maxQuantityPerProduct: group.maxQuantityPerProduct === null ? '' : String(group.maxQuantityPerProduct),
      maxOrderValue: group.maxOrderValueCents === null ? '' : minorToDecimal(group.maxOrderValueCents, shop.currency),
    },
  };
};

type ActionResult = { errors: FieldErrors } | { toast: string; isError?: boolean };

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { shop, admin, actor, redirect } = await requireAdmin(request);
  const id = params.id === 'new' ? null : (params.id ?? null);
  const form = await request.formData();
  const intent = form.get('intent');

  if (intent === 'delete' && id) {
    await deleteGroup(shop, admin, actor, id);
    return redirect('/app/groups?toast=group-deleted');
  }

  if (intent === 'issue-credit' && id) {
    const result = await issueGroupStoreCredit(shop, admin, actor, id);
    const failed = result.failed.length;
    const toast =
      result.issued === 0 && failed === 0
        ? 'Everyone already has this period’s store credit'
        : `Issued ${money(result.totalCents, shop.currency)} to ${plural(result.issued, 'employee')}` +
          (failed ? `; ${plural(failed, 'needs', 'need')} a look on their page` : '');
    return data<ActionResult>({ toast, isError: failed > 0 });
  }

  const parsed = parseGroupForm(form, shop.currency);
  if (!parsed.ok) return data<ActionResult>({ errors: parsed.errors }, { status: 400 });
  const saved = await saveGroup(shop, admin, actor, id, parsed.data);
  if (!saved.ok) return data<ActionResult>({ errors: saved.errors }, { status: 400 });
  return redirect(`/app/groups?toast=${id ? 'group-saved' : 'group-created'}`);
};

export default function GroupPage() {
  const { group, currency } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const errors: FieldErrors = result && 'errors' in result ? result.errors : {};
  const busy = navigation.state !== 'idle';

  useEffect(() => {
    if (result && 'toast' in result) showToast(result.toast, { isError: result.isError ?? false });
  }, [result]);

  return (
    <s-page heading={group ? group.name : 'New group'} inlineSize="small">
      <s-link slot="breadcrumb-actions" href="/app/groups">
        Groups
      </s-link>
      {errors.form && (
        <s-banner tone="critical" heading="The group was not saved">
          <s-paragraph>{errors.form}</s-paragraph>
        </s-banner>
      )}
      <Form method="post" key={group?.id ?? 'new'}>
        <input type="hidden" name="intent" value="save" />
        <s-section heading="Who is in it">
          <s-stack gap="base">
            <s-text-field label="Name" name="name" value={group?.name ?? ''} error={errors.name} required />
            <s-text-field
              label="Customer tag"
              name="customerTag"
              value={group?.customerTag ?? ''}
              details="Customers with this tag in Shopify are in the group. Lowercase, for example staff or b2b-gold."
              error={errors.customerTag}
              required
            />
            <s-number-field
              label="Priority"
              name="priority"
              value={group?.priority ?? '100'}
              min={0}
              max={1000}
              details="When a customer has two group tags, the lower number wins."
              error={errors.priority}
            />
          </s-stack>
        </s-section>
        <s-section heading="Allowance">
          <s-stack gap="base">
            <s-select label="Period" name="period" value={group?.period ?? 'QUARTER'} error={errors.period}>
              {(['MONTH', 'QUARTER', 'YEAR'] as const).map((value) => (
                <s-option key={value} value={value}>
                  {PERIOD_LABEL[value]}
                </s-option>
              ))}
            </s-select>
            <s-text-field
              label={`Allowance per period (${currency})`}
              name="allowance"
              value={group?.allowance ?? ''}
              details="What each employee can spend per period. Leave empty for no cap."
              error={errors.allowanceCents}
            />
            <s-checkbox
              label="Issue the allowance as Shopify store credit"
              name="issueStoreCredit"
              value="on"
              checked={group?.issueStoreCredit || undefined}
              details="Employees see it as store credit at checkout. It expires at the end of the period."
              error={errors.issueStoreCredit}
            />
          </s-stack>
        </s-section>
        <s-section heading="Order limits">
          <s-stack gap="base">
            <s-number-field
              label="Most of one product per order"
              name="maxQuantityPerProduct"
              value={group?.maxQuantityPerProduct ?? ''}
              min={1}
              details="Leave empty for no limit."
              error={errors.maxQuantityPerProduct}
            />
            <s-text-field
              label={`Largest order (${currency})`}
              name="maxOrderValue"
              value={group?.maxOrderValue ?? ''}
              details="Cart subtotal after product discounts, before discount codes. Leave empty for no limit."
              error={errors.maxOrderValueCents}
            />
          </s-stack>
        </s-section>
        <s-box paddingBlockStart="base">
          <s-stack direction="inline" gap="base" justifyContent="end">
            <s-button href="/app/groups">Cancel</s-button>
            <s-button type="submit" variant="primary" loading={busy || undefined}>
              {group ? 'Save group' : 'Create group'}
            </s-button>
          </s-stack>
        </s-box>
      </Form>

      {group && (
        <s-section heading="More">
          <s-stack gap="base">
            {group.issueStoreCredit && (
              <Form
                method="post"
                onSubmit={(event) => {
                  const question = `Credit every ${group.name} employee with the rest of this period's allowance as Shopify store credit?`;
                  if (!window.confirm(question)) event.preventDefault();
                }}
              >
                <input type="hidden" name="intent" value="issue-credit" />
                <s-stack gap="small">
                  <s-paragraph>
                    Credit everyone in the group with this period&apos;s allowance. Employees who already have it are
                    skipped, so this is safe to run again.
                  </s-paragraph>
                  <s-button type="submit">Issue this period&apos;s store credit</s-button>
                </s-stack>
              </Form>
            )}
            <Form
              method="post"
              onSubmit={(event) => {
                if (
                  !window.confirm(
                    `Delete ${group.name}? Employees who carry another group's tag move to that group. The others keep their history and their Shopify tag, but lose their allowance and limits; access rules that name "${group.customerTag}" still let them buy.`,
                  )
                ) {
                  event.preventDefault();
                }
              }}
            >
              <input type="hidden" name="intent" value="delete" />
              <s-button type="submit" tone="critical">
                Delete group
              </s-button>
            </Form>
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}
