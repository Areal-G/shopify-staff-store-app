import type { LoaderFunctionArgs } from 'react-router';
import { useLoaderData } from 'react-router';
import { allowanceLabel, money } from '../lib/format';
import { requireAdmin } from '../services/context.server';
import { listGroups } from '../services/groups.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const groups = await listGroups(shop.domain);
  return {
    groups: groups.map((group) => ({
      id: group.id,
      name: group.name,
      tag: group.customerTag,
      priority: group.priority,
      allowance: allowanceLabel(group.allowanceCents, group.period, shop.currency),
      storeCredit: group.issueStoreCredit,
      limits:
        [
          group.maxQuantityPerProduct === null ? null : `${String(group.maxQuantityPerProduct)} per product`,
          group.maxOrderValueCents === null ? null : `${money(group.maxOrderValueCents, shop.currency)} per order`,
        ]
          .filter(Boolean)
          .join(', ') || 'None',
      members: group._count.employees,
    })),
  };
};

export default function Groups() {
  const { groups } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Groups">
      <s-button slot="primary-action" variant="primary" href="/app/groups/new">
        Add group
      </s-button>
      <s-section padding="none">
        {groups.length === 0 ? (
          <s-box padding="large">
            <s-stack gap="base" alignItems="center">
              <s-heading>No groups yet</s-heading>
              <s-paragraph>
                A group is a customer tag with an allowance and order limits, for example everyone tagged staff.
              </s-paragraph>
              <s-button variant="primary" href="/app/groups/new">
                Add group
              </s-button>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Group</s-table-header>
              <s-table-header>Customer tag</s-table-header>
              <s-table-header>Allowance</s-table-header>
              <s-table-header>Limits</s-table-header>
              <s-table-header format="numeric">Employees</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {groups.map((group) => (
                <s-table-row key={group.id}>
                  <s-table-cell>
                    <s-link href={`/app/groups/${group.id}`}>{group.name}</s-link>
                  </s-table-cell>
                  <s-table-cell>
                    <s-badge>{group.tag}</s-badge>
                  </s-table-cell>
                  <s-table-cell>
                    {group.allowance}
                    {group.storeCredit && (
                      <>
                        {' '}
                        <s-badge tone="info">store credit</s-badge>
                      </>
                    )}
                  </s-table-cell>
                  <s-table-cell>{group.limits}</s-table-cell>
                  <s-table-cell>{group.members}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
      <s-section heading="How groups work">
        <s-paragraph>
          A customer belongs to the first group, by priority, whose tag they carry. Tagging a customer in Shopify adds
          them; removing the tag takes their access away. Allowances renew at the start of each period in the
          shop&apos;s time zone.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
